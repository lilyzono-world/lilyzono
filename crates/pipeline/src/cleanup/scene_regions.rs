//! Pure scene-region proposal decoding, multi-view NMS merging, directional
//! mask bounds, and prototype projection helpers.

use super::js_round;

fn box_area(b: [f64; 4]) -> f64 {
    (b[2] - b[0]) * (b[3] - b[1])
}

fn shared_area(a: [f64; 4], b: [f64; 4]) -> f64 {
    (a[2].min(b[2]) - a[0].max(b[0])).max(0.0) * (a[3].min(b[3]) - a[1].max(b[1])).max(0.0)
}

pub fn scene_coverage(source: [f64; 4], other: [f64; 4]) -> f64 {
    shared_area(source, other) / box_area(source)
}

pub fn scene_overlap(a: [f64; 4], b: [f64; 4]) -> f64 {
    let intersection = shared_area(a, b);
    intersection / (box_area(a) + box_area(b) - intersection)
}

pub fn directional_mask_bounds(
    source: [i32; 4],
    image_width: i32,
    image_height: i32,
    grow: i32,
) -> ([i32; 4], [i32; 4]) {
    let [left, top, right, bottom] = source;
    let sw = right - left;
    let sh = bottom - top;
    let seed_bounds = if f64::from(sh) > f64::from(sw) * 1.25 {
        let end_reach = 8.min(js_round(f64::from(sw) * 0.25) as i32);
        [
            0.max(left),
            0.max(top - end_reach),
            image_width.min(right),
            image_height.min(bottom + end_reach),
        ]
    } else if f64::from(sw) > f64::from(sh) * 1.25 {
        let end_reach = 8.min(js_round(f64::from(sh) * 0.25) as i32);
        [
            0.max(left - end_reach),
            0.max(top),
            image_width.min(right + end_reach),
            image_height.min(bottom),
        ]
    } else {
        [
            0.max(left - 2),
            0.max(top - 2),
            image_width.min(right + 2),
            image_height.min(bottom + 2),
        ]
    };
    let final_bounds = [
        0.max(seed_bounds[0] - grow),
        0.max(seed_bounds[1] - grow),
        image_width.min(seed_bounds[2] + grow),
        image_height.min(seed_bounds[3] + grow),
    ];
    (seed_bounds, final_bounds)
}

#[derive(Clone, Debug, PartialEq)]
pub struct SceneProposal {
    pub source: [i32; 4],
    pub score: f64,
    pub sfx: bool,
    pub weights: [f32; 32],
}

pub struct SceneViewParams {
    pub view_x: f64,
    pub view_y: f64,
    pub view_left: f64,
    pub view_top: f64,
    pub sx: f64,
    pub sy: f64,
    pub width: i32,
    pub height: i32,
}

pub fn decode_scene_proposals(
    data: &[f32],
    anchors: usize,
    view: &SceneViewParams,
) -> Option<Vec<SceneProposal>> {
    if anchors == 0 || data.len() != anchors.checked_mul(40)? {
        return None;
    }
    struct Raw {
        source: [i32; 4],
        score: f64,
        sfx: bool,
        anchor: usize,
    }
    let mut candidates: Vec<Raw> = Vec::new();
    for i in 0..anchors {
        let text = f64::from(data[4 * anchors + i]);
        let sound = f64::from(data[5 * anchors + i]);
        let score = text.max(sound);
        if score < 0.23
            || score < f64::from(data[6 * anchors + i])
            || score < f64::from(data[7 * anchors + i])
        {
            continue;
        }
        let w = f64::from(data[2 * anchors + i]);
        let h = f64::from(data[3 * anchors + i]);
        if w <= 3.0 || h <= 3.0 {
            continue;
        }
        let x = f64::from(data[i]) - view.view_x;
        let y = f64::from(data[anchors + i]) - view.view_y;
        let left = 0.max((view.view_left + (x - w / 2.0) / view.sx).floor() as i32);
        let top = 0.max((view.view_top + (y - h / 2.0) / view.sy).floor() as i32);
        let right = view
            .width
            .min((view.view_left + (x + w / 2.0) / view.sx).ceil() as i32);
        let bottom = view
            .height
            .min((view.view_top + (y + h / 2.0) / view.sy).ceil() as i32);
        if right - left < 6 || bottom - top < 6 {
            continue;
        }
        candidates.push(Raw {
            source: [left, top, right, bottom],
            score,
            sfx: sound > text,
            anchor: i,
        });
    }
    candidates.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut kept: Vec<SceneProposal> = Vec::new();
    for candidate in candidates {
        let cand_f = candidate.source.map(f64::from);
        if kept
            .iter()
            .any(|other| scene_overlap(other.source.map(f64::from), cand_f) >= 0.52)
        {
            continue;
        }
        let mut weights = [0.0_f32; 32];
        for (k, w) in weights.iter_mut().enumerate() {
            *w = data[(k + 8) * anchors + candidate.anchor];
        }
        kept.push(SceneProposal {
            source: candidate.source,
            score: candidate.score,
            sfx: candidate.sfx,
            weights,
        });
    }
    Some(kept)
}

#[derive(Clone, Debug)]
pub struct CandidateMeta {
    pub source: [f64; 4],
    pub score: f64,
    pub cell_span: f64,
    pub stretch: bool,
    pub proto_id: usize,
    pub inverse: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct MergedCandidate {
    pub weight_index: usize,
    pub score: f64,
    pub corroborated: bool,
    pub inverse: bool,
}

pub fn merge_detected_scene_candidates(candidates: &[CandidateMeta]) -> Vec<MergedCandidate> {
    let mut order: Vec<usize> = (0..candidates.len()).collect();
    order.sort_by(|&a, &b| candidates[b].score.total_cmp(&candidates[a].score));

    struct Kept {
        source: [f64; 4],
        weight_index: usize,
        score: f64,
        cell_span: f64,
        stretch: bool,
        proto_id: usize,
        inverse: bool,
        corroborated: bool,
    }
    let mut kept: Vec<Kept> = Vec::new();
    for idx in order {
        let cand = &candidates[idx];
        if let Some(prev) = kept
            .iter_mut()
            .find(|other| scene_overlap(other.source, cand.source) >= 0.54)
        {
            if !prev.inverse && !cand.inverse {
                let finer = cand.cell_span < prev.cell_span;
                let corroborated = prev.stretch != cand.stretch || prev.proto_id != cand.proto_id;
                if finer {
                    prev.source = cand.source;
                    prev.weight_index = idx;
                    prev.cell_span = cand.cell_span;
                    prev.stretch = cand.stretch;
                    prev.proto_id = cand.proto_id;
                }
                prev.score = prev.score.max(cand.score);
                if corroborated {
                    prev.corroborated = true;
                }
            } else if prev.inverse && !cand.inverse {
                prev.source = cand.source;
                prev.weight_index = idx;
                prev.score = prev.score.max(cand.score);
                prev.cell_span = cand.cell_span;
                prev.stretch = cand.stretch;
                prev.proto_id = cand.proto_id;
                prev.inverse = false;
                prev.corroborated = false;
            }
        } else {
            kept.push(Kept {
                source: cand.source,
                weight_index: idx,
                score: cand.score,
                cell_span: cand.cell_span,
                stretch: cand.stretch,
                proto_id: cand.proto_id,
                inverse: cand.inverse,
                corroborated: false,
            });
        }
    }
    kept.into_iter()
        .map(|k| MergedCandidate {
            weight_index: k.weight_index,
            score: k.score,
            corroborated: k.corroborated,
            inverse: k.inverse,
        })
        .collect()
}

pub fn project_prototype_samples(
    data: &[f32],
    width: usize,
    height: usize,
    weights: &[f32],
    bounds: [usize; 4],
) -> Option<Vec<f32>> {
    let [x0, y0, x1, y1] = bounds;
    if x1 < x0 || y1 < y0 || x1 > width || y1 > height || weights.is_empty() {
        return None;
    }
    let plane = width.checked_mul(height)?;
    if data.len() < plane.checked_mul(weights.len())? {
        return None;
    }
    let w = x1 - x0;
    let h = y1 - y0;
    let mut samples = vec![0.0_f32; w * h];
    for r in 0..h {
        for c in 0..w {
            let index = (y0 + r) * width + x0 + c;
            let mut total = 0.0_f64;
            for (k, &weight) in weights.iter().enumerate() {
                total += f64::from(data[plane * k + index]) * f64::from(weight);
            }
            samples[r * w + c] = total as f32;
        }
    }
    Some(samples)
}

pub fn build_scene_seed(
    seed_rgba: &mut [u8],
    bw: usize,
    bh: usize,
    box_left: i32,
    box_top: i32,
    seed_bounds: [i32; 4],
) -> Option<Vec<u8>> {
    let area = bw.checked_mul(bh)?;
    if area == 0 || seed_rgba.len() != area.checked_mul(4)? {
        return None;
    }
    let mut seed = vec![0u8; area];
    let mut seed_count = 0usize;
    for row in 0..bh {
        let py = box_top + row as i32;
        let in_y = py >= seed_bounds[1] && py < seed_bounds[3];
        for col in 0..bw {
            let px = box_left + col as i32;
            let i = row * bw + col;
            let active =
                in_y && px >= seed_bounds[0] && px < seed_bounds[2] && seed_rgba[i * 4 + 3] >= 128;
            if active {
                seed[i] = 1;
                seed_count += 1;
                seed_rgba[i * 4 + 3] = 255;
            } else {
                seed_rgba[i * 4 + 3] = 0;
            }
        }
    }
    if seed_count < 4 {
        return None;
    }
    Some(seed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directional_bounds_prevent_lateral_spill() {
        let (v_seed, v_final) = directional_mask_bounds([100, 200, 140, 400], 800, 900, 3);
        assert_eq!(v_seed[0], 100);
        assert_eq!(v_seed[2], 140);
        assert!(v_seed[1] < 200);
        assert!(v_seed[3] > 400);
        assert_eq!(v_final[0], 97);
        assert_eq!(v_final[2], 143);

        let (h_seed, h_final) = directional_mask_bounds([100, 200, 320, 240], 800, 900, 3);
        assert_eq!(h_seed[1], 200);
        assert_eq!(h_seed[3], 240);
        assert!(h_seed[0] < 100);
        assert!(h_seed[2] > 320);
        assert_eq!(h_final[1], 197);
        assert_eq!(h_final[3], 243);
    }

    #[test]
    fn decodes_and_merges_scene_proposals() {
        let anchors = 2usize;
        let mut data = vec![0.0_f32; 40 * anchors];
        // Anchor 0: sound = 0.8 at (100, 100, 40, 60)
        data[0] = 100.0;
        data[anchors] = 100.0;
        data[2 * anchors] = 40.0;
        data[3 * anchors] = 60.0;
        data[5 * anchors] = 0.8;
        data[8 * anchors] = 1.5;
        // Anchor 1: duplicate lower score
        data[1] = 102.0;
        data[anchors + 1] = 101.0;
        data[2 * anchors + 1] = 40.0;
        data[3 * anchors + 1] = 60.0;
        data[5 * anchors + 1] = 0.6;
        let view = SceneViewParams {
            view_x: 0.0,
            view_y: 0.0,
            view_left: 0.0,
            view_top: 0.0,
            sx: 1.0,
            sy: 1.0,
            width: 500,
            height: 500,
        };
        let props = decode_scene_proposals(&data, anchors, &view).unwrap();
        assert_eq!(props.len(), 1);
        assert!(props[0].sfx);
        assert_eq!(props[0].source, [80, 70, 120, 130]);
        assert_eq!(props[0].weights[0], 1.5);
    }
}
