//! The order a page's boxes are read in: boxes that share more than half of
//! the lower one's height are on one row and go right to left (or left to
//! right), other boxes go top to bottom.
//!
//! The comparison isn't a total order: three boxes can each come before the
//! next in a circle. The sort therefore decides the result, and this uses
//! V8's, so pages keep the order they had when this was TypeScript.

use crate::cleanup::windows::Rect;
use lilyzono_js_text::array_sort::v8_sort;

/// Negative when `a` is read before `b`.
pub fn compare(a: Rect, b: Rect, rtl: bool) -> f64 {
    let shared = a.bottom.min(b.bottom) - a.top.max(b.top);
    if shared > (a.bottom - a.top).min(b.bottom - b.top) * 0.5 {
        if rtl {
            b.right - a.right
        } else {
            a.left - b.left
        }
    } else {
        a.top - b.top
    }
}

/// Sorts items into reading order by the box `rect` gives for each.
pub fn sort<T: Copy>(items: &mut [T], rtl: bool, rect: impl Fn(&T) -> Rect) {
    v8_sort(items, |a, b| compare(rect(a), rect(b), rtl));
}

/// Puts each added box before the first box that is read after it, or at the
/// end, and leaves the order of the others alone. Returns indices into
/// `kept` followed by `added`.
pub fn insert(kept: &[Rect], added: &[Rect], rtl: bool) -> Vec<usize> {
    let mut order: Vec<usize> = (0..kept.len()).collect();
    let at = |index: usize| match index.checked_sub(kept.len()) {
        Some(new) => added[new],
        None => kept[index],
    };
    for (i, &new) in added.iter().enumerate() {
        let place = order
            .iter()
            .position(|&other| compare(new, at(other), rtl) < 0.0)
            .unwrap_or(order.len());
        order.insert(place, kept.len() + i);
    }
    order
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(left: f64, top: f64) -> Rect {
        Rect::new(left, top, left + 10.0, top + 20.0)
    }

    #[test]
    fn a_row_follows_the_reading_direction_and_rows_go_down() {
        let boxes = [
            row(0.0, 0.0),
            row(50.0, 9.0),
            row(20.0, 60.0),
            row(90.0, 2.0),
        ];
        let order = |rtl| {
            let mut items = [0, 1, 2, 3];
            sort(&mut items, rtl, |&i| boxes[i]);
            items
        };
        assert_eq!(order(true), [3, 1, 0, 2]);
        assert_eq!(order(false), [0, 1, 3, 2]);
    }

    #[test]
    fn sharing_exactly_half_the_height_is_another_row() {
        let (upper, lower) = (row(0.0, 0.0), row(50.0, 10.0));
        assert!(compare(upper, lower, true) < 0.0);
        assert!(compare(upper, row(50.0, 9.0), true) > 0.0);
    }

    #[test]
    fn added_boxes_take_their_place_among_kept_ones() {
        // The reader has put the kept boxes in an order of their own.
        let kept = [row(0.0, 100.0), row(90.0, 0.0), row(0.0, 0.0)];
        let added = [row(50.0, 0.0), row(0.0, 300.0), row(50.0, 100.0)];
        assert_eq!(insert(&kept, &added, true), [3, 5, 0, 1, 2, 4]);
        assert_eq!(insert(&kept, &added, false), [3, 0, 1, 2, 5, 4]);
        assert_eq!(insert(&[], &added, true), [0, 2, 1]);
    }
}
