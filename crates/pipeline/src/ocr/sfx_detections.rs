pub type DetectionBoxTuple = [f64; 6];

// The Rust layout keeps scores at or above .30. Preserve which proposals
// were corroborated only by the small-text fallback for cleanup verification.
pub const CORROBORATED_SMALL_SCORE: f64 = 0.301;

fn area(b: &DetectionBoxTuple) -> f64 {
    (b[2] - b[0]) * (b[3] - b[1])
}

fn intersect(a: &DetectionBoxTuple, b: &DetectionBoxTuple) -> f64 {
    (a[2].min(b[2]) - a[0].max(b[0])).max(0.0) * (a[3].min(b[3]) - a[1].max(b[1])).max(0.0)
}

// Only filter *supplemental* detections. Never reclassify the detector's own
// dialogue or remove a primary result. Fine rules, borders and specks often
// repeat at exactly the same location in overlapping crops.
fn plausible_effect(box_: &DetectionBoxTuple) -> bool {
    let width = box_[2] - box_[0];
    let height = box_[3] - box_[1];
    let short = width.min(height);
    box_[5] == 2.0
        && box_.iter().all(|v| v.is_finite())
        && (0.0..=1.0).contains(&box_[4])
        && short >= 8.0
        && width.max(height) <= 10.0 * short
        && area(box_) >= 144.0
}

fn collect_speech(boxes: &[DetectionBoxTuple]) -> Vec<DetectionBoxTuple> {
    boxes
        .iter()
        .copied()
        .filter(|b| {
            ((b[5] == 1.0 && b[4] >= 0.20) || (b[5] == 0.0 && b[4] >= 0.55))
                && b[2] > b[0]
                && b[3] > b[1]
        })
        .collect()
}

// Label 0 is a speech balloon, 1 is dialogue. A cropped view may recognize
// speech missed on the full page. Protect text even from a larger overlapping
// effect, but let an effect merely touching a balloon rim through.
fn is_speech_protected(speech: &[DetectionBoxTuple], candidate: &DetectionBoxTuple) -> bool {
    speech.iter().any(|box_| {
        let shared = intersect(candidate, box_);
        if box_[5] == 0.0 {
            shared >= 0.80 * area(candidate)
        } else {
            let overlap = if box_[4] >= 0.30 { 0.30 } else { 0.65 };
            shared >= overlap * area(candidate).min(area(box_))
        }
    })
}

pub fn uncertain_effects(
    views: &[Vec<DetectionBoxTuple>],
    accepted: &[DetectionBoxTuple],
) -> Vec<DetectionBoxTuple> {
    let seen: Vec<DetectionBoxTuple> = accepted
        .iter()
        .copied()
        .filter(|b| b[5] != 0.0 && b[4] >= 0.30)
        .collect();
    let candidates: Vec<DetectionBoxTuple> = views.iter().flat_map(|v| v.iter().copied()).collect();
    let mut all_for_speech = accepted.to_vec();
    all_for_speech.extend_from_slice(&candidates);
    let speech = collect_speech(&all_for_speech);

    let mut proposals: Vec<DetectionBoxTuple> = candidates
        .into_iter()
        .filter(|box_| {
            let width = box_[2] - box_[0];
            let height = box_[3] - box_[1];
            plausible_effect(box_)
                && box_[4] >= 0.13
                && width.min(height) >= 12.0
                && width.max(height) <= 320.0
                && !is_speech_protected(&speech, box_)
        })
        .collect();
    proposals.sort_by(|a, b| b[4].total_cmp(&a[4]));

    let mut ranked = Vec::new();
    for box_ in proposals {
        let overlaps_existing = seen
            .iter()
            .chain(ranked.iter())
            .any(|other| intersect(&box_, other) > 0.50 * area(&box_).min(area(other)));
        if overlaps_existing {
            continue;
        }
        ranked.push(box_);
        if ranked.len() == 4 {
            break;
        }
    }
    ranked
}

pub fn confirmed_zoom_effect(
    proposal: DetectionBoxTuple,
    enlarged: &[DetectionBoxTuple],
) -> Option<DetectionBoxTuple> {
    if !plausible_effect(&proposal) {
        return None;
    }
    let speech = collect_speech(enlarged);
    if is_speech_protected(&speech, &proposal) {
        return None;
    }
    let mut matches: Vec<DetectionBoxTuple> = enlarged
        .iter()
        .copied()
        .filter(|box_| {
            if !plausible_effect(box_) || box_[4] < 0.43 || is_speech_protected(&speech, box_) {
                return false;
            }
            let shared = intersect(box_, &proposal);
            shared >= 0.55 * (area(box_) + area(&proposal) - shared)
        })
        .collect();
    matches.sort_by(|a, b| b[4].total_cmp(&a[4]));
    matches.first().map(|confirmed| {
        [
            confirmed[0],
            confirmed[1],
            confirmed[2],
            confirmed[3],
            0.30,
            2.0,
        ]
    })
}

pub fn supplemental_effects(
    primary: &[DetectionBoxTuple],
    tiles: &[Vec<DetectionBoxTuple>],
    cleanup: bool,
) -> Vec<DetectionBoxTuple> {
    struct Group {
        best: DetectionBoxTuple,
        scans: std::collections::HashSet<usize>,
    }
    let mut groups: Vec<Group> = Vec::new();
    let full_text: Vec<DetectionBoxTuple> = primary
        .iter()
        .copied()
        .filter(|b| b[5] != 0.0 && b[4] >= 0.30)
        .collect();
    let crops: Vec<DetectionBoxTuple> = tiles.iter().flat_map(|v| v.iter().copied()).collect();
    let mut all_for_speech = primary.to_vec();
    all_for_speech.extend_from_slice(&crops);
    let speech = collect_speech(&all_for_speech);

    let mut weak_page_effects: Vec<DetectionBoxTuple> = primary
        .iter()
        .copied()
        .filter(|b| plausible_effect(b) && b[4] >= 0.03 && b[4] < 0.30)
        .collect();
    let crop_effects: Vec<DetectionBoxTuple> = crops
        .iter()
        .copied()
        .filter(|b| plausible_effect(b) && b[4] >= 0.07 && !is_speech_protected(&speech, b))
        .collect();
    if cleanup {
        weak_page_effects.sort_by(|a, b| area(a).total_cmp(&area(b)));
    }

    for (index, candidates) in tiles.iter().enumerate() {
        for &effect in candidates {
            if effect[4] < 0.18
                || !plausible_effect(&effect)
                || is_speech_protected(&speech, &effect)
                || full_text
                    .iter()
                    .any(|box_| intersect(&effect, box_) > 0.70 * area(&effect).min(area(box_)))
            {
                continue;
            }
            if let Some(group) = groups.iter_mut().find(|g| {
                let shared = intersect(&effect, &g.best);
                shared >= 0.65 * (area(&effect) + area(&g.best) - shared)
            }) {
                group.scans.insert(index);
                if effect[4] > group.best[4] {
                    group.best = effect;
                }
            } else {
                let mut scans = std::collections::HashSet::new();
                scans.insert(index);
                groups.push(Group {
                    best: effect,
                    scans,
                });
            }
        }
    }

    let mut accepted: Vec<DetectionBoxTuple> = groups
        .into_iter()
        .filter_map(|g| {
            if g.scans.len() < 2 && g.best[4] < 0.43 {
                return None;
            }
            if g.best[4] >= 0.30 {
                Some(g.best)
            } else {
                let mut confirmed = g.best;
                confirmed[4] = 0.30;
                Some(confirmed)
            }
        })
        .collect();

    for effect in weak_page_effects {
        if is_speech_protected(&speech, &effect)
            || full_text
                .iter()
                .chain(accepted.iter())
                .any(|box_| intersect(&effect, box_) > 0.70 * area(&effect).min(area(box_)))
        {
            continue;
        }
        let threshold = if effect[4] < 0.15 { 0.16 } else { 0.07 };
        let matching: Vec<DetectionBoxTuple> = crop_effects
            .iter()
            .copied()
            .filter(|box_| {
                let shared = intersect(box_, &effect);
                shared >= 0.74 * (area(box_) + area(&effect) - shared)
            })
            .collect();
        if matching.iter().any(|box_| box_[4] >= threshold) {
            accepted.push([effect[0], effect[1], effect[2], effect[3], 0.30, 2.0]);
        } else if cleanup
            && effect[4] >= 0.05
            && let Some(zoomed) = matching
                .iter()
                .find(|box_| box_[4] >= 0.10 && (box_[2] - box_[0]).min(box_[3] - box_[1]) >= 20.0)
        {
            accepted.push([
                zoomed[0],
                zoomed[1],
                zoomed[2],
                zoomed[3],
                CORROBORATED_SMALL_SCORE,
                2.0,
            ]);
        }
    }

    accepted
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_sfx_and_zoom_review_cases() {
        let page = [70.0, 40.0, 101.0, 80.0, 0.057, 2.0];
        let crop = [71.0, 41.0, 100.0, 80.0, 0.109, 2.0];
        assert_eq!(supplemental_effects(&[page], &[vec![crop]], false).len(), 0);
        assert_eq!(supplemental_effects(&[page], &[], true).len(), 0);
        let found = supplemental_effects(&[page], &[vec![crop]], true);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0][4], CORROBORATED_SMALL_SCORE);
        assert_eq!(found[0][0], crop[0]);

        let cue = [40.0, 30.0, 80.0, 86.0, 0.17, 2.0];
        let sharp = [41.0, 29.0, 81.0, 86.0, 0.58, 2.0];
        let other = [115.0, 30.0, 150.0, 84.0, 0.70, 2.0];
        let known = [100.0, 26.0, 159.0, 90.0, 0.80, 1.0];
        assert_eq!(
            uncertain_effects(&[vec![other, cue, cue]], &[known]),
            vec![cue]
        );
        assert!(confirmed_zoom_effect(cue, &[other, [41.0, 29.0, 81.0, 86.0, 0.3, 2.0]]).is_none());
        assert_eq!(
            confirmed_zoom_effect(cue, &[other, sharp]),
            Some([41.0, 29.0, 81.0, 86.0, 0.30, 2.0])
        );

        // From offline_reader.test.cts
        let speech = [10.0, 20.0, 64.0, 90.0, 0.80, 1.0];
        let paint_over = [37.0, 25.0, 95.0, 85.0, 0.72, 2.0];
        let balloon = [120.0, 100.0, 230.0, 215.0, 0.80, 0.0];
        let inside = [140.0, 120.0, 212.0, 205.0, 0.66, 2.0];
        let outside = [225.0, 114.0, 259.0, 175.0, 0.64, 2.0];
        assert_eq!(
            supplemental_effects(
                &[balloon],
                &[vec![paint_over, inside, outside], vec![speech]],
                false
            ),
            vec![outside]
        );
        assert_eq!(
            uncertain_effects(&[vec![paint_over, speech, inside, outside]], &[balloon]),
            vec![outside]
        );
        assert!(confirmed_zoom_effect(paint_over, &[paint_over, speech]).is_none());
        assert_eq!(
            confirmed_zoom_effect(outside, &[balloon, outside]),
            Some([outside[0], outside[1], outside[2], outside[3], 0.30, 2.0])
        );
    }
}
