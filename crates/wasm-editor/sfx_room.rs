use super::imaging::with_rgba;

/// Find the span around the source anchor between continuous panel rules.
#[unsafe(no_mangle)]
pub extern "C" fn sfx_panel_span(width: usize, height: usize, anchor: usize) -> u32 {
    with_rgba(|rgba| {
        if height < 4
            || anchor >= width
            || width > u16::MAX as usize
            || rgba.len() != width.saturating_mul(height).saturating_mul(4)
        {
            return 0;
        }
        let is_rule = |x: usize| {
            let dark = (0..height)
                .filter(|&y| {
                    let offset = 4 * (y * width + x);
                    rgba[offset..offset + 3]
                        .iter()
                        .all(|&channel| channel < 165)
                })
                .count();
            dark * 5 >= height * 4
        };
        if is_rule(anchor) {
            return 0;
        }
        let left = (0..anchor).rfind(|&x| is_rule(x)).map_or(0, |x| x + 1);
        let right = (anchor + 1..width).find(|&x| is_rule(x)).unwrap_or(width);
        left as u32 | (right as u32) << 16
    })
}
