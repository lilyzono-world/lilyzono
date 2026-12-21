//! Installed font family names for the bundled Studio. No font files leave Windows.

use std::{collections::BTreeMap, ptr};
use windows_sys::Win32::Graphics::Gdi::{
    DEFAULT_CHARSET, EnumFontFamiliesExW, GetDC, LOGFONTW, RASTER_FONTTYPE, ReleaseDC, TEXTMETRICW,
};

fn family_name(wide: &[u16]) -> Option<String> {
    let end = wide
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(wide.len());
    let name = String::from_utf16(&wide[..end]).ok()?;
    let name = name.trim();
    if name.is_empty()
        || name.starts_with('@')
        || name
            .chars()
            .any(|c| c.is_control() || matches!(c, '"' | '\'' | '\\'))
    {
        return None;
    }
    Some(name.to_owned())
}

unsafe extern "system" fn add_family(
    font: *const LOGFONTW,
    _: *const TEXTMETRICW,
    kind: u32,
    context: isize,
) -> i32 {
    if !font.is_null() && kind & RASTER_FONTTYPE == 0 {
        // GDI supplies a live LOGFONTW for the duration of this callback. The
        // context is our exclusively borrowed map for the synchronous call.
        let (font, names) = unsafe { (&*font, &mut *(context as *mut BTreeMap<String, String>)) };
        if let Some(name) = family_name(&font.lfFaceName) {
            names
                .entry(name.to_lowercase())
                .and_modify(|existing| {
                    if name < *existing {
                        existing.clone_from(&name);
                    }
                })
                .or_insert(name);
        }
    }
    1
}

fn installed_families() -> Vec<String> {
    let mut names = BTreeMap::<String, String>::new();
    let filter = LOGFONTW {
        lfCharSet: DEFAULT_CHARSET,
        ..Default::default()
    };
    // The screen DC is acquired and released on this thread. EnumFontFamiliesExW
    // does not retain the filter, callback, or context when it returns.
    unsafe {
        let dc = GetDC(ptr::null_mut());
        if !dc.is_null() {
            EnumFontFamiliesExW(
                dc,
                &filter,
                Some(add_family),
                &mut names as *mut _ as isize,
                0,
            );
            ReleaseDC(ptr::null_mut(), dc);
        }
    }
    names.into_values().collect()
}

fn studio_script(names: &[String]) -> String {
    let json = serde_json::to_string(names).unwrap_or_else(|_| "[]".to_owned());
    format!(
        "if (window === window.top && location.protocol === 'https:' && location.origin === 'https://{}') {{ Object.defineProperty(window, '__lilyzonoSystemFonts', {{ value: Object.freeze({json}) }}); }}",
        crate::studio::SITE,
    )
}

pub fn initialization_script() -> String {
    studio_script(&installed_families())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn family_names_keep_unicode_and_drop_aliases_and_unsafe_values() {
        let normalize = |s: &str| family_name(&s.encode_utf16().collect::<Vec<_>>());
        assert_eq!(
            normalize("  A Việt 日本\0ignored").as_deref(),
            Some("A Việt 日本")
        );
        for invalid in ["", "  ", "@Vertical", "A\nB", "A\"B", "A'B", "A\\B"] {
            assert_eq!(normalize(invalid), None);
        }
        assert_eq!(family_name(&[0xd800]), None);
    }

    #[test]
    fn font_data_is_json_and_limited_to_top_level_studio() {
        let script = studio_script(&["A\"; alert(1);//".into()]);
        assert!(script.contains("window === window.top"));
        assert!(script.contains("location.protocol === 'https:'"));
        assert!(script.contains("location.origin === 'https://lilyzono.pages.dev'"));
        assert!(script.contains(r#"Object.freeze(["A\"; alert(1);//"])"#));
    }

    #[test]
    fn windows_families_are_sorted_and_unique_when_available() {
        let names = installed_families();
        assert!(
            names
                .windows(2)
                .all(|pair| pair[0].to_lowercase() < pair[1].to_lowercase())
        );
        if !names.is_empty() {
            assert!(
                names.iter().any(|name| name.eq_ignore_ascii_case("Arial")
                    || name.eq_ignore_ascii_case("Segoe UI"))
            );
        }
    }
}
