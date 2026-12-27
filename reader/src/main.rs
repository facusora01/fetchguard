//! Takes a PDF on standard input and writes what it says, seen or not, as JSON on standard output.
//! Given a page number, it writes instead where the hidden words of that page are, and then its picture.
//! Given the word "audio", it takes a recording and writes how loud it is, and then its sound.
mod audio;
mod page;
mod pdfium;
mod sandbox;
mod structure;

use pdfium::{Handle, NEEDS_PASSWORD, Pdfium};
use serde::Serialize;
use std::io::{Read, Write};

const MAX_PAGES: i32 = 1000;
const MAX_TEXT: usize = 5_000_000; // bytes

#[derive(Clone, Copy, PartialEq, Serialize)]
pub enum Hidden {
    #[serde(rename = "not visible on the page")]
    Invisible,
    #[serde(rename = "outside the page")]
    Outside,
    #[serde(rename = "too small to read")]
    Small,
    #[serde(rename = "written without showing")]
    Lost,
}

#[derive(Serialize)]
pub struct Run {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden: Option<Hidden>,
    pub unverified: bool,
    pub aside: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Content {
    runs: Vec<Run>,
    has_script: bool,
    attachments: Vec<String>,
    pages_without_text: Vec<i32>,
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum Answer {
    Content(Content),
    Page { width: i32, height: i32, words: Vec<page::Mark> },
    Audio { rate: usize, levels: Vec<i32>, loudest: i32, raised: Vec<i32> },
    Error(String),
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let wanted = std::env::args().nth(1);
    let mut bytes = Vec::new();
    std::io::stdin().read_to_end(&mut bytes)?;
    let (answer, rest) = if wanted.as_deref() == Some("audio") {
        sandbox::enter()?;
        match audio::read(bytes) {
            Ok(sound) => (Answer::Audio { rate: sound.rate, levels: sound.levels, loudest: sound.loudest, raised: sound.raised }, sound.samples.into_iter().flat_map(|sample| ((sample * 32_767.0).round() as i16).to_le_bytes()).collect()),
            Err(error) => (Answer::Error(error), Vec::new()),
        }
    } else {
        let page: Option<i32> = wanted.map(|number| number.parse()).transpose()?;
        let pdfium = Pdfium::load()?;
        sandbox::enter()?;
        match page {
            None => (read(&pdfium, &bytes).map_or_else(Answer::Error, Answer::Content), Vec::new()),
            Some(number) => match open(&pdfium, &bytes).and_then(|document| page::read(&pdfium, document, number - 1)) {
                Ok(page) => (Answer::Page { width: page.picture.width, height: page.picture.height, words: page.hidden }, page.picture.pixels),
                Err(error) => (Answer::Error(error), Vec::new()),
            },
        }
    };
    let mut output = std::io::stdout().lock();
    output.write_all(&serde_json::to_vec(&answer)?)?;
    output.write_all(b"\n")?;
    output.write_all(&rest)?;
    output.flush()?;
    // PDFium is not shut down: a damaged document must not get a last chance to misbehave.
    std::process::exit(0)
}

fn open(pdfium: &Pdfium, bytes: &[u8]) -> Result<Handle, String> {
    // Safety: PDFium keeps pointing at `bytes`, which lives as long as the program.
    let document = unsafe { (pdfium.load_document)(bytes.as_ptr().cast(), bytes.len(), std::ptr::null()) };
    if document.is_null() {
        let error = unsafe { (pdfium.last_error)() };
        return Err(if error == NEEDS_PASSWORD { "encrypted with a password".into() } else { format!("unreadable PDF (error {error})") });
    }
    Ok(document)
}

fn read(pdfium: &Pdfium, bytes: &[u8]) -> Result<Content, String> {
    let document = open(pdfium, bytes)?;
    let pages = unsafe { (pdfium.page_count)(document) };
    if pages > MAX_PAGES {
        return Err(format!("{pages} pages, the limit is {MAX_PAGES}"));
    }
    let mut structure = structure::read(bytes)?;
    // PDFium believes the page count the file declares; the other parser walks the real page tree.
    if structure.pages.len() != pages as usize {
        return Err(format!("declares {pages} page(s) but contains {}", structure.pages.len()));
    }

    let mut content = Content { runs: Vec::new(), has_script: structure.has_script, attachments: structure.attachments.clone(), pages_without_text: Vec::new() };
    let mut size = 0;
    for index in 0..pages {
        let page = page::read(pdfium, document, index)?;
        let id = structure.pages[index as usize];
        let mut unseen = vec![(Hidden::Invisible, structure.concealed_text(id)?)];
        if page.incomplete {
            let read: String = page.runs.iter().map(|run| run.text.as_str()).collect();
            unseen.push((Hidden::Lost, structure.lost_text(id, &read)?));
        }
        for (hidden, text) in unseen.into_iter().filter(|(_, text)| !text.is_empty()) {
            size += text.len();
            content.runs.push(Run { text, page: Some(index + 1), hidden: Some(hidden), unverified: false, aside: false });
        }
        if page.painted && page.runs.is_empty() {
            content.pages_without_text.push(index + 1);
        }
        size += page.runs.iter().map(|run| run.text.len()).sum::<usize>();
        if size > MAX_TEXT {
            return Err("too much text to examine".into());
        }
        content.runs.extend(page.runs);
    }
    content.runs.extend(std::mem::take(&mut structure.asides).into_iter().map(|text| Run { text, page: None, hidden: None, unverified: false, aside: true }));
    Ok(content)
}
