use serde::{Deserialize, Serialize};

const DROP_COST: f64 = 3.0;
const MERGE_PENALTY: f64 = 1.2;

#[derive(Deserialize)]
pub struct Request {
    regions: Vec<Region>,
    rows: Vec<Row>,
    scale: f64,
    typical_ink: f64,
}

#[derive(Deserialize)]
struct Region {
    ink: f64,
    skip: f64,
    clusters: usize,
    footer: bool,
    tiny: bool,
    sfx: bool,
    big: bool,
}

#[derive(Deserialize)]
struct Row {
    chars: usize,
    words: usize,
    plain: bool,
}

#[derive(Serialize)]
pub struct Plan {
    matches: Vec<[usize; 3]>,
    dropped: Vec<(isize, usize)>,
}

fn match_cost(region: &Region, rows: &[Row], scale: f64, typical: f64) -> f64 {
    let chars = rows.iter().map(|row| row.chars).sum::<usize>() as f64;
    let words = rows.iter().map(|row| row.words).max().unwrap_or(0);
    let expected = scale * region.ink;
    let fit = ((chars + 6.0) / (expected + 6.0)).ln().powi(2);
    if region.sfx {
        let short_fit = ((chars + 6.0) / (expected.min(10.0) + 6.0)).ln().powi(2);
        let plain = 1.5 * rows.iter().filter(|row| row.plain).count() as f64;
        if region.big {
            return (short_fit * 4.0).min(fit) + 0.4 + plain;
        }
        let space = match words {
            0 | 1 => 0.0,
            2 => 0.5,
            _ => 1.0,
        };
        let small = if space > 0.0 {
            0.8 * (1.0 - region.ink / typical).max(0.0)
        } else {
            0.0
        };
        return short_fit * 4.0
            + (rows.len() - 1) as f64 * MERGE_PENALTY
            + 0.4
            + space
            + plain
            + small;
    }
    let extra = rows.len().saturating_sub(region.clusters);
    let short = if extra > 0 {
        rows.iter().filter(|row| row.words <= 2).count()
    } else {
        0
    };
    let footer = if region.footer { 0.75 } else { 0.0 };
    let tiny = if region.tiny && words >= 2 { 3.0 } else { 0.0 };
    fit + extra as f64 * MERGE_PENALTY + short as f64 + footer + tiny
}

pub fn solve(input: Request) -> Result<Plan, &'static str> {
    let Request {
        regions,
        rows,
        scale,
        typical_ink,
    } = input;
    let width = rows.len() + 1;
    let size = (regions.len() + 1)
        .checked_mul(width)
        .filter(|&cells| cells <= 16_000_000)
        .ok_or("Bản dịch có quá nhiều câu để ghép.")?;
    let mut steps = vec![-1i8; size];
    let mut previous: Vec<_> = (0..width).map(|j| j as f64 * (DROP_COST + 1e-3)).collect();
    let mut current = vec![0.0; width];
    for (index, region) in regions.iter().enumerate() {
        let capacity = if region.sfx { 1 } else { 3 };
        for j in 0..width {
            let mut best = previous[j] + region.skip;
            let mut step = 0;
            for k in 1..=j.min(capacity) {
                let cost =
                    previous[j - k] + match_cost(region, &rows[j - k..j], scale, typical_ink);
                if cost < best {
                    best = cost;
                    step = k as i8;
                }
            }
            if j > 0 && current[j - 1] + DROP_COST < best {
                best = current[j - 1] + DROP_COST;
                step = -1;
            }
            current[j] = best;
            steps[(index + 1) * width + j] = step;
        }
        std::mem::swap(&mut previous, &mut current);
    }
    let mut plan = Plan {
        matches: Vec::new(),
        dropped: Vec::new(),
    };
    let (mut i, mut j) = (regions.len(), rows.len());
    while i > 0 || j > 0 {
        match steps[i * width + j] {
            -1 => {
                j -= 1;
                plan.dropped.push((i as isize - 1, j));
            }
            0 => i -= 1,
            matched => {
                let start = j - matched as usize;
                plan.matches.push([i - 1, start, j]);
                i -= 1;
                j = start;
            }
        }
    }
    plan.matches.reverse();
    Ok(plan)
}
