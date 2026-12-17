use super::imaging::with_rgba;
use std::cell::Cell;

thread_local! {
    static BOUNDS: Cell<[u32; 4]> = const { Cell::new([0; 4]) };
}

fn rules(search: impl Iterator<Item = usize>, meets: impl Fn(usize) -> bool) -> Vec<Option<usize>> {
    let mut rules = Vec::with_capacity(7);
    let mut in_rule = false;
    for at in search {
        let next = meets(at);
        if next && !in_rule {
            rules.push(Some(at));
            if rules.len() == 6 {
                break;
            }
        }
        in_rule = next;
    }
    // A frame may extend flush through one edge of a cropped page.
    rules.push(None);
    rules
}

/// Find a rectangular frame around a text group. Short dark runs inside the
/// artwork are only proposals: all four sides must agree at their corners.
#[unsafe(no_mangle)]
pub extern "C" fn cleanup_panel(
    w: usize,
    h: usize,
    l: usize,
    t: usize,
    r: usize,
    b: usize,
) -> *const u32 {
    if l >= r || t >= b || r > w || b > h {
        return std::ptr::null();
    }
    let panel = with_rgba(|rgba| {
        if rgba.len() != w.saturating_mul(h).saturating_mul(4) {
            return None;
        }
        let dark = |x, y| {
            let i = 4 * (y * w + x);
            rgba[i..i + 3].iter().all(|&v| v < 155)
        };
        let vertical = |x| {
            let trim = (b - t) / 5;
            let low = t + trim;
            let high = b - trim;
            (low..high).filter(|&y| dark(x, y)).count() * 5 >= (high - low) * 4
        };
        let horizontal = |y| {
            let trim = (r - l) / 5;
            let low = l + trim;
            let high = r - trim;
            (low..high).filter(|&x| dark(x, y)).count() * 5 >= (high - low) * 4
        };
        // The source box can include a couple of frame pixels. Search from
        // the inside out to find the innermost stroke of a double-width rule.
        let inset_x = ((r - l) / 8).min(3);
        let inset_y = ((b - t) / 8).min(3);
        let sides = [
            rules((0..l + inset_x).rev(), vertical),
            rules((0..t + inset_y).rev(), horizontal),
            rules(r.saturating_sub(inset_x)..w, vertical),
            rules(b.saturating_sub(inset_y)..h, horizontal),
        ];
        let mut best = None;
        for &left_rule in &sides[0] {
            for &top_rule in &sides[1] {
                for &right_rule in &sides[2] {
                    for &bottom_rule in &sides[3] {
                        let n_missing = [left_rule, top_rule, right_rule, bottom_rule]
                            .into_iter()
                            .filter(Option::is_none)
                            .count();
                        if n_missing > 1 {
                            continue;
                        }
                        let left = left_rule.unwrap_or(0);
                        let top = top_rule.unwrap_or(0);
                        let right = right_rule.unwrap_or(w - 1);
                        let bottom = bottom_rule.unwrap_or(h - 1);
                        if right - left < 24 || bottom - top < 24 {
                            continue;
                        }
                        let score = (n_missing, right - left + bottom - top);
                        if best.is_some_and(|(current, _)| current <= score) {
                            continue;
                        }
                        let corner = |x: usize, y: usize| {
                            (y.saturating_sub(2)..=(y + 2).min(h - 1)).any(|yy| {
                                (x.saturating_sub(2)..=(x + 2).min(w - 1)).any(|xx| dark(xx, yy))
                            })
                        };
                        if ![(left, top), (right, top), (left, bottom), (right, bottom)]
                            .into_iter()
                            .all(|(x, y)| corner(x, y))
                        {
                            continue;
                        }
                        let v = |x| {
                            (top..=bottom).filter(|&y| dark(x, y)).count() * 9
                                >= (bottom - top + 1) * 8
                        };
                        let across = |y| {
                            (left..=right).filter(|&x| dark(x, y)).count() * 9
                                >= (right - left + 1) * 8
                        };
                        if !left_rule.is_none_or(v)
                            || !right_rule.is_none_or(v)
                            || !top_rule.is_none_or(across)
                            || !bottom_rule.is_none_or(across)
                        {
                            continue;
                        }
                        // Preserve the faint inner edge beside a drawn rule.
                        best = Some((
                            score,
                            [
                                left_rule.map_or(0, |x| x + 2) as u32,
                                top_rule.map_or(0, |y| y + 2) as u32,
                                right_rule.map_or(w, |x| x - 1) as u32,
                                bottom_rule.map_or(h, |y| y - 1) as u32,
                            ],
                        ));
                    }
                }
            }
        }
        best.map(|(_, panel)| panel)
    });
    let Some(panel) = panel else {
        return std::ptr::null();
    };
    BOUNDS.with(|bounds| {
        bounds.set(panel);
        bounds.as_ptr().cast()
    })
}
