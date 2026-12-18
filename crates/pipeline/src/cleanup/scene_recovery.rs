//! Scene recovery filtering and mask agreement checks.

use super::scene_regions::{scene_coverage, scene_overlap};

#[derive(Clone, Copy, Debug)]
pub struct ExistingSceneEntry {
    pub index: usize,
    pub source: [f64; 4],
    pub is_free_text: bool,
    pub preserve_caption: bool,
}

pub fn overlaps_existing_text(
    source: [f64; 4],
    existing: &[ExistingSceneEntry],
    rejected: &[usize],
) -> bool {
    existing.iter().any(|region| {
        let covered = scene_coverage(source, region.source);
        let contains_effect =
            region.is_free_text && covered >= 0.23 && scene_coverage(region.source, source) >= 0.67;
        if contains_effect && scene_overlap(region.source, source) < 0.42 {
            return true;
        }
        !rejected.contains(&region.index) && (covered >= 0.88 || contains_effect)
    })
}

pub fn fragment_of_unverified_caption(
    source: [f64; 4],
    sfx: bool,
    existing: &[ExistingSceneEntry],
    rejected: &[usize],
) -> bool {
    existing.iter().any(|region| {
        (!sfx || region.preserve_caption)
            && rejected.contains(&region.index)
            && region.is_free_text
            && scene_coverage(source, region.source) >= 0.95
            && scene_coverage(region.source, source) < 0.60
    })
}

pub fn recovered_entry_index(
    source: [f64; 4],
    nearest: Option<(usize, [f64; 4])>,
) -> Option<usize> {
    let (index, nearest_source) = nearest?;
    (scene_coverage(nearest_source, source) >= 0.95).then_some(index)
}

pub fn masks_agree(first_rgba: &[u8], second_rgba: &[u8]) -> bool {
    if first_rgba.len() != second_rgba.len() || !first_rgba.len().is_multiple_of(4) {
        return false;
    }
    let mut own = 0usize;
    let mut other = 0usize;
    let mut shared = 0usize;
    for (p1, p2) in first_rgba
        .as_chunks::<4>()
        .0
        .iter()
        .zip(second_rgba.as_chunks::<4>().0.iter())
    {
        let a = p1[3] >= 128;
        let b = p2[3] >= 128;
        if a {
            own += 1;
        }
        if b {
            other += 1;
        }
        if a && b {
            shared += 1;
        }
    }
    shared >= 22 && (shared as f64) >= 0.27 * (own.max(other) as f64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_unverified_captions_intact_instead_of_fragmenting() {
        let caption = [10.0, 10.0, 210.0, 150.0];
        let word = [30.0, 40.0, 80.0, 60.0];
        let existing = [ExistingSceneEntry {
            index: 0,
            source: caption,
            is_free_text: true,
            preserve_caption: false,
        }];
        assert!(fragment_of_unverified_caption(word, false, &existing, &[0]));
        assert!(!fragment_of_unverified_caption(word, true, &existing, &[0]));
        assert!(!fragment_of_unverified_caption(
            caption,
            false,
            &existing,
            &[0]
        ));
        assert!(!fragment_of_unverified_caption(word, false, &existing, &[]));

        let preserved = [ExistingSceneEntry {
            index: 0,
            source: caption,
            is_free_text: true,
            preserve_caption: true,
        }];
        assert!(fragment_of_unverified_caption(word, true, &preserved, &[0]));
    }
}
