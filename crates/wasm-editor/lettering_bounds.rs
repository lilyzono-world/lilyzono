//! Fit each complete line band inside the balloon, including its stroke.
//! Like Koharu's path rooms, a line uses the intersection of the interior
//! across its height, rather than just the balloon's bounding rectangle.
use super::Rect;
use serde_json::Value;

struct Contour {
    top: f64,
    rows: Vec<[f64; 2]>,
}

pub(super) struct Bounds {
    limit: Rect,
    ellipse: Option<Rect>,
    contour: Option<Contour>,
    above: f64,
    below: f64,
    side: f64,
}

impl Bounds {
    pub(super) fn new(
        limit: Rect,
        room: Rect,
        ellipse: bool,
        contour: &Value,
        metrics: &Value,
    ) -> Self {
        let contour = (|| {
            let top = contour["top"].as_f64().filter(|n| n.is_finite())?;
            let rows = contour["rows"].as_array()?;
            if rows.is_empty() || rows.len() > 16_384 {
                return None;
            }
            let rows = rows
                .iter()
                .map(|row| {
                    let left = row[0].as_f64().filter(|n| n.is_finite())?;
                    let right = row[1].as_f64().filter(|n| n.is_finite())?;
                    Some([left, right])
                })
                .collect::<Option<Vec<_>>>()?;
            Some(Contour { top, rows })
        })();
        let ellipse = (ellipse && contour.is_none()).then_some(limit);
        // The outline is exact; the detected box of a joined balloon may hold
        // only one of its lobes.
        let limit = if contour.is_some() {
            room
        } else {
            Rect {
                left: limit.left.max(room.left),
                top: limit.top.max(room.top),
                right: limit.right.min(room.right),
                bottom: limit.bottom.min(room.bottom),
            }
        };
        Self {
            limit,
            ellipse,
            contour,
            above: metrics["above"].as_f64().unwrap_or(0.6).clamp(0.1, 2.0),
            below: metrics["below"].as_f64().unwrap_or(0.6).clamp(0.1, 2.0),
            side: metrics["side"].as_f64().unwrap_or(0.0).clamp(0.0, 2.0),
        }
    }

    fn span(&self, top: f64, bottom: f64) -> Option<[f64; 2]> {
        if top < self.limit.top || bottom > self.limit.bottom || top >= bottom {
            return None;
        }
        let mut left = self.limit.left;
        let mut right = self.limit.right;
        if let Some(ellipse) = self.ellipse {
            let (cx, cy) = ellipse.center();
            let ry = (ellipse.bottom - ellipse.top) / 2.0;
            let y = (top - cy).abs().max((bottom - cy).abs()) / ry;
            if y >= 1.0 {
                return None;
            }
            let half = (ellipse.right - ellipse.left) / 2.0 * (1.0 - y * y).sqrt();
            left = left.max(cx - half);
            right = right.min(cx + half);
        }
        if let Some(contour) = &self.contour {
            if top < contour.top || bottom > contour.top + contour.rows.len() as f64 {
                return None;
            }
            let start = (top - contour.top).floor() as usize;
            let end = (bottom - contour.top).ceil() as usize;
            for &[l, r] in &contour.rows[start..end] {
                if r <= l {
                    return None;
                }
                left = left.max(l);
                right = right.min(r);
            }
        }
        (right > left).then_some([left, right])
    }

    pub(super) fn centered_widths(
        &self,
        frame: Rect,
        rows: usize,
        size: u32,
        leading: f64,
        stroke: f64,
    ) -> Option<Vec<f64>> {
        let size = f64::from(size);
        let (cx, cy) = frame.center();
        let pitch = size * leading;
        let first = cy - (rows - 1) as f64 * pitch / 2.0;
        let air = stroke / 2.0 + 1.0;
        let side = air + size * self.side;
        let frame_width = frame.right - frame.left;
        (0..rows)
            .map(|row| {
                let y = first + row as f64 * pitch;
                let [left, right] =
                    self.span(y - size * self.above - air, y + size * self.below + air)?;
                let width = frame_width.min(2.0 * ((cx - left).min(right - cx) - side));
                (width > 0.0).then_some(width)
            })
            .collect()
    }

    pub(super) fn fits(
        &self,
        frame: Rect,
        rows: &[String],
        size: u32,
        leading: f64,
        stroke: f64,
        align: &str,
        measure: impl Fn(&str) -> f64,
    ) -> bool {
        let size = f64::from(size);
        let pitch = size * leading;
        let first = frame.center().1 - (rows.len() - 1) as f64 * pitch / 2.0;
        let air = stroke / 2.0 + 1.0;
        rows.iter().enumerate().all(|(i, text)| {
            if text.is_empty() {
                return true;
            }
            let y = first + i as f64 * pitch;
            let Some([left, right]) =
                self.span(y - size * self.above - air, y + size * self.below + air)
            else {
                return false;
            };
            let width = measure(text);
            let x = match align {
                "left" => frame.left,
                "right" => frame.right - width,
                _ => frame.center().0 - width / 2.0,
            };
            let side = air + size * self.side;
            width.is_finite() && x - side >= left && x + width + side <= right
        })
    }
}
