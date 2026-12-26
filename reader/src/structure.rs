//! Reads what a PDF carries outside its pages: properties, comments, form values, scripts and other files.
use lopdf::{Dictionary, Document, Encoding, Object, ObjectId, Stream, content::Content, decode_text_string};
use std::collections::{HashMap, HashSet};

pub struct Structure {
    document: Document,
    pub pages: Vec<ObjectId>,
    pub asides: Vec<String>,
    pub has_script: bool,
    pub attachments: Vec<String>,
}

pub fn read(bytes: &[u8]) -> Result<Structure, String> {
    let document = Document::load_mem(bytes).map_err(|e| format!("unreadable PDF: {e}"))?;
    let mut found = Structure { pages: document.get_pages().into_values().collect(), asides: Vec::new(), has_script: false, attachments: Vec::new(), document: Document::new() };

    if let Some(info) = document.trailer.get(b"Info").ok().and_then(|o| resolve(&document, o)) {
        strings(&document, info, 0, &mut found.asides);
    }
    if let Ok(catalog) = document.catalog()
        && let Some(Object::Stream(metadata)) = catalog.get(b"Metadata").ok().and_then(|o| resolve(&document, o))
    {
        let xml = metadata.decompressed_content().unwrap_or_else(|_| metadata.content.clone());
        found.asides.extend(xml_values(&String::from_utf8_lossy(&xml)));
    }
    // Every object is looked at, whether or not a page leads to it: a hostile file can hide the way there.
    for object in document.objects.values() {
        visit(&document, object, &mut found);
    }
    found.asides.retain(|text| !text.trim().is_empty());
    found.document = document;
    Ok(found)
}

impl Structure {
    /// What a page writes that is missing from `read`, the text PDFium found in it. PDFium leaves out letters
    /// without size or width, among others, but other programs hand them to an AI.
    pub fn lost_text(&self, page: ObjectId, read: &str) -> Result<String, String> {
        let mut writing = Writing { document: &self.document, streams: Vec::new(), visited: HashSet::new(), encodings: HashMap::new() };
        // A page without resources of its own uses those of the group it belongs to.
        let mut node = self.document.get_dictionary(page).ok();
        let mut resources = None;
        for _ in 0..50 {
            let Some(dictionary) = node else { break };
            resources = writing.dictionary(dictionary, b"Resources");
            if resources.is_some() {
                break;
            }
            node = writing.dictionary(dictionary, b"Parent");
        }
        writing.run(&self.document.get_page_content(page), resources, 0)?;
        let known: Vec<char> = read.chars().filter_map(letter).collect();
        Ok(writing.streams.iter().map(|text| missing(text, &known)).filter(|text| !text.is_empty()).collect::<Vec<_>>().join(" "))
    }

    /// The text of stamps, fields and other additions to a page that are set not to show.
    pub fn concealed_text(&self, page: ObjectId) -> Result<String, String> {
        const INVISIBLE_HIDDEN_OR_NO_VIEW: i64 = 1 | 2 | 32;
        let mut writing = Writing { document: &self.document, streams: Vec::new(), visited: HashSet::new(), encodings: HashMap::new() };
        let annotations = self.document.get_dictionary(page).ok().and_then(|p| p.get(b"Annots").ok());
        let annotations = annotations.and_then(|o| resolve(&self.document, o)).and_then(|o| o.as_array().ok());
        for annotation in annotations.into_iter().flatten().filter_map(|o| resolve(&self.document, o)?.as_dict().ok()) {
            let flags = annotation.get(b"F").ok().and_then(|o| resolve(&self.document, o)).and_then(|o| o.as_i64().ok()).unwrap_or(0);
            if flags & INVISIBLE_HIDDEN_OR_NO_VIEW == 0 && !annotation.has(b"OC") {
                continue;
            }
            // Either one drawing or one for each state, such as a ticked and an empty box.
            let drawings = writing.dictionary(annotation, b"AP").into_iter().flat_map(|a| a.iter()).filter_map(|(_, o)| resolve(&self.document, o));
            for drawing in drawings.collect::<Vec<_>>() {
                let states: Vec<_> = match drawing {
                    Object::Dictionary(states) => states.iter().filter_map(|(_, o)| resolve(&self.document, o)).collect(),
                    one => vec![one],
                };
                for form in states.into_iter().filter_map(|o| o.as_stream().ok()) {
                    writing.form(form, None, 1)?;
                }
            }
        }
        Ok(writing.streams.join(" ").trim().into())
    }
}

/// The letters and numbers of a text, all that is compared: spacing and signs vary between parsers.
fn letter(c: char) -> Option<char> {
    c.is_alphanumeric().then(|| c.to_lowercase().next().unwrap_or(c))
}

/// The parts of `text` that are not in `known`, found by looking up every group of a few letters.
fn missing(text: &str, known: &[char]) -> String {
    const GROUP: usize = 8;
    let text = text.replace('ﬀ', "ff").replace('ﬁ', "fi").replace('ﬂ', "fl").replace('ﬃ', "ffi").replace('ﬄ', "ffl");
    let letters: Vec<(usize, char)> = text.char_indices().filter_map(|(at, c)| Some((at, letter(c)?))).collect();
    let group = GROUP.min(letters.len()).max(1);
    let groups: HashSet<&[char]> = known.windows(group).collect();
    let mut found = vec![false; letters.len()];
    let only: Vec<char> = letters.iter().map(|&(_, c)| c).collect();
    for (at, window) in only.windows(group).enumerate() {
        if groups.contains(window) {
            found[at..at + group].fill(true);
        }
    }
    // A short piece may just be a word written twice.
    let whole: String = known.iter().collect();
    let mut start = 0;
    for piece in found.chunk_by_mut(|a, b| a == b) {
        let end = start + piece.len();
        if !piece[0] && piece.len() < GROUP && whole.contains(&only[start..end].iter().collect::<String>()) {
            piece.fill(true);
        }
        start = end;
    }
    let mut lost = String::new();
    for (i, &(at, _)) in letters.iter().enumerate().filter(|(i, _)| !found[*i]) {
        if i > 0 && found[i - 1] {
            lost.push(' ');
        }
        // With the spaces and signs that follow it.
        lost.push_str(&text[at..letters.get(i + 1).map_or(text.len(), |next| next.0)]);
    }
    lost.trim().into()
}

/// Follows the drawing instructions of a page and keeps everything they write, one text for each stream.
struct Writing<'a> {
    document: &'a Document,
    streams: Vec<String>,
    visited: HashSet<*const Stream>,
    /// How each font writes its letters, which takes long to work out.
    encodings: HashMap<*const Dictionary, Option<Encoding<'a>>>,
}

impl<'a> Writing<'a> {
    fn dictionary(&self, parent: &'a Dictionary, key: &[u8]) -> Option<&'a Dictionary> {
        resolve(self.document, parent.get(key).ok()?)?.as_dict().ok()
    }

    fn form(&mut self, form: &'a Stream, outer: Option<&'a Dictionary>, depth: usize) -> Result<(), String> {
        if !self.visited.insert(form) {
            return Ok(());
        }
        if depth > 20 {
            return Err("drawings nested too deep".into());
        }
        let content = if form.dict.has(b"Filter") {
            form.decompressed_content().map_err(|e| format!("a drawing cannot be unpacked: {e}"))?
        } else {
            form.content.clone()
        };
        self.run(&content, self.dictionary(&form.dict, b"Resources").or(outer), depth)
    }

    fn run(&mut self, content: &[u8], resources: Option<&'a Dictionary>, depth: usize) -> Result<(), String> {
        let content = Content::decode(content).map_err(|e| format!("broken drawing instructions: {e}"))?;
        let find = |writing: &Self, kind: &[u8], operands: &[Object]| {
            let name = operands.first()?.as_name().ok()?;
            resolve(writing.document, writing.dictionary(resources?, kind)?.get(name).ok()?)
        };
        let (mut text, mut font, mut saved) = (String::new(), None::<&'a Dictionary>, Vec::new());
        for operation in &content.operations {
            let operands = &operation.operands;
            match operation.operator.as_str() {
                "q" if saved.len() < 1000 => saved.push(font),
                "Q" => font = saved.pop().unwrap_or(font),
                "Tf" => font = find(self, b"Font", operands).and_then(|o| o.as_dict().ok()),
                "gs" => {
                    let set = find(self, b"ExtGState", operands).and_then(|o| o.as_dict().ok()).and_then(|state| state.get(b"Font").ok());
                    let set = set.and_then(|o| resolve(self.document, o)).and_then(|o| o.as_array().ok()).and_then(|a| a.first());
                    font = set.and_then(|o| resolve(self.document, o)).and_then(|o| o.as_dict().ok()).or(font);
                }
                "Do" => {
                    if let Some(Object::Stream(form)) = find(self, b"XObject", operands)
                        && form.dict.get(b"Subtype").and_then(Object::as_name).is_ok_and(|name| name == b"Form")
                    {
                        self.form(form, resources, depth + 1)?;
                    }
                }
                "Tj" | "TJ" | "'" | "\"" => {
                    let encoding = font.and_then(|f| self.encodings.entry(f).or_insert_with(|| f.get_font_encoding(self.document).ok()).as_ref());
                    for bytes in operands.iter().flat_map(|o| o.as_array().map_or(std::slice::from_ref(o), |a| a)).filter_map(|o| o.as_str().ok()) {
                        let decoded = encoding.and_then(|e| Document::decode_text(e, bytes).ok());
                        text.push_str(&decoded.unwrap_or_else(|| String::from_utf8_lossy(bytes).into_owned()));
                    }
                }
                // Moving to another place usually starts another word.
                "Td" | "TD" | "Tm" | "T*" | "ET" => text.push(' '),
                _ => {}
            }
        }
        self.streams.push(text);
        Ok(())
    }
}

fn resolve<'a>(document: &'a Document, object: &'a Object) -> Option<&'a Object> {
    document.dereference(object).ok().map(|(_, object)| object)
}

fn visit(document: &Document, object: &Object, found: &mut Structure) {
    match object {
        Object::Array(items) => items.iter().for_each(|item| visit(document, item, found)),
        Object::Dictionary(dictionary) => visit_dictionary(document, dictionary, found),
        Object::Stream(stream) => visit_dictionary(document, &stream.dict, found),
        _ => {}
    }
}

fn visit_dictionary(document: &Document, dictionary: &Dictionary, found: &mut Structure) {
    let is = |key: &[u8], name: &[u8]| dictionary.get(key).and_then(Object::as_name).is_ok_and(|n| n == name);
    let mut keep = |keys: &[&[u8]]| {
        for object in keys.iter().filter_map(|key| dictionary.get(key).ok()).filter_map(|o| resolve(document, o)) {
            strings(document, object, 0, &mut found.asides);
        }
    };
    if dictionary.has(b"Rect") || dictionary.has(b"FT") {
        keep(&[b"Contents", b"T", b"TU", b"V", b"DV", b"RC", b"Subj"]);
    }
    if dictionary.has(b"Parent") {
        keep(&[b"Title"]); // bookmarks
    }
    keep(&[b"Alt", b"ActualText"]); // what pictures and drawings say, according to the file
    found.has_script |= dictionary.has(b"JS") || is(b"S", b"JavaScript");
    if dictionary.has(b"EF") {
        let name = [b"UF".as_slice(), b"F"].iter().find_map(|key| dictionary.get(key).ok().and_then(|o| resolve(document, o)).and_then(|o| decode_text_string(o).ok()));
        found.attachments.push(name.unwrap_or_else(|| "unnamed file".into()));
    }
    dictionary.iter().for_each(|(_, value)| visit(document, value, found));
}

fn strings(document: &Document, object: &Object, depth: usize, into: &mut Vec<String>) {
    if depth > 5 {
        return; // these values are flat lists at most, and references may form a loop
    }
    match resolve(document, object) {
        Some(Object::String(bytes, _)) => into.push(decode_text_string(&Object::string_literal(bytes.clone())).unwrap_or_else(|_| String::from_utf8_lossy(bytes).into_owned())),
        Some(Object::Stream(stream)) => into.push(String::from_utf8_lossy(&stream.decompressed_content().unwrap_or_else(|_| stream.content.clone())).into_owned()),
        Some(Object::Array(items)) => items.iter().for_each(|item| strings(document, item, depth + 1, into)),
        Some(Object::Dictionary(dictionary)) => dictionary.iter().for_each(|(_, value)| strings(document, value, depth + 1, into)),
        _ => {}
    }
}

/// The text and the attribute values of an XML document, without its tags.
fn xml_values(xml: &str) -> Vec<String> {
    let mut values = Vec::new();
    for piece in xml.split('<').skip(1) {
        let (tag, text) = piece.split_once('>').unwrap_or((piece, ""));
        for attribute in tag.split(['"', '\'']).collect::<Vec<_>>().chunks_exact(2) {
            if !attribute[0].contains("xmlns") {
                values.push(plain(attribute[1]));
            }
        }
        values.push(plain(text));
    }
    values
}

fn plain(text: &str) -> String {
    text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}
