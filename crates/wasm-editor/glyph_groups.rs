use std::cell::RefCell;

thread_local! {
    static GROUPS: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
}

/// Cluster independent model strokes after the layout boxes have claimed
/// their own lettering. Tiny fragments and isolated ruled lines are ignored.
#[unsafe(no_mangle)]
pub extern "C" fn unclaimed_glyph_groups(width: usize, height: usize) -> *const u32 {
    let regions = super::imaging::with_rgba(|rgba| {
        lilyzono_pipeline::cleanup::glyph_groups::unclaimed_glyph_groups(width, height, rgba)
    });
    GROUPS.with_borrow_mut(|out| {
        out.clear();
        out.push(regions.len() as u32);
        for rect in regions {
            out.extend(rect);
        }
        out.as_ptr()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::imaging::prepare_rgba;

    #[test]
    fn unclaimed_glyph_groups_encodes_count_header() {
        let ptr = prepare_rgba(4 * 4);
        // SAFETY: buffer just resized for 16 RGBA pixels.
        unsafe { std::slice::from_raw_parts_mut(ptr, 16 * 4) }.fill(0);
        let out = unclaimed_glyph_groups(4, 4);
        assert!(!out.is_null());
        // SAFETY: GROUPS holds at least the count element.
        assert_eq!(unsafe { *out }, 0);
    }
}
