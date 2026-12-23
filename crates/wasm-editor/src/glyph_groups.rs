use std::cell::RefCell;
use std::ops::Range;

struct Group {
    x: Range<usize>,
    y: Range<usize>,
    ink: usize,
}

fn gap(a: &Range<usize>, b: &Range<usize>) -> usize {
    a.start.max(b.start).saturating_sub(a.end.min(b.end))
}

fn aligned(a: &Range<usize>, b: &Range<usize>) -> bool {
    let overlap = a.end.min(b.end).saturating_sub(a.start.max(b.start));
    overlap * 3 >= a.len().min(b.len())
}

impl Group {
    fn touches_text(&self, other: &Self) -> bool {
        let size = self
            .x
            .len()
            .min(self.y.len())
            .min(other.x.len().min(other.y.len()));
        let reach = size.clamp(4, 16);
        let along_x = gap(&self.x, &other.x);
        let along_y = gap(&self.y, &other.y);
        (along_x <= reach && aligned(&self.y, &other.y))
            || (along_y <= reach && aligned(&self.x, &other.x))
            || (along_x <= 4 && along_y <= 4)
    }

    fn merge(&mut self, other: Self) {
        self.x = self.x.start.min(other.x.start)..self.x.end.max(other.x.end);
        self.y = self.y.start.min(other.y.start)..self.y.end.max(other.y.end);
        self.ink += other.ink;
    }
}

fn islands(width: usize, height: usize, rgba: &[u8]) -> Vec<Group> {
    let mut open: Vec<_> = rgba.chunks_exact(4).map(|pixel| pixel[3] >= 128).collect();
    let mut components = Vec::new();
    let mut queue = Vec::new();
    for seed in 0..open.len() {
        if !open[seed] {
            continue;
        }
        open[seed] = false;
        queue.clear();
        queue.push(seed);
        let (mut l, mut t, mut r, mut b) = (width, height, 0, 0);
        let mut next = 0;
        while next < queue.len() {
            let at = queue[next];
            next += 1;
            let (x, y) = (at % width, at / width);
            (l, t, r, b) = (l.min(x), t.min(y), r.max(x + 1), b.max(y + 1));
            for row in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for col in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    let index = row * width + col;
                    if open[index] {
                        open[index] = false;
                        queue.push(index);
                    }
                }
            }
        }
        if queue.len() >= 9 && (r - l).min(b - t) >= 3 {
            components.push(Group {
                x: l..r,
                y: t..b,
                ink: queue.len(),
            });
        }
    }
    components
}

thread_local! {
    static GROUPS: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
}

/// Cluster independent model strokes after the layout boxes have claimed
/// their own lettering. Tiny fragments and isolated ruled lines are ignored.
#[unsafe(no_mangle)]
pub extern "C" fn unclaimed_glyph_groups(width: usize, height: usize) -> *const u32 {
    let mut regions = super::imaging::with_rgba(|rgba| {
        if width == 0 || height == 0 || rgba.len() != width.saturating_mul(height).saturating_mul(4)
        {
            return Vec::new();
        }
        let mut components = islands(width, height, rgba);
        components.sort_unstable_by_key(|group| std::cmp::Reverse(group.ink));
        // Bound comparisons even when a noisy mask contains many speckles.
        components.truncate(256);
        let mut clusters: Vec<Group> = Vec::new();
        for mut group in components {
            while let Some(index) = clusters.iter().position(|other| group.touches_text(other)) {
                group.merge(clusters.swap_remove(index));
            }
            clusters.push(group);
        }
        clusters.retain(|group| {
            let (w, h) = (group.x.len(), group.y.len());
            group.ink >= 25
                && w.min(h) >= 6
                && w.max(h) >= 12
                && w.max(h) <= w.min(h) * 12
                && group.ink * 15 >= w * h
                && group.ink <= width * height / 12
        });
        clusters
    });
    regions.sort_unstable_by_key(|group| std::cmp::Reverse(group.ink));
    regions.truncate(14);
    GROUPS.with_borrow_mut(|out| {
        out.clear();
        out.push(regions.len() as u32);
        for group in regions {
            out.extend(
                [group.x.start, group.y.start, group.x.end, group.y.end].map(|value| value as u32),
            );
        }
        out.as_ptr()
    })
}
