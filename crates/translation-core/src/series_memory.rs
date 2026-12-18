use crate::pronoun_memory::{CharacterProfile, CharacterRelation, TranslationTerm};
use lilyzono_unicode::js_trim;
use serde::{Deserialize, Serialize};

const VALID_REGISTERS: &[&str] = &["natural", "literal", "historical", "school", "xianxia"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedSeriesFields {
    pub register: String,
    pub learn_from_api: bool,
    pub characters: Vec<CharacterProfile>,
    pub relations: Vec<CharacterRelation>,
    pub terms: Vec<TranslationTerm>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormattedSeriesFields {
    pub characters_text: String,
    pub relations_text: String,
    pub terms_text: String,
}

pub fn rows(value: &str) -> Vec<&str> {
    value
        .split('\n')
        .map(|line| js_trim(line.strip_suffix('\r').unwrap_or(line)))
        .filter(|line| !line.is_empty())
        .collect()
}

pub fn cells(row_text: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut cell = String::new();
    let mut chars = row_text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            if matches!(chars.peek(), Some('\\' | '|'))
                && let Some(escaped) = chars.next()
            {
                cell.push(escaped);
                continue;
            }
            cell.push(ch);
        } else if ch == '|' {
            result.push(js_trim(&cell).to_string());
            cell.clear();
        } else {
            cell.push(ch);
        }
    }
    result.push(js_trim(&cell).to_string());
    result
}

pub fn format_row(values: &[Option<&str>]) -> String {
    let mut parts = Vec::with_capacity(values.len());
    for v in values {
        let raw = v.unwrap_or("");
        let mut escaped = String::with_capacity(raw.len());
        for ch in raw.chars() {
            if ch == '\\' || ch == '|' {
                escaped.push('\\');
            }
            escaped.push(ch);
        }
        parts.push(escaped);
    }
    let mut joined = parts.join(" | ");
    while joined.ends_with(" | ") {
        joined.truncate(joined.len() - 3);
    }
    joined
}

pub fn parse_series_memory_fields(
    register: &str,
    learn_from_api: bool,
    characters_text: &str,
    relations_text: &str,
    terms_text: &str,
) -> Option<ParsedSeriesFields> {
    let chars: Vec<Vec<String>> = rows(characters_text).into_iter().map(cells).collect();
    let pairs: Vec<Vec<String>> = rows(relations_text).into_iter().map(cells).collect();
    let words: Vec<Vec<String>> = rows(terms_text).into_iter().map(cells).collect();

    if chars.len() > 24
        || chars
            .iter()
            .any(|p| p.is_empty() || p[0].is_empty() || p.len() > 2)
    {
        return None;
    }
    if pairs.len() > 36
        || pairs
            .iter()
            .any(|p| p.len() < 4 || p.len() > 5 || p[..4].iter().any(|s| s.is_empty()))
    {
        return None;
    }
    if words.len() > 40
        || words
            .iter()
            .any(|p| p.len() != 2 || p[0].is_empty() || p[1].is_empty())
    {
        return None;
    }

    let reg = VALID_REGISTERS
        .iter()
        .copied()
        .find(|&v| v == register)
        .unwrap_or("natural")
        .to_string();

    Some(ParsedSeriesFields {
        register: reg,
        learn_from_api,
        characters: chars
            .into_iter()
            .map(|p| CharacterProfile {
                name: p[0].clone(),
                traits: p.get(1).filter(|s| !s.is_empty()).cloned(),
            })
            .collect(),
        relations: pairs
            .into_iter()
            .map(|p| CharacterRelation {
                speaker: p[0].clone(),
                listener: p[1].clone(),
                self_pronoun: p[2].clone(),
                other_pronoun: p[3].clone(),
                note: p.get(4).filter(|s| !s.is_empty()).cloned(),
            })
            .collect(),
        terms: words
            .into_iter()
            .map(|p| TranslationTerm {
                source: p[0].clone(),
                target: p[1].clone(),
            })
            .collect(),
    })
}

pub fn format_series_memory_fields(
    characters: &[CharacterProfile],
    relations: &[CharacterRelation],
    terms: &[TranslationTerm],
) -> FormattedSeriesFields {
    FormattedSeriesFields {
        characters_text: characters
            .iter()
            .map(|c| format_row(&[Some(&c.name), c.traits.as_deref()]))
            .collect::<Vec<_>>()
            .join("\n"),
        relations_text: relations
            .iter()
            .map(|r| {
                format_row(&[
                    Some(&r.speaker),
                    Some(&r.listener),
                    Some(&r.self_pronoun),
                    Some(&r.other_pronoun),
                    r.note.as_deref(),
                ])
            })
            .collect::<Vec<_>>()
            .join("\n"),
        terms_text: terms
            .iter()
            .map(|t| format_row(&[Some(&t.source), Some(&t.target)]))
            .collect::<Vec<_>>()
            .join("\n"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_escaped_pipe_and_backslash_cells() {
        let parsed = parse_series_memory_fields(
            "school",
            true,
            "Nagi | chị của Sora\nAoi",
            "Sora | Nagi | em | chị | note \\| extra \\\\ more",
            "部活 | câu lạc bộ",
        )
        .unwrap();
        assert_eq!(parsed.register, "school");
        assert_eq!(
            parsed.relations[0].note.as_deref(),
            Some("note | extra \\ more")
        );

        let formatted =
            format_series_memory_fields(&parsed.characters, &parsed.relations, &parsed.terms);
        assert_eq!(formatted.characters_text, "Nagi | chị của Sora\nAoi");
        assert_eq!(
            formatted.relations_text,
            "Sora | Nagi | em | chị | note \\| extra \\\\ more"
        );
        assert_eq!(formatted.terms_text, "部活 | câu lạc bộ");
    }

    #[test]
    fn rejects_invalid_counts_and_shapes() {
        assert!(parse_series_memory_fields("natural", true, "A | b | c", "", "").is_none());
        assert!(parse_series_memory_fields("natural", true, "", "A | B | c", "").is_none());
        assert!(parse_series_memory_fields("natural", true, "", "", "only_one").is_none());
        let too_many_chars = (0..25)
            .map(|i| format!("Char{i}"))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(parse_series_memory_fields("natural", true, &too_many_chars, "", "").is_none());
    }
}
