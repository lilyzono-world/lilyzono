//! Fills the strokes, and tells how certain every pixel is.

use super::geometry::{Point, along, length, sub};
use super::page::Area;

/// How far a pixel lies from the strokes that are certain, compared with the ways that an edge
/// nobody could follow may have taken. 1 where the drawing is certain, 0 where it is a guess.
pub(super) struct Trust {
    pub(super) left: usize,
    pub(super) top: usize,
    pub(super) w: usize,
    pub(super) h: usize,
    pub(super) sure: Vec<f32>,
    pub(super) guess: Vec<f32>,
}

impl Trust {
    pub(super) fn new(area: &Area) -> Self {
        let (w, h) = (area.right - area.left, area.bottom - area.top);
        let far = vec![f32::INFINITY; w * h];
        Self {
            left: area.left,
            top: area.top,
            w,
            h,
            sure: far.clone(),
            guess: far,
        }
    }

    pub(super) fn mark(&mut self, a: Point, b: Point, sure: bool) {
        let v = sub(b, a);
        let steps = (length(v) * 1.5).ceil().max(1.0);
        let field = if sure {
            &mut self.sure
        } else {
            &mut self.guess
        };
        let mut i = 0.0;
        while i <= steps {
            let q = along(a, v, i / steps);
            let (x, y) = (
                q.0.round() - self.left as f64,
                q.1.round() - self.top as f64,
            );
            if x >= 0.0 && y >= 0.0 && x < self.w as f64 && y < self.h as f64 {
                field[y as usize * self.w + x as usize] = 0.0;
            }
            i += 1.0;
        }
    }

    /// Distances by two sweeps with steps to the eight neighbours.
    pub(super) fn measure(field: &mut [f32], w: usize, h: usize) {
        const SIDE: f32 = 1.0;
        const SLANT: f32 = std::f32::consts::SQRT_2;
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                let mut d = field[i];
                if x > 0 {
                    d = d.min(field[i - 1] + SIDE);
                }
                if y > 0 {
                    d = d.min(field[i - w] + SIDE);
                    if x > 0 {
                        d = d.min(field[i - w - 1] + SLANT);
                    }
                    if x + 1 < w {
                        d = d.min(field[i - w + 1] + SLANT);
                    }
                }
                field[i] = d;
            }
        }
        for y in (0..h).rev() {
            for x in (0..w).rev() {
                let i = y * w + x;
                let mut d = field[i];
                if x + 1 < w {
                    d = d.min(field[i + 1] + SIDE);
                }
                if y + 1 < h {
                    d = d.min(field[i + w] + SIDE);
                    if x + 1 < w {
                        d = d.min(field[i + w + 1] + SLANT);
                    }
                    if x > 0 {
                        d = d.min(field[i + w - 1] + SLANT);
                    }
                }
                field[i] = d;
            }
        }
    }

    pub(super) fn weights(mut self) -> Vec<f32> {
        if self.guess.iter().all(|d| d.is_infinite()) {
            return vec![1.0; self.w * self.h];
        }
        Self::measure(&mut self.sure, self.w, self.h);
        Self::measure(&mut self.guess, self.w, self.h);
        (self.sure.iter().zip(&self.guess))
            .map(|(sure, guess)| ((guess - sure) / 4.0).clamp(0.0, 1.0))
            .collect()
    }
}

/// Adds the crossings of a closed shape with the sampling rows.
pub(super) const ROWS: usize = 5;

pub(super) struct Fill {
    pub(super) left: usize,
    pub(super) top: usize,
    pub(super) w: usize,
    pub(super) h: usize,
    pub(super) rows: Vec<Vec<(f32, i8)>>,
}

impl Fill {
    pub(super) fn new(area: &Area) -> Self {
        let (w, h) = (area.right - area.left, area.bottom - area.top);
        Self {
            left: area.left,
            top: area.top,
            w,
            h,
            rows: vec![Vec::new(); h * ROWS],
        }
    }

    pub(super) fn line(&mut self, a: Point, b: Point) {
        let scale = ROWS as f64;
        // Pixel centres are at whole numbers; row r samples y = (r + 0.5) / ROWS - 0.5.
        let row = |y: f64| (y - self.top as f64 + 0.5) * scale - 0.5;
        let (ra, rb) = (row(a.1), row(b.1));
        if ra == rb {
            return;
        }
        let (from, to, sign) = if ra < rb { (ra, rb, 1) } else { (rb, ra, -1) };
        let first = from.ceil().max(0.0);
        let last = to.ceil().min((self.h * ROWS) as f64);
        let mut r = first;
        while r < last {
            let t = (r - ra) / (rb - ra);
            let x = a.0 + (b.0 - a.0) * t - self.left as f64;
            self.rows[r as usize].push((x as f32, sign));
            r += 1.0;
        }
    }

    /// Share of every pixel that is inside, where the shapes wind clockwise on the page.
    pub(super) fn coverage(mut self) -> Vec<f32> {
        let mut out = vec![0.0f32; self.w * self.h];
        for (r, row) in self.rows.iter_mut().enumerate() {
            row.sort_by(|a, b| a.0.total_cmp(&b.0));
            let line = &mut out[r / ROWS * self.w..(r / ROWS + 1) * self.w];
            let mut winding = 0i32;
            for k in 0..row.len() {
                winding += i32::from(row[k].1);
                if winding == 0 || k + 1 == row.len() {
                    continue;
                }
                let (from, to) = (row[k].0 + 0.5, row[k + 1].0 + 0.5);
                let from = from.clamp(0.0, self.w as f32);
                let to = to.clamp(0.0, self.w as f32);
                if to <= from {
                    continue;
                }
                let (first, last) = (from as usize, (to.ceil() as usize).min(self.w));
                for (x, value) in line.iter_mut().enumerate().take(last).skip(first) {
                    let span = to.min(x as f32 + 1.0) - from.max(x as f32);
                    *value += span.max(0.0) / ROWS as f32;
                }
            }
        }
        out
    }
}
