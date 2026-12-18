//! Cleanup residual review pixel checks.

fn gray(rgba: &[u8], i: usize) -> f64 {
    let p = i * 4;
    (f64::from(rgba[p]) * 2.0 + f64::from(rgba[p + 1]) * 5.0 + f64::from(rgba[p + 2])) / 8.0
}

/// Checks whether enough seeded ink pixels moved significantly toward background after second-pass cleanup.
pub fn residual_improved(before: &[u8], after: &[u8], seeds: &[u8], confirmed: usize) -> bool {
    let Some(byte_len) = seeds.len().checked_mul(4) else {
        return false;
    };
    if before.len() != byte_len || after.len() != byte_len {
        return false;
    }
    let mut changed = 0usize;
    for (i, &seed) in seeds.iter().enumerate() {
        if seed == 0 {
            continue;
        }
        let from = gray(before, i);
        let to = gray(after, i);
        if if from < 152.0 {
            to >= from + 23.0
        } else {
            to <= from - 23.0
        } {
            changed += 1;
        }
    }
    (changed as f64) >= 0.6 * (confirmed as f64)
}

/// Verifies that white-balloon second-pass mask covers enough dark residual evidence.
pub fn white_paper_covered(before: &[u8], raster: &[u8], evidence: &[u8]) -> bool {
    let Some(byte_len) = evidence.len().checked_mul(4) else {
        return false;
    };
    if before.len() != byte_len || raster.len() != byte_len {
        return false;
    }
    let mut dark = 0usize;
    let mut covered = 0usize;
    for (i, &ev) in evidence.iter().enumerate() {
        if ev == 0 || gray(before, i) >= 152.0 {
            continue;
        }
        dark += 1;
        if raster[4 * i + 3] >= 128 {
            covered += 1;
        }
    }
    covered >= 8 && (covered as f64) >= 0.65 * (dark as f64)
}

#[cfg(test)]
mod tests {
    use super::{residual_improved, white_paper_covered};

    #[test]
    fn detects_residual_improvement_above_threshold() {
        let mut before = vec![255u8; 20 * 4];
        let after = before.clone();
        let mut seeds = vec![0u8; 20];
        for i in 0..10 {
            before[i * 4] = 20;
            before[i * 4 + 1] = 20;
            before[i * 4 + 2] = 20;
            seeds[i] = 1;
        }
        assert!(residual_improved(&before, &after, &seeds, 10));
        assert!(!residual_improved(&before, &before, &seeds, 10));
    }

    #[test]
    fn checks_white_paper_coverage_over_dark_evidence() {
        let mut before = vec![255u8; 16 * 4];
        let mut raster = vec![0u8; 16 * 4];
        let mut evidence = vec![0u8; 16];
        for i in 0..10 {
            before[i * 4] = 10;
            before[i * 4 + 1] = 10;
            before[i * 4 + 2] = 10;
            evidence[i] = 1;
            if i < 8 {
                raster[i * 4 + 3] = 255;
            }
        }
        assert!(white_paper_covered(&before, &raster, &evidence));
        raster[3] = 0;
        assert!(!white_paper_covered(&before, &raster, &evidence));
    }
}
