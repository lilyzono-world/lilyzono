//! The font each line of a page is drawn with: its own, the page's, or that
//! of its role, and an open font where this computer does not have that one.

/// The profile's font for plain dialogue. Lines keep it by this name, whatever
/// the font is called on this computer.
pub const DIALOGUE_FONT: &str = "000 WildWords2 TB";
/// Line spacing of `DIALOGUE_FONT` where the marks of Vietnamese do not set it.
const DIALOGUE_LEADING: f64 = 1.28;
const VIETNAMESE_HANDWRITING: &str = "Shantell Sans";
const VIETNAMESE_PLAIN: &str = "Be Vietnam Pro";
const LATIN_DIALOGUE: &str = "Comic Neue";
const COMIC_CAPITALS: &str = "Bangers";

/// A font of the profile, and whether this computer has it under that name.
pub struct RoleFont<'a> {
    pub role: &'a str,
    pub family: &'a str,
    pub ready: bool,
}

pub struct FontRules<'a> {
    pub roles: &'a [RoleFont<'a>],
    pub page_font: &'a str,
    /// The page font that stands for "each role has a font of its own".
    pub default_font: &'a str,
    pub language: &'a str,
    /// What `DIALOGUE_FONT` is called on this computer, if it is there.
    pub installed_dialogue: Option<&'a str>,
    /// The font the user wants for plain dialogue in place of `DIALOGUE_FONT`.
    pub chosen_dialogue: Option<&'a str>,
    /// Open fonts that could not be loaded.
    pub unavailable: &'a [&'a str],
}

/// A line as it is saved.
pub struct FontEntry<'a> {
    pub kind: &'a str,
    pub role: Option<&'a str>,
    pub font: Option<&'a str>,
    pub vertical: bool,
    pub leading: Option<f64>,
    pub italic: Option<bool>,
    pub uppercase: Option<bool>,
}

/// What to draw a line with. `None` leaves a value as it is saved.
#[derive(Debug, Default, PartialEq)]
pub struct EntryFont<'a> {
    pub font: Option<&'a str>,
    pub role: Option<&'a str>,
    pub leading: Option<f64>,
    pub italic: Option<bool>,
    pub uppercase: Option<bool>,
}

/// The open font for a role whose own font is not on this computer.
fn vietnamese_fallback(role: &str) -> &'static str {
    match role {
        "sfx" => COMIC_CAPITALS,
        "square" => VIETNAMESE_PLAIN,
        _ => VIETNAMESE_HANDWRITING,
    }
}

fn of_role<'a>(entry: &FontEntry<'a>, rules: &FontRules<'a>) -> EntryFont<'a> {
    let own = entry.font.map(str::trim).filter(|font| !font.is_empty());
    if entry.vertical
        || own.is_some_and(|font| font != DIALOGUE_FONT)
        || (own.is_none() && rules.page_font != rules.default_font)
    {
        return EntryFont::default();
    }
    let role = entry.role.unwrap_or(if entry.kind == "dialogue" {
        "normal"
    } else {
        "sfx"
    });
    let chosen = rules
        .chosen_dialogue
        .filter(|_| own.is_none() && role == "normal");
    let of_profile = || {
        // Of two fonts with one role the last counts.
        let found = rules.roles.iter().rfind(|font| font.role == role);
        found.map(|font| font.family)
    };
    let Some(font) = own.or(chosen).or_else(of_profile) else {
        return EntryFont::default();
    };
    EntryFont {
        font: Some(font),
        role: Some(role),
        leading: (font == DIALOGUE_FONT && rules.language != "vi")
            .then(|| entry.leading.unwrap_or(DIALOGUE_LEADING)),
        italic: (role == "thought").then(|| entry.italic.unwrap_or(true)),
        // WildWords draws small letters as capitals. The font in its place
        // letters the page the same way.
        uppercase: chosen.map(|_| entry.uppercase.unwrap_or(true)),
    }
}

/// The font of every line. When an open font it names cannot be loaded, ask
/// again with that font in `unavailable`.
pub fn entry_fonts<'a>(entries: &[FontEntry<'a>], rules: &FontRules<'a>) -> Vec<EntryFont<'a>> {
    let loads = |font: &str| !rules.unavailable.contains(&font);
    let missing = |font: &str| {
        let mut roles = rules.roles.iter().filter(|role| role.family == font);
        roles.any(|role| !role.ready)
    };
    let missing_role = |font: &str, wanted: &[&str]| {
        let mut roles = rules.roles.iter();
        roles.any(|role| role.family == font && !role.ready && wanted.contains(&role.role))
    };
    entries
        .iter()
        .map(|entry| {
            let mut result = of_role(entry, rules);
            let mut font = result.font.or(entry.font);
            if font == Some(DIALOGUE_FONT) && rules.installed_dialogue.is_some() {
                font = rules.installed_dialogue;
                result.font = font;
            }
            let Some(font) = font else { return result };
            if rules.language != "vi" {
                let fallback =
                    if entry.kind == "dialogue" && missing_role(font, &["normal", "thought"]) {
                        LATIN_DIALOGUE
                    } else if missing_role(font, &["sfx"]) {
                        COMIC_CAPITALS
                    } else {
                        return result;
                    };
                if loads(fallback) {
                    result.font = Some(fallback);
                }
            } else if missing(font) {
                if font == DIALOGUE_FONT {
                    result.font = Some(if loads(VIETNAMESE_HANDWRITING) {
                        VIETNAMESE_HANDWRITING
                    } else {
                        rules.default_font
                    });
                    // WildWords already draws lower-case input as comic capitals.
                    result.uppercase = Some(entry.uppercase.unwrap_or(true));
                } else if let Some(role) = result.role.or(entry.role) {
                    let preferred = vietnamese_fallback(role);
                    let open = [preferred, VIETNAMESE_PLAIN];
                    if let Some(found) = open.into_iter().find(|font| loads(font)) {
                        result.font = Some(found);
                    }
                }
            }
            result
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROLES: [(&str, &str); 4] = [
        ("normal", DIALOGUE_FONT),
        ("thought", "Thought"),
        ("square", "Square"),
        ("sfx", "Effect"),
    ];

    fn roles(ready: bool) -> Vec<RoleFont<'static>> {
        let font = |(role, family)| RoleFont {
            role,
            family,
            ready,
        };
        ROLES.into_iter().map(font).collect()
    }

    fn rules<'a>(roles: &'a [RoleFont<'a>], language: &'a str) -> FontRules<'a> {
        FontRules {
            roles,
            page_font: "Arial",
            default_font: "Arial",
            language,
            installed_dialogue: roles[0].ready.then_some(DIALOGUE_FONT),
            chosen_dialogue: None,
            unavailable: &[],
        }
    }

    fn line<'a>(role: Option<&'a str>, font: Option<&'a str>) -> FontEntry<'a> {
        FontEntry {
            kind: "dialogue",
            role,
            font,
            vertical: false,
            leading: None,
            italic: None,
            uppercase: None,
        }
    }

    #[test]
    fn a_line_without_a_font_gets_that_of_its_role() {
        let roles = roles(true);
        let entries = ROLES.map(|(role, _)| line(Some(role), None));
        let english = entry_fonts(&entries, &rules(&roles, "en"));
        for (got, (role, family)) in english.iter().zip(ROLES) {
            assert_eq!((got.role, got.font), (Some(role), Some(family)));
        }
        assert_eq!(english[0].leading, Some(1.28));
        assert_eq!(english[1].italic, Some(true));
        // Vietnamese lines are spaced by the marks in them.
        let vietnamese = entry_fonts(&entries, &rules(&roles, "vi"));
        assert_eq!(vietnamese[0].leading, None);

        let mut manual = line(None, None);
        manual.leading = Some(1.5);
        assert_eq!(
            entry_fonts(&[manual], &rules(&roles, "en"))[0].leading,
            Some(1.5)
        );
        // Its own font and the font of the page come first.
        let own = [line(None, Some("My Lettering"))];
        assert_eq!(
            entry_fonts(&own, &rules(&roles, "en")),
            [EntryFont::default()]
        );
        let page = FontRules {
            page_font: "Page",
            ..rules(&roles, "en")
        };
        assert_eq!(
            entry_fonts(&[line(None, None)], &page),
            [EntryFont::default()]
        );
    }

    #[test]
    fn a_font_that_is_missing_has_an_open_one_in_its_place() {
        let roles = roles(false);
        let entries = ROLES.map(|(role, _)| line(Some(role), None));
        let fonts = |language, unavailable: &[&str]| {
            let rules = FontRules {
                unavailable,
                ..rules(&roles, language)
            };
            let found = entry_fonts(&entries, &rules);
            found
                .iter()
                .map(|entry| entry.font.unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            fonts("vi", &[]),
            [
                "Shantell Sans",
                "Shantell Sans",
                "Be Vietnam Pro",
                "Bangers"
            ]
        );
        assert_eq!(
            fonts("vi", &["Shantell Sans", "Bangers"]),
            [
                "Arial",
                "Be Vietnam Pro",
                "Be Vietnam Pro",
                "Be Vietnam Pro"
            ]
        );
        assert_eq!(
            fonts("vi", &["Shantell Sans", "Bangers", "Be Vietnam Pro"]),
            ["Arial", "Thought", "Square", "Effect"]
        );
        assert_eq!(
            fonts("en", &[]),
            ["Comic Neue", "Comic Neue", "Square", "Bangers"]
        );
        assert_eq!(
            fonts("en", &["Comic Neue"]),
            [DIALOGUE_FONT, "Thought", "Square", "Bangers"]
        );
        let found = entry_fonts(&entries, &rules(&roles, "vi"));
        assert_eq!(found[0].uppercase, Some(true));
        assert_eq!(found[1].uppercase, None);
    }

    #[test]
    fn the_chosen_font_takes_the_place_of_wildwords() {
        for ready in [true, false] {
            let roles = roles(ready);
            for language in ["vi", "en"] {
                let rules = FontRules {
                    chosen_dialogue: Some("Patrick Hand"),
                    ..rules(&roles, language)
                };
                let mut small = line(Some("normal"), None);
                small.uppercase = Some(false);
                let entries = [line(None, None), small, line(Some("thought"), None)];
                let found = entry_fonts(&entries, &rules);
                assert_eq!(found[0].font, Some("Patrick Hand"));
                assert_eq!((found[0].uppercase, found[0].leading), (Some(true), None));
                assert_eq!(found[1].uppercase, Some(false));
                assert_ne!(found[2].font, Some("Patrick Hand"));
                // WildWords asked for by name stays WildWords.
                let by_name = entry_fonts(&[line(None, Some(DIALOGUE_FONT))], &rules);
                assert_ne!(by_name[0].font, Some("Patrick Hand"));
            }
        }
    }
}
