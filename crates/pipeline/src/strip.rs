//! Cutting the long strips webtoons are published in into pages.
//!
//! The models look at a whole page at once: an 800 x 20,000 px strip shrunk to
//! their input has letters a few pixels tall. The strip is read in bands, so
//! its pixels never sit in memory twice, and cut where the least is drawn.

/// Pages are read without shrinking up to this height.
const WHOLE_HEIGHT: usize = 3000;
/// A page is at least as tall as it is wide and at most 2.5 times that.
const SHORTEST: f64 = 1.0;
const PREFERRED: f64 = 1.75;
const TALLEST: f64 = 2.5;
/// Neighbouring pixels closer than this are one tone; JPEG noise stays below it.
const EDGE: u8 = 16;
/// How much a page far from the preferred height weighs against ink on its cut.
/// A balloon's outline alone, two strokes in 800 px, already costs more.
const UNEVEN: f64 = 0.005;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cut {
    /// First row of the page below the cut.
    pub row: usize,
    /// Nothing is drawn around the cut. Otherwise it crosses artwork.
    pub clear: bool,
}

/// Whether an image is a strip to cut rather than a page.
pub fn is_strip(width: usize, height: usize) -> bool {
    width > 0 && height > WHOLE_HEIGHT && height as f64 > width as f64 * TALLEST
}

/// Reads a strip from top to bottom and chooses where to cut it.
pub struct Strip {
    width: usize,
    /// Edges between neighbouring pixels in the rows above each row.
    edges: Vec<u64>,
}

impl Strip {
    pub fn new(width: usize) -> Self {
        Self {
            width,
            edges: vec![0],
        }
    }

    /// Adds the next rows. Refuses pixels that are not whole RGBA rows.
    pub fn push(&mut self, rgba: &[u8]) -> bool {
        let stride = self.width * 4;
        if stride == 0 || !rgba.len().is_multiple_of(stride) {
            return false;
        }
        for row in rgba.chunks_exact(stride) {
            let edges = row
                .as_chunks::<4>()
                .0
                .windows(2)
                .filter(|pair| (0..3).any(|c| pair[0][c].abs_diff(pair[1][c]) > EDGE))
                .count();
            self.edges
                .push(self.edges[self.edges.len() - 1] + edges as u64);
        }
        true
    }

    /// The cuts that leave the least ink on the seams, from top to bottom.
    /// Empty when the rows read so far already fit one page.
    pub fn cuts(&self) -> Vec<Cut> {
        let height = self.edges.len() - 1;
        let width = self.width as f64;
        let shortest = ((width * SHORTEST) as usize).max(1);
        let tallest = (width * TALLEST) as usize;
        if height <= tallest {
            return Vec::new();
        }
        // Wider than the space between two lines of text, so a cut does not
        // slip in between the lines of a caption.
        let reach = (self.width / 40).max(4);
        let ink = |row: usize| {
            let (top, bottom) = (row.saturating_sub(reach), (row + reach).min(height));
            (self.edges[bottom] - self.edges[top]) as f64 / (bottom - top) as f64
        };
        // best[y] is the cheapest way to cut the rows above y into pages, and
        // from[y] is where the last of those pages starts.
        let mut best = vec![f64::INFINITY; height + 1];
        let mut from = vec![0; height + 1];
        best[0] = 0.0;
        for end in shortest..=height {
            let seam = if end == height { 0.0 } else { ink(end) / width };
            for start in end.saturating_sub(tallest)..=end - shortest {
                let uneven = (end - start) as f64 / (width * PREFERRED) - 1.0;
                let cost = best[start] + seam + UNEVEN * uneven * uneven;
                if cost < best[end] {
                    best[end] = cost;
                    from[end] = start;
                }
            }
        }
        let mut cuts = Vec::new();
        let mut row = from[height];
        while row > 0 {
            cuts.push(Cut {
                row,
                clear: ink(row) <= 1.0,
            });
            row = from[row];
        }
        cuts.reverse();
        cuts
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: usize = 80;

    /// White rows with a checkered block over every range in `drawn`.
    fn rows(height: usize, drawn: &[std::ops::Range<usize>]) -> Vec<u8> {
        let mut rgba = vec![255; W * height * 4];
        for y in drawn.iter().cloned().flatten() {
            for x in (10..70).filter(|x| x / 3 % 2 == 0) {
                rgba[(y * W + x) * 4..][..3].fill(20);
            }
        }
        rgba
    }

    fn cuts(height: usize, drawn: &[std::ops::Range<usize>]) -> Vec<Cut> {
        let mut strip = Strip::new(W);
        // The bands do not have to line up with anything.
        for band in rows(height, drawn).chunks(W * 4 * 37) {
            assert!(strip.push(band));
        }
        strip.cuts()
    }

    #[test]
    fn only_tall_images_are_strips() {
        assert!(!is_strip(1200, 1800));
        assert!(!is_strip(800, 2400), "read whole, without shrinking");
        assert!(!is_strip(2000, 5000), "2.5 times as tall as wide");
        assert!(!is_strip(0, 9000));
        assert!(is_strip(800, 3001));
        assert!(is_strip(800, 20_000));
    }

    #[test]
    fn cuts_go_through_the_gutters_and_not_through_panels() {
        // Panels of 120 rows with 20 rows between them.
        let drawn: Vec<_> = (0..8).map(|i| i * 140 + 10..i * 140 + 130).collect();
        let found = cuts(1120, &drawn);
        assert!(!found.is_empty());
        for cut in &found {
            assert!(cut.clear);
            assert!(
                (134..=146).contains(&(cut.row % 140)) || cut.row % 140 <= 6,
                "row {} is inside a panel",
                cut.row
            );
        }
        let mut edges = vec![0];
        edges.extend(found.iter().map(|cut| cut.row));
        edges.push(1120);
        for page in edges.windows(2) {
            assert!((W..=W * 5 / 2).contains(&(page[1] - page[0])));
        }
    }

    #[test]
    fn a_cut_avoids_the_gap_between_two_lines_of_text() {
        // Six lines of text three rows apart around the preferred height, and
        // the only real gutter well above them.
        let mut drawn = vec![0..90, 100..125];
        drawn.extend((0..6).map(|i| 128 + i * 9..134 + i * 9));
        drawn.push(185..260);
        let found = cuts(260, &drawn);
        assert_eq!(found.len(), 1);
        assert!((94..=96).contains(&found[0].row), "{found:?}");
        assert!(found[0].clear);
    }

    #[test]
    fn a_strip_without_a_gutter_is_cut_and_says_so() {
        let found = cuts(400, &[0..200, 200..400]);
        assert!(!found.is_empty());
        assert!(found.iter().all(|cut| !cut.clear));
    }

    #[test]
    fn a_single_page_and_broken_rows_are_left_alone() {
        assert_eq!(cuts(200, &[]), []);
        assert!(!Strip::new(W).push(&[0; 12]));
        assert!(!Strip::new(0).push(&[]));
    }
}
