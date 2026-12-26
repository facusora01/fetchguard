//! Compares what a person sees on a page with the text an AI would get from it.
use crate::pdfium::{BGRX, FLATTENED, FORM, Handle, IMAGE, Matrix, Pdfium, TEXT, WITH_ANNOTATIONS};
use crate::{Hidden, Run};
use serde::Serialize;
use std::collections::HashSet;

const MAX_PIXELS: f64 = 4_000_000.0;
const MIN_FONT_POINTS: f64 = 2.0;
const MIN_CONTRAST: i32 = 30; // out of 255; some publishers print margin notes in a grey (#dcdcdc) with 35
const MIN_INK: f64 = 0.03; // share of a word's area that its strokes fill
const MIN_EXTENT: f64 = 0.6; // share of its width and of its height that shows
const MIN_LETTER_WIDTH: f64 = 0.15; // of the height; an i takes 0.22
const MAX_DEPTH: usize = 20;

pub struct Page {
    pub runs: Vec<Run>,
    /// Every hidden word and where it is in the picture.
    pub hidden: Vec<Mark>,
    pub picture: Picture,
    pub painted: bool,
    /// Whether PDFium left out some text, as it does when the letters have no size.
    pub incomplete: bool,
}

#[derive(Serialize)]
pub struct Mark {
    text: String,
    #[serde(flatten)]
    area: Area,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
struct Area {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

impl Area {
    const NOTHING: Area = Area { left: i32::MAX, top: i32::MAX, right: i32::MIN, bottom: i32::MIN };

    fn join(self, o: Area) -> Area {
        Area { left: self.left.min(o.left), top: self.top.min(o.top), right: self.right.max(o.right), bottom: self.bottom.max(o.bottom) }
    }
    fn within(self, o: Area) -> Area {
        Area { left: self.left.max(o.left), top: self.top.max(o.top), right: self.right.min(o.right), bottom: self.bottom.min(o.bottom) }
    }
    fn is_empty(self) -> bool {
        self.left >= self.right || self.top >= self.bottom
    }
}

pub struct Picture {
    pub pixels: Vec<u8>, // blue, green, red and nothing, for each one
    pub width: i32,
    pub height: i32,
}

impl Picture {
    fn all(&self) -> Area {
        Area { left: 0, top: 0, right: self.width, bottom: self.height }
    }

    fn at(&self, x: i32, y: i32) -> [i32; 3] {
        let at = (y * self.width + x) as usize * 4;
        [self.pixels[at], self.pixels[at + 1], self.pixels[at + 2]].map(i32::from)
    }

    /// Large areas are sampled, so that huge overlapping text cannot stall the inspection.
    fn step(area: Area) -> usize {
        let size = f64::from(area.right - area.left) * f64::from(area.bottom - area.top);
        ((size / 40_000.0).sqrt() as usize).max(1)
    }

    /// Whether anything at all is drawn.
    fn is_painted(&self) -> bool {
        let first = self.at(0, 0);
        let step = Self::step(self.all());
        (0..self.height).step_by(step).any(|y| (0..self.width).step_by(step).any(|x| contrast(first, self.at(x, y)) >= MIN_CONTRAST))
    }

    /// Whether most of what goes in an area is there in this picture and not in `other`. A few specks are not enough to read.
    /// `least` lowers what is asked for, down to 0, when anything will do.
    fn shows(&self, area: Area, other: &Picture, least: f64) -> bool {
        let inside = area.within(self.all());
        let step = Self::step(inside);
        let (mut changed, mut total, mut extent) = (0, 0, Area::NOTHING);
        for y in (inside.top..inside.bottom).step_by(step) {
            for x in (inside.left..inside.right).step_by(step) {
                total += 1;
                if contrast(self.at(x, y), other.at(x, y)) >= MIN_CONTRAST {
                    changed += 1;
                    extent = extent.join(Area { left: x, top: y, right: x + step as i32, bottom: y + step as i32 });
                }
            }
        }
        // The area has a margin of one pixel on every side.
        let enough = |seen: i32, whole: i32| f64::from(seen) >= f64::from(whole - 2) * MIN_EXTENT * least;
        changed > 0
            && f64::from(changed) >= f64::from(total) * MIN_INK * least
            && enough(extent.right - extent.left, area.right - area.left)
            && enough(extent.bottom - extent.top, area.bottom - area.top)
    }
}

/// How different two colours look, from 0 to 255: mostly a matter of brightness, though red on grey can be read too.
fn contrast(one: [i32; 3], other: [i32; 3]) -> i32 {
    let light = |[blue, green, red]: [i32; 3]| (blue * 29 + green * 150 + red * 77) >> 8;
    let channel = (0..3).map(|i| (one[i] - other[i]).abs()).max().unwrap_or(0);
    (light(one) - light(other)).abs().max(channel / 4)
}

struct Open<'a> {
    pdfium: &'a Pdfium,
    page: Handle,
    width: i32,
    height: i32,
}

struct Word {
    text: String,
    area: Area,
    points: f64,
    object: Handle,
    /// Where it starts and ends along its line, on the page.
    reach: (f64, f64),
}

impl Word {
    /// Letters squeezed together, or many letters that the file says one drawn letter stands for.
    /// ponytail: a font can still show one letter and mean another; only reading the picture would tell.
    fn is_squeezed(&self) -> bool {
        let letters = self.text.chars().filter(|c| c.is_alphanumeric()).count();
        letters >= 4 && (self.reach.1 - self.reach.0).abs() < letters as f64 * self.points * MIN_LETTER_WIDTH
    }
}

pub fn read(pdfium: &Pdfium, document: Handle, index: i32) -> Result<Page, String> {
    // Safety: every handle comes from PDFium and is closed once, after its last use.
    unsafe {
        let load = || match (pdfium.load_page)(document, index) {
            page if page.is_null() => Err(format!("page {} cannot be opened", index + 1)),
            page => Ok(page),
        };
        let mut page = load()?;
        // Stamps and filled-in fields become part of the page, so that their text is read like the rest.
        if (pdfium.flatten)(page, 0) == FLATTENED {
            (pdfium.close_page)(page);
            page = load()?;
        }
        let (width, height) = (f64::from((pdfium.page_width)(page)), f64::from((pdfium.page_height)(page)));
        let scale = (MAX_PIXELS / (width * height)).sqrt().min(2.0);
        let side = |length: f64| (length * scale).ceil().clamp(1.0, MAX_PIXELS) as i32;
        let open = Open { pdfium, page, width: side(width), height: side(height) };
        let result = if f64::from(open.width) * f64::from(open.height) > MAX_PIXELS * 1.1 {
            Err(format!("page {} has an impossible size", index + 1))
        } else {
            open.read(index + 1)
        };
        (pdfium.close_page)(page);
        result
    }
}

impl Open<'_> {
    unsafe fn read(&self, number: i32) -> Result<Page, String> {
        unsafe {
            let (mut texts, mut images) = (Vec::new(), Vec::new());
            for i in 0..(self.pdfium.count_objects)(self.page) {
                self.collect((self.pdfium.object)(self.page, i), 0, &mut texts, &mut images)?;
            }
            let (words, seen) = self.words()?;
            let full = self.draw()?;
            let painted = full.is_painted();
            // A word that changes nothing when it is taken away is one a person cannot see.
            for &text in &texts {
                (self.pdfium.set_active)(text, 0);
            }
            let bare = if words.is_empty() { None } else { Some(self.draw()?) };
            let mut without_images = None;

            let (mut runs, mut marks): (Vec<Run>, Vec<Mark>) = (Vec::new(), Vec::new());
            let mut previous = std::ptr::null_mut();
            for (word, separator) in words {
                let same_object = std::mem::replace(&mut previous, word.object) == word.object;
                let area = Area { left: word.area.left - 1, top: word.area.top - 1, right: word.area.right + 1, bottom: word.area.bottom + 1 };
                let visible = area.within(full.all());
                // A dash or a dot says nothing and may be drawn very thin.
                let least = if word.text.contains(char::is_alphanumeric) { 1.0 } else { 0.0 };
                let (mut hidden, mut unverified) = (None, false);
                if visible.is_empty() {
                    hidden = Some(Hidden::Outside);
                } else if word.points < MIN_FONT_POINTS || word.is_squeezed() {
                    hidden = Some(Hidden::Small);
                // ponytail: hidden text laid exactly over visible text passes this check; the Decoy still reads it.
                } else if let Some(bare) = &bare
                    && !full.shows(area, bare, least)
                {
                    // In a scan, an image shows the word in the same place.
                    if !images.is_empty() && without_images.is_none() {
                        for &image in &images {
                            (self.pdfium.set_active)(image, 0);
                        }
                        without_images = Some(self.draw()?);
                    }
                    if without_images.as_ref().is_some_and(|picture| bare.shows(area, picture, least)) {
                        unverified = true;
                    } else {
                        hidden = Some(Hidden::Invisible);
                    }
                }
                if hidden.is_some() {
                    marks.push(Mark { text: word.text.clone(), area: word.area });
                }
                match runs.last_mut() {
                    // A comma or a dash may be too thin to judge, so it goes with the text it was written with.
                    Some(last) if (last.hidden == hidden && last.unverified == unverified) || (same_object && !word.text.contains(char::is_alphanumeric)) => {
                        last.text.push_str(separator);
                        last.text.push_str(&word.text);
                    }
                    _ => runs.push(Run { text: word.text, page: Some(number), hidden, unverified, aside: false }),
                }
            }
            let incomplete = texts.iter().any(|text| !seen.contains(text));
            Ok(Page { runs, hidden: marks, picture: full, painted, incomplete })
        }
    }

    /// Finds text and images, also inside forms, which are drawings nested in the page.
    unsafe fn collect(&self, object: Handle, depth: usize, texts: &mut Vec<Handle>, images: &mut Vec<Handle>) -> Result<(), String> {
        if depth > MAX_DEPTH {
            return Err("drawings nested too deep".into());
        }
        unsafe {
            match (self.pdfium.object_type)(object) {
                TEXT => texts.push(object),
                IMAGE => images.push(object),
                FORM => {
                    for i in 0..(self.pdfium.count_form_objects)(object).max(0) {
                        self.collect((self.pdfium.form_object)(object, i as _), depth + 1, texts, images)?;
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }

    /// Where a point of the page falls in the picture.
    unsafe fn point(&self, x: f64, y: f64) -> Area {
        let (mut left, mut top) = (0, 0);
        unsafe { (self.pdfium.page_to_device)(self.page, 0, 0, self.width, self.height, 0, x, y, &mut left, &mut top) };
        Area { left, top, right: left, bottom: top }
    }

    /// The words of the page with what separates each from the one before, and the text objects they come from.
    unsafe fn words(&self) -> Result<(Vec<(Word, &'static str)>, HashSet<Handle>), String> {
        unsafe {
            let text = (self.pdfium.load_text)(self.page);
            if text.is_null() {
                return Err("its text cannot be read".into());
            }
            let mut words: Vec<(Word, &'static str)> = Vec::new();
            let mut seen = HashSet::new();
            let mut separator = "";
            let mut after_hyphen = false;
            for i in 0..(self.pdfium.count_chars)(text) {
                let object = (self.pdfium.char_object)(text, i);
                let letter = char::from_u32((self.pdfium.unicode)(text, i)).unwrap_or('\u{fffd}');
                if !object.is_null() {
                    seen.insert(object);
                }
                // A word cut at the end of a line is put back together.
                if (self.pdfium.is_hyphen)(text, i) == 1 {
                    after_hyphen = true;
                    continue;
                }
                if letter.is_whitespace() || letter == '\0' {
                    if !after_hyphen {
                        separator = " ";
                    }
                    continue;
                }
                after_hyphen = false;
                let [mut left, mut right, mut bottom, mut top] = [0.0; 4];
                (self.pdfium.char_box)(text, i, &mut left, &mut right, &mut bottom, &mut top);
                let area = self.point(left, bottom).join(self.point(right, top));
                let mut matrix = Matrix::IDENTITY;
                (self.pdfium.char_matrix)(text, i, &mut matrix);
                let points = (self.pdfium.font_size)(text, i).abs() * f64::from(matrix.c.hypot(matrix.d));
                // Text turned on its side runs along the other axis, and so may scripts written downwards.
                let sideways = matrix.b.abs() > matrix.a.abs() || (letter >= '\u{2e80}' && top - bottom > right - left);
                let reach = if sideways { (bottom, top) } else { (left, right) };
                match words.last_mut() {
                    Some((word, _)) if separator.is_empty() && word.object == object => {
                        word.text.push(letter);
                        word.area = word.area.join(area);
                        word.points = word.points.max(points);
                        word.reach = (word.reach.0.min(reach.0), word.reach.1.max(reach.1));
                    }
                    _ => words.push((Word { text: letter.into(), area, points, object, reach }, separator)),
                }
                separator = "";
            }
            (self.pdfium.close_text)(text);
            Ok((words, seen))
        }
    }

    unsafe fn draw(&self) -> Result<Picture, String> {
        let mut pixels = vec![255u8; self.width as usize * self.height as usize * 4];
        unsafe {
            let bitmap = (self.pdfium.bitmap)(self.width, self.height, BGRX, pixels.as_mut_ptr().cast(), self.width * 4);
            if bitmap.is_null() {
                return Err("a page cannot be drawn".into());
            }
            (self.pdfium.render)(bitmap, self.page, 0, 0, self.width, self.height, 0, WITH_ANNOTATIONS);
            (self.pdfium.destroy_bitmap)(bitmap);
        }
        Ok(Picture { pixels, width: self.width, height: self.height })
    }
}
