//! Text regions from the light comic detector: which views of the page it
//! looks at, which small sound effects to trust, and the regions that go on
//! to OCR and lettering.
//!
//! These were in `frontend/translation/comic-layout.ts` and
//! `sfx-detections.ts` and keep their f64 arithmetic.

use crate::cleanup::js_round;
use crate::evidence::{js_max, js_min};
use std::cmp::Ordering;

/// Label of a speech balloon.
pub const BALLOON: f64 = 0.0;
/// Label of dialogue.
pub const DIALOGUE: f64 = 1.0;
/// Label of text outside balloons, mostly sound effects.
pub const EFFECT: f64 = 2.0;

/// Detections at or above this score are kept.
const ACCEPTED: f64 = 0.30;

/// Score given to effects that only the small-text fallback corroborated, so
/// that cleanup can verify them. It must be at or above [`ACCEPTED`].
pub const CORROBORATED_SMALL_SCORE: f64 = 0.301;

/// Detections closer than this to the edge of a partial view are cut off.
const EDGE: f64 = 5.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Detection {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub score: f64,
    pub label: f64,
}

impl Detection {
    fn width(&self) -> f64 {
        self.right - self.left
    }

    fn height(&self) -> f64 {
        self.bottom - self.top
    }

    fn area(&self) -> f64 {
        self.width() * self.height()
    }

    fn shared(&self, other: &Self) -> f64 {
        js_max(
            0.0,
            js_min(self.right, other.right) - js_max(self.left, other.left),
        ) * js_max(
            0.0,
            js_min(self.bottom, other.bottom) - js_max(self.top, other.top),
        )
    }

    /// Whether the two share more than `part` of the smaller one.
    fn covers(&self, other: &Self, part: f64) -> bool {
        self.shared(other) > part * js_min(self.area(), other.area())
    }

    /// Whether intersection over union is at least `iou`.
    fn matches(&self, other: &Self, iou: f64) -> bool {
        let shared = self.shared(other);
        shared >= iou * (self.area() + other.area() - shared)
    }

    /// Text the page keeps, of either kind.
    fn accepted_text(&self) -> bool {
        self.label != BALLOON && self.score >= ACCEPTED
    }

    /// The same box as an effect with the lowest accepted score.
    fn as_effect(&self) -> Self {
        Self {
            score: ACCEPTED,
            label: EFFECT,
            ..*self
        }
    }

    /// Only filters supplemental detections. Never reclassifies the detector's
    /// own dialogue or removes a primary result. Fine rules, borders and specks
    /// often repeat at exactly the same location in overlapping crops.
    fn plausible_effect(&self) -> bool {
        let (width, height) = (self.width(), self.height());
        let short = width.min(height);
        self.label == EFFECT
            && [self.left, self.top, self.right, self.bottom]
                .iter()
                .all(|v| v.is_finite())
            && (0.0..=1.0).contains(&self.score)
            && short >= 8.0
            && width.max(height) <= 10.0 * short
            && self.area() >= 144.0
    }
}

fn by_score(a: &Detection, b: &Detection) -> Ordering {
    b.score.partial_cmp(&a.score).unwrap_or(Ordering::Equal)
}

/// Dialogue and balloons that effects must not paint over. A cropped view may
/// recognize speech missed on the full page. Protects text even from a larger
/// overlapping effect, but lets an effect merely touching a balloon rim
/// through.
struct Speech(Vec<Detection>);

impl Speech {
    fn new<'a>(boxes: impl Iterator<Item = &'a Detection>) -> Self {
        Self(
            boxes
                .filter(|b| {
                    ((b.label == DIALOGUE && b.score >= 0.20)
                        || (b.label == BALLOON && b.score >= 0.55))
                        && b.right > b.left
                        && b.bottom > b.top
                })
                .copied()
                .collect(),
        )
    }

    fn protects(&self, candidate: &Detection) -> bool {
        self.0.iter().any(|speech| {
            let shared = candidate.shared(speech);
            if speech.label == BALLOON {
                return shared >= 0.80 * candidate.area();
            }
            let overlap = if speech.score >= ACCEPTED { 0.30 } else { 0.65 };
            shared >= overlap * js_min(candidate.area(), speech.area())
        })
    }
}

/// Part of the page given to the detector.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct View {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

/// Overlapping crops that find small effects the whole page misses, row by
/// row. None for pages under 320 px.
pub fn effect_views(width: f64, height: f64) -> Vec<View> {
    if width.min(height) < 320.0 {
        return Vec::new();
    }
    let offsets = |length: f64, size: f64| {
        let last = length - size;
        let step = (size * 0.7).floor();
        let mut offsets = Vec::new();
        let mut at = 0.0;
        while at < last {
            offsets.push(at);
            at += step;
        }
        offsets.push(last);
        offsets
    };
    let view_width = js_round(width * 0.60);
    let view_height = js_round(height * 0.51);
    let columns = offsets(width, view_width);
    offsets(height, view_height)
        .into_iter()
        .flat_map(|top| {
            columns.iter().map(move |&left| View {
                left,
                top,
                width: view_width,
                height: view_height,
            })
        })
        .collect()
}

/// Whether a detection is whole in its view of a `width` × `height` page: not
/// against an edge that cuts through the page.
pub fn whole(detection: &Detection, view: &View, width: f64, height: f64) -> bool {
    let (right, bottom) = (view.left + view.width, view.top + view.height);
    !((view.left > 0.0 && detection.left < view.left + EDGE)
        || (view.top > 0.0 && detection.top < view.top + EDGE)
        || (right < width && detection.right > right - EDGE)
        || (bottom < height && detection.bottom > bottom - EDGE))
}

/// Small effects that two views agree on. `primary` is the detector's result
/// for the page (and the halves of a spread), `views` for its crops. `cleanup`
/// also accepts the faintest ones, for cleanup to verify.
pub fn supplemental_effects(
    primary: &[Detection],
    views: &[&[Detection]],
    cleanup: bool,
) -> Vec<Detection> {
    struct Group {
        best: Detection,
        views: Vec<usize>,
    }
    let crops = || views.iter().copied().flatten();
    let speech = Speech::new(primary.iter().chain(crops()));
    let page_text: Vec<Detection> = primary
        .iter()
        .filter(|b| b.accepted_text())
        .copied()
        .collect();
    let mut groups: Vec<Group> = Vec::new();
    for (view, boxes) in views.iter().enumerate() {
        for effect in *boxes {
            if effect.score < 0.18
                || !effect.plausible_effect()
                || speech.protects(effect)
                || page_text.iter().any(|b| effect.covers(b, 0.70))
            {
                continue;
            }
            match groups.iter_mut().find(|g| effect.matches(&g.best, 0.65)) {
                Some(group) => {
                    if group.views.last() != Some(&view) {
                        group.views.push(view);
                    }
                    if effect.score > group.best.score {
                        group.best = *effect;
                    }
                }
                None => groups.push(Group {
                    best: *effect,
                    views: vec![view],
                }),
            }
        }
    }
    // A weak effect needs matching boxes from two different views of the page.
    // A lone crop just above the normal page cutoff is often a texture, so it
    // has to pass the zoom cutoff unless another view corroborates it.
    let mut accepted: Vec<Detection> = groups
        .into_iter()
        .filter(|group| group.views.len() >= 2 || group.best.score >= 0.43)
        .map(|Group { best, .. }| Detection {
            score: best.score.max(ACCEPTED),
            ..best
        })
        .collect();

    let mut faint: Vec<&Detection> = primary
        .iter()
        .filter(|b| b.plausible_effect() && b.score >= 0.03 && b.score < ACCEPTED)
        .collect();
    if cleanup {
        faint.sort_by(|a, b| a.area().partial_cmp(&b.area()).unwrap_or(Ordering::Equal));
    }
    let crop_effects: Vec<&Detection> = crops()
        .filter(|b| b.plausible_effect() && b.score >= 0.07 && !speech.protects(b))
        .collect();
    for effect in faint {
        if speech.protects(effect)
            || page_text
                .iter()
                .chain(&accepted)
                .any(|b| effect.covers(b, 0.70))
        {
            continue;
        }
        // The page and a zoomed view can both see a faint effect without either
        // scoring it like dialogue. Require close agreement between those views.
        let threshold = if effect.score < 0.15 { 0.16 } else { 0.07 };
        let matching = || crop_effects.iter().filter(|b| b.matches(effect, 0.74));
        if matching().any(|b| b.score >= threshold) {
            accepted.push(effect.as_effect());
        } else if cleanup && effect.score >= 0.05 {
            let zoomed = matching().find(|b| b.score >= 0.10 && b.width().min(b.height()) >= 20.0);
            if let Some(zoomed) = zoomed {
                accepted.push(Detection {
                    score: CORROBORATED_SMALL_SCORE,
                    ..**zoomed
                });
            }
        }
    }
    accepted
}

/// The next tall, faint effect on the page, from `primary[start]`, that no
/// accepted text covers yet. It is accepted if its ink looks like lettering;
/// look for the one after it only once that is known.
pub fn next_faint_effect(
    primary: &[Detection],
    accepted: &[Detection],
    start: usize,
) -> Option<usize> {
    (start..primary.len()).find(|&index| {
        let b = &primary[index];
        b.label == EFFECT
            && b.score >= 0.055
            && b.score < ACCEPTED
            && b.height() > b.width() * 1.5
            && !accepted.iter().any(|other| {
                other.accepted_text()
                    && js_min(b.right, other.right) - js_max(b.left, other.left) > b.width() * 0.6
                    && js_min(b.bottom, other.bottom) - js_max(b.top, other.top) > b.height() * 0.6
            })
    })
}

/// Page pixels around a faint effect, for checking its ink.
pub fn faint_effect_crop(b: &Detection, width: f64, height: f64) -> [f64; 4] {
    [
        js_max(0.0, b.left.floor() - 4.0),
        js_max(0.0, b.top.floor() - 4.0),
        js_min(width, b.right.ceil() + 4.0),
        js_min(height, b.bottom.ceil() + 4.0),
    ]
}

/// Up to four likely effects to look at again, enlarged. `candidates` are all
/// views' detections and `accepted` what the page already has.
pub fn uncertain_effects(candidates: &[Detection], accepted: &[Detection]) -> Vec<Detection> {
    let speech = Speech::new(accepted.iter().chain(candidates));
    let mut proposals: Vec<&Detection> = candidates
        .iter()
        .filter(|b| {
            b.plausible_effect()
                && b.score >= 0.13
                && b.width().min(b.height()) >= 12.0
                && b.width().max(b.height()) <= 320.0
                && !speech.protects(b)
        })
        .collect();
    proposals.sort_by(|a, b| by_score(a, b));
    let mut ranked: Vec<Detection> = Vec::new();
    for proposal in proposals {
        let taken = accepted
            .iter()
            .filter(|b| b.accepted_text())
            .chain(&ranked)
            .any(|b| proposal.covers(b, 0.50));
        if !taken {
            ranked.push(*proposal);
            if ranked.len() == 4 {
                break;
            }
        }
    }
    ranked
}

/// The enlarged view of an uncertain effect.
pub fn zoom_view(b: &Detection, width: f64, height: f64) -> View {
    let view_width = width.min((b.width() * 2.4).max(110.0).ceil());
    let view_height = height.min((b.height() * 2.4).max(110.0).ceil());
    let left = ((b.left + b.right - view_width) / 2.0).floor();
    let top = ((b.top + b.bottom - view_height) / 2.0).floor();
    View {
        left: left.min(width - view_width).max(0.0),
        top: top.min(height - view_height).max(0.0),
        width: view_width,
        height: view_height,
    }
}

/// The effect to accept when the enlarged view confirms `proposal`.
pub fn confirmed_zoom_effect(proposal: &Detection, enlarged: &[Detection]) -> Option<Detection> {
    let speech = Speech::new(enlarged.iter());
    if !proposal.plausible_effect() || speech.protects(proposal) {
        return None;
    }
    let mut confirmed: Vec<&Detection> = enlarged
        .iter()
        .filter(|b| {
            b.plausible_effect()
                && b.score >= 0.43
                && !speech.protects(b)
                && b.matches(proposal, 0.55)
        })
        .collect();
    confirmed.sort_by(|a, b| by_score(a, b));
    confirmed.first().map(|b| b.as_effect())
}

/// How cleanup should treat a region.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Support {
    /// The detector found it.
    Detected,
    /// Accepted because views agree or its strokes look like lettering.
    Corroborated,
    /// Accepted by the small-text fallback only.
    CorroboratedSmall,
}

pub fn support(region: &Detection) -> Support {
    if region.label != EFFECT {
        Support::Detected
    } else if region.score == CORROBORATED_SMALL_SCORE {
        Support::CorroboratedSmall
    } else if region.score == ACCEPTED {
        Support::Corroborated
    } else {
        Support::Detected
    }
}

/// The smallest balloon holding at least 85% of a line of dialogue.
pub fn balloon_of(region: &Detection, balloons: &[Detection]) -> Option<usize> {
    if region.label != DIALOGUE {
        return None;
    }
    let mut best: Option<usize> = None;
    for (index, balloon) in balloons.iter().enumerate() {
        if region.shared(balloon) >= 0.85 * region.area()
            && best.is_none_or(|best| balloon.area() < balloons[best].area())
        {
            best = Some(index);
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn found(
        left: f64,
        top: f64,
        right: f64,
        bottom: f64,
        score: f64,
        label: f64,
    ) -> Detection {
        Detection {
            left,
            top,
            right,
            bottom,
            score,
            label,
        }
    }

    #[test]
    fn small_effects_need_agreement_on_location() {
        let page = [found(70.0, 40.0, 101.0, 80.0, 0.057, EFFECT)];
        let crop = [found(71.0, 41.0, 100.0, 80.0, 0.109, EFFECT)];
        assert!(supplemental_effects(&page, &[&crop], false).is_empty());
        assert!(supplemental_effects(&page, &[], true).is_empty());
        let small = Detection {
            score: CORROBORATED_SMALL_SCORE,
            ..crop[0]
        };
        assert_eq!(supplemental_effects(&page, &[&crop], true), [small]);
        assert_eq!(support(&small), Support::CorroboratedSmall);
    }

    #[test]
    fn zooming_accepts_an_effect_with_a_matching_box() {
        let cue = found(40.0, 30.0, 80.0, 86.0, 0.17, EFFECT);
        let sharp = found(41.0, 29.0, 81.0, 86.0, 0.58, EFFECT);
        let other = found(115.0, 30.0, 150.0, 84.0, 0.70, EFFECT);
        let known = found(100.0, 26.0, 159.0, 90.0, 0.80, DIALOGUE);
        assert_eq!(uncertain_effects(&[other, cue, cue], &[known]), [cue]);
        let weak = Detection {
            score: 0.3,
            ..sharp
        };
        assert_eq!(confirmed_zoom_effect(&cue, &[other, weak]), None);
        assert_eq!(
            confirmed_zoom_effect(&cue, &[other, sharp]),
            Some(sharp.as_effect())
        );
        assert_eq!(support(&sharp.as_effect()), Support::Corroborated);
    }

    #[test]
    fn dialogue_and_duplicates_are_excluded() {
        let dialogue = [found(100.0, 100.0, 160.0, 195.0, 0.90, DIALOGUE)];
        let effect = found(175.0, 115.0, 210.0, 182.0, 0.21, EFFECT);
        let duplicate = found(176.0, 114.0, 210.0, 180.0, 0.20, EFFECT);
        let inside = found(110.0, 110.0, 150.0, 160.0, 0.85, EFFECT);
        assert!(supplemental_effects(&dialogue, &[&[effect, duplicate, inside]], false).is_empty());
        assert_eq!(
            supplemental_effects(&dialogue, &[&[effect, inside], &[duplicate, inside]], false),
            [effect.as_effect()]
        );
        let on_page = found(175.0, 110.0, 212.0, 182.0, 0.16, EFFECT);
        let in_crop = found(176.0, 112.0, 210.0, 180.0, 0.08, EFFECT);
        assert!(supplemental_effects(&[on_page], &[], false).is_empty());
        assert!(supplemental_effects(&[], &[&[in_crop]], false).is_empty());
        assert_eq!(
            supplemental_effects(&[on_page], &[&[in_crop]], false),
            [on_page.as_effect()]
        );
    }

    #[test]
    fn speech_seen_only_in_a_crop_is_protected() {
        let speech = found(10.0, 20.0, 64.0, 90.0, 0.80, DIALOGUE);
        // Covers only about 43% of the smaller box.
        let over = found(37.0, 25.0, 95.0, 85.0, 0.72, EFFECT);
        let balloon = found(120.0, 100.0, 230.0, 215.0, 0.80, BALLOON);
        let inside = found(140.0, 120.0, 212.0, 205.0, 0.66, EFFECT);
        let outside = found(225.0, 114.0, 259.0, 175.0, 0.64, EFFECT);
        assert_eq!(
            supplemental_effects(&[balloon], &[&[over, inside, outside], &[speech]], false),
            [outside]
        );
        assert_eq!(
            uncertain_effects(&[over, speech, inside, outside], &[balloon]),
            [outside]
        );
        assert_eq!(confirmed_zoom_effect(&over, &[over, speech]), None);
        assert_eq!(
            confirmed_zoom_effect(&outside, &[balloon, outside]),
            Some(outside.as_effect())
        );
    }

    #[test]
    fn thin_noise_and_lone_marginal_detections_are_rejected() {
        let rule = found(0.0, 0.0, 5.0, 110.0, 0.90, EFFECT);
        let speck = found(5.0, 5.0, 14.0, 14.0, 0.60, EFFECT);
        let reversed = found(36.0, 33.0, 15.0, 15.0, 0.91, EFFECT);
        let uncertain = found(70.0, 40.0, 101.0, 80.0, 0.35, EFFECT);
        let agree = found(71.0, 41.0, 100.0, 80.0, 0.22, EFFECT);
        let noise = [rule, speck, reversed];
        assert!(
            supplemental_effects(&[], &[&[rule, speck, reversed, uncertain], &noise], false)
                .is_empty()
        );
        assert_eq!(
            supplemental_effects(&[], &[&[uncertain], &[agree]], false),
            [uncertain]
        );
    }

    #[test]
    fn a_faint_effect_is_skipped_once_a_neighbour_is_accepted() {
        let first = found(10.0, 10.0, 40.0, 100.0, 0.10, EFFECT);
        let second = found(12.0, 12.0, 42.0, 102.0, 0.09, EFFECT);
        let wide = found(200.0, 10.0, 290.0, 60.0, 0.20, EFFECT);
        let primary = [wide, first, second];
        assert_eq!(next_faint_effect(&primary, &primary, 0), Some(1));
        assert_eq!(next_faint_effect(&primary, &primary, 2), Some(2));
        let accepted = [wide, first, second, first.as_effect()];
        assert_eq!(next_faint_effect(&primary, &accepted, 2), None);
        assert_eq!(
            faint_effect_crop(&found(2.5, 9.0, 40.1, 98.0, 0.1, EFFECT), 60.0, 100.0),
            [0.0, 5.0, 45.0, 100.0]
        );
    }

    #[test]
    fn crops_cover_the_page_and_drop_what_they_cut() {
        assert!(effect_views(319.0, 2000.0).is_empty());
        let views = effect_views(1000.0, 1500.0);
        // 600 × 765 px at 0 and 400 across, 0, 535 and 735 down.
        assert_eq!(views.len(), 6);
        assert_eq!(views[0].left + views[0].width, 600.0);
        assert_eq!(views[5].left + views[5].width, 1000.0);
        assert_eq!(views[5].top + views[5].height, 1500.0);
        let at = |left: f64, right: f64| found(left, 100.0, right, 200.0, 0.5, EFFECT);
        assert!(whole(&at(0.0, 595.0), &views[0], 1000.0, 1500.0));
        assert!(!whole(&at(0.0, 595.5), &views[0], 1000.0, 1500.0));
        assert!(whole(&at(405.0, 1000.0), &views[1], 1000.0, 1500.0));
        assert!(!whole(&at(404.5, 1000.0), &views[1], 1000.0, 1500.0));
    }

    #[test]
    fn zoom_views_stay_on_the_page() {
        let view = zoom_view(&found(0.0, 0.0, 20.0, 100.0, 0.2, EFFECT), 600.0, 900.0);
        assert_eq!(
            (view.left, view.top, view.width, view.height),
            (0.0, 0.0, 110.0, 240.0)
        );
        let view = zoom_view(
            &found(560.0, 800.0, 600.0, 900.0, 0.2, EFFECT),
            600.0,
            900.0,
        );
        assert_eq!((view.left, view.top), (490.0, 660.0));
    }

    #[test]
    fn dialogue_belongs_to_the_smallest_balloon_around_it() {
        let balloons = [
            found(0.0, 0.0, 200.0, 200.0, 0.9, BALLOON),
            found(10.0, 10.0, 100.0, 100.0, 0.9, BALLOON),
            found(30.0, 30.0, 60.0, 60.0, 0.9, BALLOON),
        ];
        let line = found(20.0, 20.0, 80.0, 80.0, 0.8, DIALOGUE);
        assert_eq!(balloon_of(&line, &balloons), Some(1));
        let effect = Detection {
            label: EFFECT,
            ..line
        };
        assert_eq!(balloon_of(&effect, &balloons), None);
    }
}
