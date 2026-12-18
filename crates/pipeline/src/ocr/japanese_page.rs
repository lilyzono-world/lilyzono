#[allow(clippy::too_many_arguments)]
pub fn should_use_simple_ocr_layout(
    detector: Option<&str>,
    cpu_only: bool,
    live_tab: bool,
    source_lang: &str,
    rtl: bool,
    recognize: bool,
    review_started_at: Option<f64>,
    sfx_mode: &str,
) -> bool {
    detector.is_none()
        && !cpu_only
        && !live_tab
        && source_lang == "ja"
        && rtl
        && recognize
        && review_started_at.is_none()
        && sfx_mode != "keep"
}

pub fn merge_region_ocr_texts(
    texts: &[String],
    is_free_text: &[bool],
    extra: &[String],
) -> Vec<String> {
    let mut index = 0usize;
    texts
        .iter()
        .enumerate()
        .map(|(i, t)| {
            let needs_ocr = t.is_empty() || is_free_text.get(i).copied().unwrap_or(false);
            if needs_ocr {
                let next = extra.get(index).map(String::as_str).unwrap_or("");
                index += 1;
                if next.is_empty() {
                    t.clone()
                } else {
                    next.to_string()
                }
            } else {
                t.clone()
            }
        })
        .collect()
}
