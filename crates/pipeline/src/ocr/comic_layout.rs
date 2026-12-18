use super::sfx_detections::{CORROBORATED_SMALL_SCORE, DetectionBoxTuple};

pub fn tile_offsets(length: usize, tile_size: usize) -> Vec<usize> {
    let mut positions = Vec::new();
    let last = length.saturating_sub(tile_size);
    let step = ((tile_size as f64 * 0.7).floor() as usize).max(1);
    let mut position = 0usize;
    while position < last {
        positions.push(position);
        position += step;
    }
    positions.push(last);
    positions
}

pub fn filter_slice_detections(
    boxes: &[DetectionBoxTuple],
    slice_left: f64,
    slice_width: f64,
    image_width: f64,
) -> Vec<DetectionBoxTuple> {
    boxes
        .iter()
        .copied()
        .filter(|&[left, _, right, _, _, _]| {
            !((slice_left > 0.0 && left < slice_left + 5.0)
                || (slice_left + slice_width < image_width
                    && right > slice_left + slice_width - 5.0))
        })
        .collect()
}

pub fn filter_tile_detections(
    boxes: &[DetectionBoxTuple],
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    image_width: f64,
    image_height: f64,
) -> Vec<DetectionBoxTuple> {
    boxes
        .iter()
        .copied()
        .filter(|&[left, top, right, bottom, _, _]| {
            !((x != 0.0 && left < x + 5.0)
                || (y != 0.0 && top < y + 5.0)
                || (x + width < image_width && right > x + width - 5.0)
                || (y + height < image_height && bottom > y + height - 5.0))
        })
        .collect()
}

pub fn weak_vertical_effect_crops(
    primary: &[DetectionBoxTuple],
    all: &[DetectionBoxTuple],
    image_width: f64,
    image_height: f64,
) -> Vec<(DetectionBoxTuple, [i32; 4])> {
    let known: Vec<DetectionBoxTuple> = all
        .iter()
        .copied()
        .filter(|b| b[5] != 0.0 && b[4] >= 0.30)
        .collect();
    let mut out = Vec::new();
    for &proposal in primary {
        let [l, t, r, b, s, k] = proposal;
        if !(k == 2.0 && (0.055..0.30).contains(&s) && b - t > (r - l) * 1.5) {
            continue;
        }
        let overlaps_known = known.iter().any(|&[x, y, u, v, _, _]| {
            r.min(u) - l.max(x) > (r - l) * 0.6 && b.min(v) - t.max(y) > (b - t) * 0.6
        });
        if overlaps_known {
            continue;
        }
        let crop = [
            (l.floor() - 4.0).max(0.0) as i32,
            (t.floor() - 4.0).max(0.0) as i32,
            (r.ceil() + 4.0).min(image_width) as i32,
            (b.ceil() + 4.0).min(image_height) as i32,
        ];
        out.push((proposal, crop));
    }
    out
}

pub fn zoom_crop_box(proposal: DetectionBoxTuple, image_width: f64, image_height: f64) -> [f64; 4] {
    let [left, top, right, bottom, _, _] = proposal;
    let width = image_width.min(110.0_f64.max((right - left) * 2.4).ceil());
    let height = image_height.min(110.0_f64.max((bottom - top) * 2.4).ceil());
    let x = 0.0_f64.max((image_width - width).min(((left + right - width) / 2.0).floor()));
    let y = 0.0_f64.max((image_height - height).min(((top + bottom - height) / 2.0).floor()));
    [x, y, width, height]
}

#[derive(Debug, Clone)]
pub struct LayoutBox {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone)]
pub struct BuiltLayoutEntry {
    pub kind_dialogue: bool,
    pub panel: Option<LayoutBox>,
    pub outlined_effect: bool,
    pub corroborated_small: bool,
    pub balloon: Option<LayoutBox>,
    pub source: LayoutBox,
    pub room: LayoutBox,
}

fn rel_box(l: f64, t: f64, r: f64, b: f64, w: f64, h: f64) -> LayoutBox {
    LayoutBox {
        left: l / w,
        top: t / h,
        right: r / w,
        bottom: b / h,
    }
}

pub fn build_layout_entries(
    regions: &[DetectionBoxTuple],
    balloons: &[DetectionBoxTuple],
    rooms: &[[f64; 4]],
    panels: &[Option<[f64; 4]>],
    image_width: f64,
    image_height: f64,
) -> Vec<BuiltLayoutEntry> {
    let area = |b: &DetectionBoxTuple| (b[2] - b[0]) * (b[3] - b[1]);
    let overlap = |a: &DetectionBoxTuple, b: &DetectionBoxTuple| {
        (a[2].min(b[2]) - a[0].max(b[0])).max(0.0) * (a[3].min(b[3]) - a[1].max(b[1])).max(0.0)
    };
    regions
        .iter()
        .enumerate()
        .map(|(index, region)| {
            let balloon = if region[5] == 1.0 {
                let mut best: Option<DetectionBoxTuple> = None;
                for &candidate in balloons {
                    if overlap(region, &candidate) >= 0.85 * area(region)
                        && best.is_none_or(|b| area(&candidate) < area(&b))
                    {
                        best = Some(candidate);
                    }
                }
                best.map(|b| rel_box(b[0], b[1], b[2], b[3], image_width, image_height))
            } else {
                None
            };
            let panel = panels
                .get(index)
                .and_then(|p| *p)
                .map(|p| rel_box(p[0], p[1], p[2], p[3], image_width, image_height));
            let room_coords = rooms[index];
            let corroborated_small = region[5] == 2.0 && region[4] == CORROBORATED_SMALL_SCORE;
            let outlined_effect = corroborated_small || (region[5] == 2.0 && region[4] == 0.30);
            BuiltLayoutEntry {
                kind_dialogue: region[5] == 1.0,
                panel,
                outlined_effect,
                corroborated_small,
                balloon,
                source: rel_box(
                    region[0],
                    region[1],
                    region[2],
                    region[3],
                    image_width,
                    image_height,
                ),
                room: rel_box(
                    room_coords[0],
                    room_coords[1],
                    room_coords[2],
                    room_coords[3],
                    image_width,
                    image_height,
                ),
            }
        })
        .collect()
}
