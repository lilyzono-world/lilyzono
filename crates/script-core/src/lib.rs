use std::{
    collections::HashMap,
    io::{Cursor, Read},
    sync::LazyLock,
};

use regex::Regex;
use roxmltree::{Document, Node};
use serde::Serialize;
use zip::ZipArchive;

pub const MAX_BYTES: usize = 2 << 20;
const MAX_EXPANDED: u64 = 16 << 20;
const WORD: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const SHEET: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

const UNREADABLE: Error = Error(
    422,
    "Không đọc được bản dịch. Dùng TXT UTF-8, DOCX hoặc XLSX có cột Page và Translation.",
);
const TOO_LARGE: Error = Error(413, "Tài liệu bản dịch quá lớn sau khi giải nén.");

#[derive(Debug, Clone, Copy)]
pub struct Error(pub u16, pub &'static str);

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(untagged)]
pub enum PageKey {
    Number(i64),
    Image(String),
}

#[derive(Serialize)]
pub struct Page {
    pub key: PageKey,
    pub lines: Vec<String>,
}

#[derive(Default)]
struct Pages {
    entries: Vec<Page>,
    indices: HashMap<PageKey, usize>,
}

impl Pages {
    fn page(&mut self, key: &PageKey) -> &mut Vec<String> {
        let index = self.indices.entry(key.clone()).or_insert_with(|| {
            let index = self.entries.len();
            self.entries.push(Page {
                key: key.clone(),
                lines: Vec::new(),
            });
            index
        });
        &mut self.entries[*index].lines
    }
}

type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;

fn archive(bytes: &[u8]) -> Result<Archive<'_>, Error> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| UNREADABLE)?;
    let mut remaining = MAX_EXPANDED;
    for index in 0..archive.len() {
        let size = archive.by_index_raw(index).map_err(|_| UNREADABLE)?.size();
        remaining = remaining.checked_sub(size).ok_or(TOO_LARGE)?;
    }
    Ok(archive)
}

fn xml(archive: &mut Archive<'_>, name: &str) -> Result<String, Error> {
    let file = archive.by_name(name).map_err(|_| UNREADABLE)?;
    let mut content = String::new();
    file.take(MAX_EXPANDED + 1)
        .read_to_string(&mut content)
        .map_err(|_| UNREADABLE)?;
    if content.len() as u64 > MAX_EXPANDED {
        return Err(TOO_LARGE);
    }
    Ok(content)
}

fn tag(node: Node<'_, '_>, namespace: &str, name: &str) -> bool {
    node.tag_name().namespace() == Some(namespace) && node.tag_name().name() == name
}

static PAGE_HEADER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^\s*(?:trang|page|p\.?|tr\.?)?\s*#?\s*([0-9]{1,4})\s*[:.\-–]?\s*$").unwrap()
});
static WORDED_PAGE_HEADER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^\s*(?:trang|page|p\.?|tr\.?)\s*#?\s*([0-9]{1,4})\s*[:.\-–]?\s*$").unwrap()
});
static IMAGE_HEADER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^===\s*([^/\\]+?\.(?:png|jpe?g|webp|gif|avif))\s*===$").unwrap()
});
static NOTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^\s*(?:t\s*/\s*n|n\s*/\s*t|tl\s*note|trans\s*note[^:：]*|note|ghi chú)\s*[:：]",
    )
    .unwrap()
});
static SKIP: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^\(\s*(?:bỏ|bỏ hết|bỏ qua|skip|không dịch)\s*\)$").unwrap());
static NOTE_WORDS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:sfx|xoá|xóa|typer|typeset|redraw|clean|edit)\b").unwrap()
});
static PLACE_LABEL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^\s*(?:chữ|bảng|vé|biển|bìa|nhãn|gáy)(?:\s+[^\s:!?.…]+){0,6}\s*:\s*").unwrap()
});
static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^⟦\w*(?:\|([^⟧]*))?⟧").unwrap());

fn clean(line: &str) -> &str {
    let line = line.trim();
    if NOTE.is_match(line)
        || SKIP.is_match(line)
        || (line.starts_with('(') && line.ends_with(')') && NOTE_WORDS.is_match(line))
    {
        return "";
    }
    PLACE_LABEL
        .find(line)
        .map_or(line, |label| line[label.end()..].trim())
}

fn split_lines(text: &str) -> impl Iterator<Item = &str> {
    text.split([
        '\n', '\r', '\x0b', '\x0c', '\x1c', '\x1d', '\x1e', '\u{85}', '\u{2028}', '\u{2029}',
    ])
}

fn paged(lines: &[&str]) -> Pages {
    let lines: Vec<_> = lines
        .iter()
        .filter(|line| !line.trim_start().starts_with("//"))
        .map(|line| clean(line))
        .filter(|line| !line.is_empty())
        .collect();
    let named = lines.iter().any(|line| IMAGE_HEADER.is_match(line));
    // Once a file uses a worded heading ("Page 1", "Trang 2"), a bare number on
    // its own line is dialogue, not a page heading.
    let worded = lines.iter().any(|line| WORDED_PAGE_HEADER.is_match(line));
    let mut pages = Pages::default();
    let mut current = PageKey::Number(0);
    for line in lines {
        let heading = if named {
            IMAGE_HEADER
                .captures(line)
                .map(|m| PageKey::Image(m[1].trim().to_owned()))
        } else if worded {
            WORDED_PAGE_HEADER
                .captures(line)
                .map(|m| PageKey::Number(m[1].parse().unwrap()))
        } else {
            PAGE_HEADER
                .captures(line)
                .map(|m| PageKey::Number(m[1].parse().unwrap()))
        };
        if let Some(heading) = heading {
            current = heading;
            pages.page(&current);
        } else {
            let rows = pages.page(&current);
            if let Some(tag) = TAG.captures(line) {
                if tag.get(1).is_some_and(|source| !source.as_str().is_empty()) {
                    rows.push(line.to_owned());
                    continue;
                }
                let prefix = &tag[0];
                rows.extend(
                    split_lines(&line[prefix.len()..])
                        .map(str::trim)
                        .filter(|line| !line.is_empty())
                        .map(|line| format!("{prefix}{line}")),
                );
            } else {
                rows.extend(
                    split_lines(line)
                        .map(str::trim)
                        .filter(|line| !line.is_empty())
                        .map(str::to_owned),
                );
            }
        }
    }
    pages
}

/// The children of a node, with each content control replaced by what it holds.
/// A table of contents and the prompt of an empty control are not translations.
fn blocks<'a, 'i>(node: Node<'a, 'i>) -> Vec<Node<'a, 'i>> {
    node.children()
        .flat_map(|child| {
            if !tag(child, WORD, "sdt") {
                return vec![child];
            }
            let skip = child
                .children()
                .filter(|&n| tag(n, WORD, "sdtPr"))
                .flat_map(|properties| properties.descendants())
                .any(|n| {
                    (tag(n, WORD, "showingPlcHdr")
                        && !matches!(n.attribute((WORD, "val")), Some("0" | "false" | "off")))
                        || (tag(n, WORD, "docPartGallery")
                            && n.attribute((WORD, "val")) == Some("Table of Contents"))
                });
            if skip {
                return vec![];
            }
            child
                .children()
                .filter(|&n| tag(n, WORD, "sdtContent"))
                .flat_map(blocks)
                .collect()
        })
        .collect()
}

fn word_lines(doc: &Document<'_>) -> Vec<String> {
    let Some(body) = doc
        .root_element()
        .children()
        .find(|&n| tag(n, WORD, "body"))
    else {
        return vec![];
    };
    // A page heading applies to what follows it, so keep the order of the document.
    blocks(body)
        .into_iter()
        .flat_map(|block| {
            if tag(block, WORD, "p") {
                return vec![block];
            }
            if !tag(block, WORD, "tbl") {
                return vec![];
            }
            blocks(block)
                .into_iter()
                .filter(|&n| tag(n, WORD, "tr"))
                .flat_map(blocks)
                .filter(|&n| tag(n, WORD, "tc"))
                .flat_map(blocks)
                .filter(|&n| tag(n, WORD, "p"))
                .collect()
        })
        .map(|paragraph| {
            let mut text = String::new();
            for run in paragraph.descendants().filter(|&node| {
                tag(node, WORD, "r")
                    && node
                        .ancestors()
                        .skip(1)
                        // Text added or moved here with Track Changes.
                        .find(|&n| !tag(n, WORD, "ins") && !tag(n, WORD, "moveTo"))
                        .is_some_and(|n| n == paragraph || tag(n, WORD, "hyperlink"))
            }) {
                for node in run.children() {
                    if tag(node, WORD, "t") {
                        text.push_str(node.text().unwrap_or(""));
                    } else if tag(node, WORD, "tab") {
                        text.push('\t');
                    } else if tag(node, WORD, "cr")
                        || (tag(node, WORD, "br")
                            && matches!(
                                node.attribute((WORD, "type")),
                                None | Some("textWrapping")
                            ))
                    {
                        text.push('\n');
                    }
                }
            }
            text
        })
        .collect()
}

fn strings(node: Node<'_, '_>) -> String {
    node.descendants()
        .filter(|&n| {
            tag(n, SHEET, "t") && !n.ancestors().any(|ancestor| tag(ancestor, SHEET, "rPh"))
        })
        .filter_map(|n| n.text())
        .collect()
}

fn row_cells(row: Node<'_, '_>, shared: &[String]) -> HashMap<String, String> {
    row.children()
        .filter(|&node| tag(node, SHEET, "c"))
        .filter_map(|cell| {
            let column: String = cell
                .attribute("r")?
                .chars()
                .take_while(|c| c.is_ascii_alphabetic())
                .collect();
            let value = cell
                .children()
                .find(|&node| tag(node, SHEET, "v"))
                .and_then(|node| node.text())
                .unwrap_or("");
            let text = match cell.attribute("t") {
                Some("s") => shared.get(value.parse::<usize>().ok()?)?.clone(),
                Some("inlineStr") => strings(cell),
                _ => value.to_owned(),
            };
            Some((column, text.trim().to_owned()))
        })
        .collect()
}

fn kind(name: &str) -> &'static str {
    let key: String = name
        .rsplit('_')
        .next()
        .unwrap_or("")
        .to_lowercase()
        .chars()
        .filter(char::is_ascii_lowercase)
        .collect();
    match key.as_str() {
        "dialogue" | "speech" => "normal",
        "thought" => "thought",
        "bolderthought" | "boldthought" => "bold_thought",
        "narration" | "box" => "square",
        "shoutangry" | "shout" | "angry" => "bold",
        "writing" | "writting" => "writing",
        "outsidetext" | "outside" | "sfx" => "sfx",
        "nervouscrying" | "nervous" | "crying" => "flustered",
        "cutehappy" | "cute" | "happy" => "cute",
        "chaptertitle" | "title" => "title",
        "phonetext" | "phone" => "phone",
        _ => "",
    }
}

fn sheet_pages(archive: &mut Archive<'_>) -> Result<Pages, Error> {
    let shared = if archive.index_for_name("xl/sharedStrings.xml").is_some() {
        let xml = xml(archive, "xl/sharedStrings.xml")?;
        Document::parse(&xml)
            .map_err(|_| UNREADABLE)?
            .descendants()
            .filter(|&n| tag(n, SHEET, "si"))
            .map(strings)
            .collect()
    } else {
        Vec::new()
    };
    let name = archive
        .file_names()
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| UNREADABLE)?
        .into_iter()
        .filter(|n| n.starts_with("xl/worksheets/sheet") && n.ends_with(".xml"))
        .min()
        .ok_or(UNREADABLE)?
        .into_owned();
    let xml = xml(archive, &name)?;
    let doc = Document::parse(&xml).map_err(|_| UNREADABLE)?;
    let mut rows = doc
        .descendants()
        .filter(|&n| tag(n, SHEET, "row"))
        .map(|row| row_cells(row, &shared));
    let mut pages = Pages::default();
    let Some(header) = rows.next() else {
        return Ok(pages);
    };
    let header: HashMap<_, _> = header
        .into_iter()
        .map(|(column, name)| (name.to_lowercase(), column))
        .collect();
    let column = |names: &[&str]| {
        names
            .iter()
            .find_map(|&name| header.get(name).map(String::as_str))
    };
    let page = column(&["page", "trang"]).ok_or(UNREADABLE)?;
    let translation = column(&[
        "english",
        "translation",
        "vietnamese",
        "tiếng việt",
        "bản dịch",
        "dịch",
        "spanish",
        "portuguese",
        "indonesian",
        "french",
        "german",
        "italian",
    ])
    .ok_or(UNREADABLE)?;
    let style = column(&["type", "loại"]);
    let original = column(&["japanese", "raw", "jp", "original", "tiếng nhật"]);
    let mut current = None;
    for row in rows {
        let cell = |column: Option<&str>| {
            column
                .and_then(|c| row.get(c))
                .map(String::as_str)
                .unwrap_or("")
        };
        // A merged page cell has a value only in its first row.
        let label = cell(Some(page));
        if !label.is_empty() {
            current = label
                .parse::<f64>()
                .ok()
                .filter(|n| n.is_finite())
                .map(|n| n as i64)
                .or_else(|| PAGE_HEADER.captures(label)?[1].parse().ok());
        }
        let Some(number) = current else {
            continue;
        };
        let line = clean(cell(Some(translation)));
        if line.is_empty() {
            continue;
        }
        let kind = kind(cell(style));
        let source: String = cell(original)
            .chars()
            .filter(|&c| !c.is_whitespace() && !matches!(c, '⟧' | '|'))
            .collect();
        let lines = pages.page(&PageKey::Number(number));
        if !source.is_empty() {
            lines.push(format!("⟦{kind}|{source}⟧{line}"));
        } else {
            for unit in split_lines(line).map(str::trim).filter(|s| !s.is_empty()) {
                lines.push(if kind.is_empty() {
                    unit.to_owned()
                } else {
                    format!("⟦{kind}⟧{unit}")
                });
            }
        }
    }
    Ok(pages)
}

pub fn parse(extension: &str, raw: &[u8]) -> Result<Vec<Page>, Error> {
    if raw.len() > MAX_BYTES {
        return Err(Error(413, "File bản dịch tối đa 2 MB."));
    }
    let pages = match extension {
        "txt" => {
            let text = std::str::from_utf8(raw)
                .map_err(|_| UNREADABLE)?
                .trim_start_matches('\u{feff}');
            paged(&split_lines(text).collect::<Vec<_>>())
        }
        "docx" => {
            let content = xml(&mut archive(raw)?, "word/document.xml")?;
            let doc = Document::parse(&content).map_err(|_| UNREADABLE)?;
            let lines = word_lines(&doc);
            paged(&lines.iter().map(String::as_str).collect::<Vec<_>>())
        }
        "xlsx" => sheet_pages(&mut archive(raw)?)?,
        _ => return Err(Error(422, "Chọn bản dịch dạng .txt, .docx hoặc .xlsx.")),
    };
    let mut pages = pages.entries;
    if pages.len() > 1 {
        pages.retain(|page| page.key != PageKey::Number(0) || !page.lines.is_empty());
    }
    if pages.iter().all(|page| page.lines.is_empty()) {
        return Err(Error(422, "Bản dịch chưa có câu thoại."));
    }
    Ok(pages)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn outside_text_uses_the_profile_role_for_unframed_text() {
        assert_eq!(kind("Outside Text"), "sfx");
        assert_eq!(kind("Outside"), "sfx");
    }

    #[test]
    fn named_pages_keep_numeric_dialogue_and_strip_notes() {
        let text = "\u{feff}=== Bìa.webp ===\r\n10\r\nT/N: bỏ\r\nchữ dọc: Tiêu đề\r\n=== 01.png ===\r\nTạm biệt";
        let output = parse("txt", text.as_bytes()).unwrap();
        assert_eq!(output[0].key, PageKey::Image("Bìa.webp".into()));
        assert_eq!(output[0].lines, ["10", "Tiêu đề"]);
        assert_eq!(output[1].lines, ["Tạm biệt"]);
    }

    #[test]
    fn xlsx_continues_merged_and_labelled_pages() {
        let sheet = format!(
            r#"<worksheet xmlns="{SHEET}"><sheetData>
                <row><c r="A1" t="inlineStr"><is><t>Page</t></is></c><c r="B1" t="inlineStr"><is><t>Translation</t></is></c></row>
                <row><c r="B2" t="inlineStr"><is><t>before any page</t></is></c></row>
                <row><c r="A3"><v>1</v></c><c r="B3" t="inlineStr"><is><t>one</t></is></c></row>
                <row><c r="B4" t="inlineStr"><is><t>two</t></is></c></row>
                <row><c r="A5"/><c r="B5" t="inlineStr"><is><t>three</t></is></c></row>
                <row><c r="A6"><v>2</v></c><c r="B6" t="inlineStr"><is><t>four</t></is></c></row>
                <row><c r="B7" t="inlineStr"><is><t>five</t></is></c></row>
                <row><c r="A8" t="inlineStr"><is><t>Page 3</t></is></c></row>
                <row><c r="B9" t="inlineStr"><is><t>six</t></is></c></row>
                <row><c r="A10" t="inlineStr"><is><t>Trang 4</t></is></c><c r="B10" t="inlineStr"><is><t>seven</t></is></c></row>
                <row><c r="A11" t="inlineStr"><is><t>invalid</t></is></c></row>
                <row><c r="B12" t="inlineStr"><is><t>no valid page</t></is></c></row>
            </sheetData><mergeCells count="2"><mergeCell ref="A3:A5"/><mergeCell ref="A6:A7"/></mergeCells></worksheet>"#
        );
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(
            "xl/worksheets/sheet1.xml",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(sheet.as_bytes()).unwrap();

        let pages = parse("xlsx", zip.finish().unwrap().get_ref()).unwrap();
        assert_eq!(pages.len(), 4);
        assert_eq!(pages[0].key, PageKey::Number(1));
        assert_eq!(pages[0].lines, ["one", "two", "three"]);
        assert_eq!(pages[1].key, PageKey::Number(2));
        assert_eq!(pages[1].lines, ["four", "five"]);
        assert_eq!(pages[2].key, PageKey::Number(3));
        assert_eq!(pages[2].lines, ["six"]);
        assert_eq!(pages[3].key, PageKey::Number(4));
        assert_eq!(pages[3].lines, ["seven"]);
    }

    #[test]
    fn xlsx_phonetic_guides_are_not_part_of_the_text() {
        let shared = format!(
            r#"<sst xmlns="{SHEET}">
                <si><t>漢字</t><rPh sb="0" eb="2"><t>カンジ</t></rPh></si>
                <si><r><t>日</t></r><r><t>本</t></r></si>
            </sst>"#
        );
        let sheet = format!(
            r#"<worksheet xmlns="{SHEET}"><sheetData>
                <row><c r="A1" t="inlineStr"><is><t>Page</t></is></c><c r="B1" t="inlineStr"><is><t>Japanese</t></is></c><c r="C1" t="inlineStr"><is><t>Translation</t></is></c></row>
                <row><c r="A2"><v>1</v></c><c r="B2" t="s"><v>0</v></c><c r="C2" t="inlineStr"><is><t>Kanji</t></is></c></row>
                <row><c r="A3"><v>1</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" t="inlineStr"><is><r><t>Ja</t></r><r><t>pan</t></r></is></c></row>
                <row><c r="A4"><v>1</v></c><c r="B4" t="inlineStr"><is><r><t>東京</t></r><r><t>スカイツリー</t></r><rPh sb="0" eb="2"><t>トウキョウ</t></rPh></is></c><c r="C4" t="inlineStr"><is><t>Tokyo Skytree</t></is></c></row>
                <row><c r="A5"><v>1</v></c><c r="B5" t="inlineStr"><is><t>山田太郎</t><rPh sb="0" eb="2"><t>ヤマダ</t></rPh><rPh sb="2" eb="4"><t>タロウ</t></rPh></is></c><c r="C5" t="inlineStr"><is><t>Yamada Taro</t></is></c></row>
            </sheetData></worksheet>"#
        );
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, content) in [
            ("xl/sharedStrings.xml", shared),
            ("xl/worksheets/sheet1.xml", sheet),
        ] {
            zip.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(content.as_bytes()).unwrap();
        }

        let pages = parse("xlsx", zip.finish().unwrap().get_ref()).unwrap();
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].key, PageKey::Number(1));
        assert_eq!(
            pages[0].lines,
            [
                "⟦|漢字⟧Kanji",
                "⟦|日本⟧Japan",
                "⟦|東京スカイツリー⟧Tokyo Skytree",
                "⟦|山田太郎⟧Yamada Taro",
            ]
        );
    }

    #[test]
    fn word_soft_breaks_keep_tagged_translations_together() {
        let word = format!(
            r#"<w:document xmlns:w="{WORD}"><w:body><w:p><w:r><w:t>Page 2</w:t></w:r></w:p><w:p><w:r><w:t>⟦cute|話⟧Một</w:t><w:br/><w:t>Hai</w:t></w:r></w:p><w:p><w:r><w:t>Ba</w:t><w:br/><w:t>Bốn</w:t></w:r></w:p></w:body></w:document>"#
        );
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(
            "word/document.xml",
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated),
        )
        .unwrap();
        zip.write_all(word.as_bytes()).unwrap();
        let result = parse("docx", zip.finish().unwrap().get_ref()).unwrap();
        assert_eq!(result[0].key, PageKey::Number(2));
        assert_eq!(result[0].lines, ["⟦cute|話⟧Một\nHai", "Ba", "Bốn"]);
    }

    #[test]
    fn word_tables_stay_under_their_page_heading() {
        let word = format!(
            r#"<w:document xmlns:w="{WORD}"><w:body><w:p><w:r><w:t>Page 1</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>first page line</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>Page 2</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>second page line</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>"#
        );
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(
            "word/document.xml",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(word.as_bytes()).unwrap();
        let result = parse("docx", zip.finish().unwrap().get_ref()).unwrap();
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].key, PageKey::Number(1));
        assert_eq!(result[0].lines, ["first page line"]);
        assert_eq!(result[1].key, PageKey::Number(2));
        assert_eq!(result[1].lines, ["second page line"]);
    }

    fn docx_lines(body: &str) -> Vec<String> {
        let word = format!(
            r#"<w:document xmlns:w="{WORD}"><w:body><w:p><w:r><w:t>Page 1</w:t></w:r></w:p>{body}</w:body></w:document>"#
        );
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(
            "word/document.xml",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(word.as_bytes()).unwrap();
        let mut pages = parse("docx", zip.finish().unwrap().get_ref()).unwrap();
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].key, PageKey::Number(1));
        pages.remove(0).lines
    }

    #[test]
    fn word_track_changes_load_as_if_accepted() {
        let lines = docx_lines(
            r#"<w:p><w:r><w:t xml:space="preserve">I will </w:t></w:r><w:del w:id="1"><w:r><w:delText>always</w:delText></w:r></w:del><w:ins w:id="2"><w:r><w:t>never</w:t></w:r><w:del w:id="3"><w:r><w:delText>ever</w:delText></w:r></w:del></w:ins><w:r><w:t xml:space="preserve"> forgive you.</w:t></w:r></w:p><w:p><w:pPr><w:rPr><w:ins w:id="4"/></w:rPr></w:pPr><w:ins w:id="5"><w:r><w:t>A new line.</w:t></w:r></w:ins></w:p><w:p><w:hyperlink><w:ins w:id="6"><w:r><w:t>A new link.</w:t></w:r></w:ins></w:hyperlink></w:p><w:p><w:moveFrom w:id="7"><w:r><w:t>Moved.</w:t></w:r></w:moveFrom></w:p><w:p><w:r><w:t>Last.</w:t></w:r></w:p><w:p><w:moveTo w:id="8"><w:r><w:t>Moved.</w:t></w:r></w:moveTo></w:p>"#,
        );
        assert_eq!(
            lines,
            [
                "I will never forgive you.",
                "A new line.",
                "A new link.",
                "Last.",
                "Moved."
            ]
        );
    }

    #[test]
    fn word_content_controls_keep_their_lines() {
        let lines = docx_lines(
            r#"<w:sdt><w:sdtPr/><w:sdtContent><w:p><w:r><w:t>one</w:t></w:r></w:p><w:sdt><w:sdtContent><w:p><w:r><w:t>two</w:t></w:r></w:p></w:sdtContent></w:sdt></w:sdtContent></w:sdt><w:tbl><w:sdt><w:sdtContent><w:tr><w:tc><w:sdt><w:sdtContent><w:p><w:r><w:t>three</w:t></w:r></w:p></w:sdtContent></w:sdt></w:tc></w:tr></w:sdtContent></w:sdt></w:tbl><w:p><w:r><w:t>four</w:t></w:r></w:p>"#,
        );
        assert_eq!(lines, ["one", "two", "three", "four"]);
    }

    #[test]
    fn word_contents_and_empty_controls_are_not_lines() {
        let lines = docx_lines(
            r#"<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr><w:sdtContent><w:p><w:r><w:t>Contents</w:t></w:r></w:p></w:sdtContent></w:sdt><w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>Click here to enter text.</w:t></w:r></w:p></w:sdtContent></w:sdt><w:p><w:r><w:t>hello</w:t></w:r></w:p>"#,
        );
        assert_eq!(lines, ["hello"]);
    }

    #[test]
    fn word_filled_controls_keep_their_lines() {
        for (value, kept) in [
            ("0", true),
            ("false", true),
            ("off", true),
            ("1", false),
            ("true", false),
            ("on", false),
        ] {
            let lines = docx_lines(&format!(
                r#"<w:sdt><w:sdtPr><w:showingPlcHdr w:val="{value}"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>hello</w:t></w:r></w:p></w:sdtContent></w:sdt><w:p><w:r><w:t>last</w:t></w:r></w:p>"#
            ));
            assert_eq!(lines.len() == 2, kept, "w:val={value}");
        }
    }

    #[test]
    fn numeric_dialogue_stays_when_page_headings_use_words() {
        let text = "Page 1\nHow many?\n100\nThat many!\nPage 2\nbye";
        let output = parse("txt", text.as_bytes()).unwrap();
        assert_eq!(output.len(), 2);
        assert_eq!(output[0].key, PageKey::Number(1));
        assert_eq!(output[0].lines, ["How many?", "100", "That many!"]);
        assert_eq!(output[1].key, PageKey::Number(2));
        assert_eq!(output[1].lines, ["bye"]);
    }

    #[test]
    fn bare_number_headings_still_start_pages_without_worded_headings() {
        let text = "1\nfirst\n2\nsecond";
        let output = parse("txt", text.as_bytes()).unwrap();
        assert_eq!(output.len(), 2);
        assert_eq!(output[0].key, PageKey::Number(1));
        assert_eq!(output[0].lines, ["first"]);
        assert_eq!(output[1].key, PageKey::Number(2));
        assert_eq!(output[1].lines, ["second"]);
    }
}
