//! Lettering on art through lilyzono_pipeline::scene.
//!
//! Numbers go in through `prepare_scene_input` and come back in
//! `scene_output`. The model's detection output goes in through
//! `prepare_scene_model_output`, the prototypes of the scan a mask is read
//! from through `prepare_scene_prototype` (kept between calls) and the
//! box's mask weights through `prepare_scene_weights`.

use lilyzono_pipeline::cleanup::windows::Rect;
use lilyzono_pipeline::scene::{self, Found, PROTOTYPES, Proposal, Slice, View};
use std::cell::RefCell;

#[derive(Default)]
struct State {
    input: Vec<f64>,
    output: Vec<f64>,
    model_output: Vec<f32>,
    prototype: Vec<f32>,
    prototype_size: (usize, usize),
    weights: [f32; PROTOTYPES],
    mask: Vec<u8>,
    limit: Option<(Rect, Rect)>,
    seed: Vec<u8>,
    expanded: Vec<u8>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

fn put(state: &mut State, values: impl IntoIterator<Item = f64>) {
    state.output.clear();
    state.output.extend(values);
}

pub(crate) fn write_output(values: impl IntoIterator<Item = f64>) {
    STATE.with_borrow_mut(|s| put(s, values));
}

/// The boxes in `prepare_scene_input`, four numbers each.
pub(crate) fn with_input<T>(read: impl FnOnce(&[Rect]) -> T) -> T {
    let boxes: Vec<Rect> = STATE.with_borrow(|s| s.input.chunks_exact(4).map(rect).collect());
    read(&boxes)
}

fn rect(values: &[f64]) -> Rect {
    Rect::new(values[0], values[1], values[2], values[3])
}

pub(crate) fn edges(r: Rect) -> [f64; 4] {
    [r.left, r.top, r.right, r.bottom]
}

fn flag(value: bool) -> f64 {
    if value { 1.0 } else { 0.0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn scene_output() -> *const f64 {
    STATE.with_borrow(|s| s.output.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_scene_input(len: usize) -> *mut f64 {
    STATE.with_borrow_mut(|s| {
        s.input.clear();
        s.input.resize(len, 0.0);
        s.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_scene_model_output(len: usize) -> *mut f32 {
    STATE.with_borrow_mut(|s| {
        s.model_output.clear();
        s.model_output.resize(len, 0.0);
        s.model_output.as_mut_ptr()
    })
}

/// Room for the 32 prototype planes of one scan, `width` × `height` each.
#[unsafe(no_mangle)]
pub extern "C" fn prepare_scene_prototype(width: usize, height: usize) -> *mut f32 {
    STATE.with_borrow_mut(|s| {
        s.prototype_size = (width, height);
        s.prototype.clear();
        s.prototype
            .resize(width.saturating_mul(height).saturating_mul(PROTOTYPES), 0.0);
        s.prototype.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_scene_weights() -> *mut f32 {
    STATE.with_borrow_mut(|s| s.weights.as_mut_ptr())
}

/// Halves of a spread as `[left, top, width, height]`; returns how many.
#[unsafe(no_mangle)]
pub extern "C" fn scene_spread(
    width: f64,
    height: f64,
    overlap_ratio: f64,
    min_overlap: f64,
) -> usize {
    let slices = scene::spread_slices(width, height, overlap_ratio, min_overlap);
    STATE.with_borrow_mut(|s| {
        put(
            s,
            slices
                .iter()
                .flat_map(|c| [c.left, c.top, c.width, c.height]),
        );
    });
    slices.len()
}

/// Writes the view of a crop: `[x, y, drawn width, drawn height, sx, sy]`.
#[unsafe(no_mangle)]
pub extern "C" fn scene_view(crop_width: f64, crop_height: f64, side: f64, stretch: bool) {
    let (view, width, height) = scene::view(crop_width, crop_height, 0.0, 0.0, side, stretch);
    STATE.with_borrow_mut(|s| put(s, [view.x, view.y, width, height, view.sx, view.sy]));
}

#[allow(clippy::too_many_arguments)]
fn view(x: f64, y: f64, left: f64, top: f64, side: f64, sx: f64, sy: f64) -> View {
    View {
        x,
        y,
        left,
        top,
        side,
        sx,
        sy,
    }
}

/// Boxes from the prepared detection output, 38 numbers each: box, score,
/// effect flag, 32 weights. Returns the count, or -1 for invalid output.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn scene_proposals(
    channels: usize,
    anchors: usize,
    x: f64,
    y: f64,
    left: f64,
    top: f64,
    side: f64,
    sx: f64,
    sy: f64,
    page_width: f64,
    page_height: f64,
) -> i32 {
    STATE.with_borrow_mut(|s| {
        let view = view(x, y, left, top, side, sx, sy);
        match scene::proposals(
            &s.model_output,
            channels,
            anchors,
            &view,
            page_width,
            page_height,
        ) {
            Ok(found) => {
                put(
                    s,
                    found.iter().flat_map(|p| {
                        edges(p.source)
                            .into_iter()
                            .chain([p.score, flag(p.sfx)])
                            .chain(p.weights.iter().map(|&w| f64::from(w)))
                    }),
                );
                found.len() as i32
            }
            Err(_) => -1,
        }
    })
}

/// Indices of the prepared boxes (four numbers each) clear of the seam of
/// a spread half; returns how many.
#[unsafe(no_mangle)]
pub extern "C" fn scene_clear_of_seam(slice_left: f64, slice_width: f64, page_width: f64) -> usize {
    STATE.with_borrow_mut(|s| {
        let slice = Slice {
            left: slice_left,
            top: 0.0,
            width: slice_width,
            height: 0.0,
        };
        let kept: Vec<f64> = s
            .input
            .chunks_exact(4)
            .enumerate()
            .filter(|(_, b)| scene::clear_of_seam(rect(b), slice, page_width))
            .map(|(i, _)| i as f64)
            .collect();
        let count = kept.len();
        put(s, kept);
        count
    })
}

/// Joins the prepared boxes from all scans (nine numbers each: box, score,
/// inverse, stretch, prototype, cell span). Writes four numbers per kept
/// box: the box its data comes from, score, inverse, corroborated.
#[unsafe(no_mangle)]
pub extern "C" fn scene_join() -> usize {
    STATE.with_borrow_mut(|s| {
        let found: Vec<Found> = s
            .input
            .chunks_exact(9)
            .map(|v| Found {
                source: rect(v),
                score: v[4],
                inverse: v[5] != 0.0,
                stretch: v[6] != 0.0,
                prototype: v[7] as usize,
                cell_span: v[8],
            })
            .collect();
        let joined = scene::join_scans(&found);
        put(
            s,
            joined.iter().flat_map(|j| {
                [
                    j.from as f64,
                    j.score,
                    flag(j.inverse),
                    flag(j.corroborated),
                ]
            }),
        );
        joined.len()
    })
}

/// Writes the crop `[left, top, width, height]` for a closer look at an effect.
#[unsafe(no_mangle)]
pub extern "C" fn scene_zoom_crop(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_width: f64,
    page_height: f64,
) {
    let crop = scene::zoom_crop(Rect::new(left, top, right, bottom), page_width, page_height);
    STATE.with_borrow_mut(|s| put(s, crop));
}

/// Index of the prepared box (box, score, effect flag) that confirms the
/// effect at the given box, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn scene_zoom_match(left: f64, top: f64, right: f64, bottom: f64) -> i32 {
    STATE.with_borrow(|s| {
        let found: Vec<Proposal> = s
            .input
            .chunks_exact(6)
            .map(|v| Proposal {
                source: rect(v),
                score: v[4],
                sfx: v[5] != 0.0,
                weights: [0.0; PROTOTYPES],
            })
            .collect();
        scene::zoom_match(&found, Rect::new(left, top, right, bottom)).map_or(-1, |i| i as i32)
    })
}

/// The mask of a box from the prepared prototypes and weights, read
/// through the view the prototypes came from. Returns the mask at
/// prototype resolution (RGBA, alpha only) and writes `[width, height,
/// left, top, page width, page height]` of where it lands, then the box it
/// may grow in and the box it may start in. Null when the box has no mask.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn scene_mask(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_width: f64,
    page_height: f64,
    x: f64,
    y: f64,
    origin_left: f64,
    origin_top: f64,
    side: f64,
    sx: f64,
    sy: f64,
) -> *const u8 {
    STATE.with_borrow_mut(|s| {
        s.limit = None;
        let (width, height) = s.prototype_size;
        let source = Rect::new(left, top, right, bottom);
        let view = view(x, y, origin_left, origin_top, side, sx, sy);
        let window = scene::prototype_window(source, &view, width, height);
        let [x0, y0, x1, y1] = window;
        // The old code threw here; a box off the prototype grid has no mask.
        if x1 <= x0 || y1 <= y0 {
            return std::ptr::null();
        }
        let (w, h) = (x1 - x0, y1 - y0);
        let samples = scene::mix_prototypes(&s.prototype, width, height, &s.weights, window);
        let mut active = vec![0u8; w * h];
        super::cleanup_ops::prune_weak_prototype_components(&samples, &mut active, w, h);
        if active.iter().filter(|&&a| a != 0).count() < 3 {
            return std::ptr::null();
        }
        let (seed, limit) = scene::directional_bounds(source, page_width, page_height, 3.0);
        if limit.right - limit.left <= 0.0 || limit.bottom - limit.top <= 0.0 {
            return std::ptr::null();
        }
        s.mask.clear();
        s.mask.extend(
            active
                .iter()
                .flat_map(|&a| [0, 0, 0, if a != 0 { 255 } else { 0 }]),
        );
        let placed = scene::window_on_page(window, &view, width, height);
        put(
            s,
            [w as f64, h as f64]
                .into_iter()
                .chain(placed)
                .chain(edges(limit))
                .chain(edges(seed)),
        );
        s.limit = Some((limit, seed));
        s.mask.as_ptr()
    })
}

/// Room for the mask drawn at page scale over the box from `scene_mask`.
#[unsafe(no_mangle)]
pub extern "C" fn prepare_scene_seed() -> *mut u8 {
    STATE.with_borrow_mut(|s| {
        let len = s.limit.map_or(0, |(limit, _)| {
            ((limit.right - limit.left) * (limit.bottom - limit.top)) as usize * 4
        });
        s.seed.clear();
        s.seed.resize(len, 0);
        s.seed.as_mut_ptr()
    })
}

/// Keeps the drawn mask inside its start box, and grows it by `grow` px
/// into `scene_expanded`. Returns the kept mask, or null when fewer than
/// four pixels are left.
#[unsafe(no_mangle)]
pub extern "C" fn scene_seed(grow: usize) -> *const u8 {
    STATE.with_borrow_mut(|s| {
        let Some((limit, seed)) = s.limit else {
            return std::ptr::null();
        };
        let (cells, count) = scene::seed_cells(&mut s.seed, limit, seed);
        if count < 4 {
            return std::ptr::null();
        }
        let (bw, bh) = (
            (limit.right - limit.left) as usize,
            (limit.bottom - limit.top) as usize,
        );
        s.expanded.clear();
        s.expanded.resize(bw * bh * 4, 0);
        super::cleanup_ops::dilate_scene_seed(&cells, &mut s.expanded, bw, bh, grow);
        s.seed.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scene_expanded() -> *const u8 {
    STATE.with_borrow(|s| s.expanded.as_ptr())
}

/// The prepared entries, nine numbers each: box, index, free text, manual,
/// keep caption, rejected.
fn existing(s: &State) -> Vec<scene::Existing> {
    s.input
        .chunks_exact(9)
        .map(|v| scene::Existing {
            source: rect(v),
            index: v[4] as usize,
            free_text: v[5] != 0.0,
            manual: v[6] != 0.0,
            preserve_caption: v[7] != 0.0,
            rejected: v[8] != 0.0,
        })
        .collect()
}

#[unsafe(no_mangle)]
pub extern "C" fn scene_covered_by_existing(left: f64, top: f64, right: f64, bottom: f64) -> bool {
    STATE.with_borrow(|s| {
        scene::covered_by_existing(Rect::new(left, top, right, bottom), &existing(s))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scene_fragment_of_rejected(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    sfx: bool,
) -> bool {
    STATE.with_borrow(|s| {
        scene::fragment_of_rejected_caption(Rect::new(left, top, right, bottom), sfx, &existing(s))
    })
}

/// Position of the nearest prepared entry, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn scene_nearest_existing(left: f64, top: f64, right: f64, bottom: f64) -> i32 {
    STATE.with_borrow(|s| {
        scene::nearest_existing(Rect::new(left, top, right, bottom), &existing(s))
            .map_or(-1, |i| i as i32)
    })
}

/// Index of the entry a recovered box stands for, given the position of the
/// nearest prepared entry (-1 for none); -1 when it stands for none.
#[unsafe(no_mangle)]
pub extern "C" fn scene_recovered_entry(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    nearest: i32,
) -> i32 {
    STATE.with_borrow(|s| {
        let entries = existing(s);
        let nearest = usize::try_from(nearest).ok().and_then(|i| entries.get(i));
        scene::recovered_entry(Rect::new(left, top, right, bottom), nearest)
            .map_or(-1, |i| i as i32)
    })
}

/// Whether any prepared box (four numbers each) overlaps the given box by
/// `threshold` or more.
#[unsafe(no_mangle)]
pub extern "C" fn scene_any_overlap(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    threshold: f64,
) -> bool {
    STATE.with_borrow(|s| {
        let source = Rect::new(left, top, right, bottom);
        s.input
            .chunks_exact(4)
            .any(|b| scene::overlap(rect(b), source) >= threshold)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scene_worth_reading(score: f64, inverse: bool) -> bool {
    scene::worth_reading(score, inverse)
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn scene_wants_closer_look(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    score: f64,
    sfx: bool,
    inverse: bool,
    page_width: f64,
    page_height: f64,
) -> bool {
    scene::wants_closer_look(
        Rect::new(left, top, right, bottom),
        score,
        sfx,
        inverse,
        page_width,
        page_height,
    )
}

/// Writes which readings may follow the plain ones, as four flags: any at
/// all, dark and white ink together, isolated ink, padded ink.
#[unsafe(no_mangle)]
pub extern "C" fn scene_readings(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    support: f64,
    matched: bool,
    sfx: bool,
) {
    let source = Rect::new(left, top, right, bottom);
    let r = scene::readings(source, support, matched, sfx);
    write_output([r.any, r.together, r.isolated, r.padded].map(flag));
}

/// Room for two masks of `len` bytes each, one after the other.
#[unsafe(no_mangle)]
pub extern "C" fn prepare_scene_masks(len: usize) -> *mut u8 {
    STATE.with_borrow_mut(|s| {
        s.mask.clear();
        s.mask.resize(len.saturating_mul(2), 0);
        s.mask.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scene_masks_agree(len: usize) -> bool {
    STATE.with_borrow(|s| {
        s.mask.len() == len * 2 && scene::masks_agree(&s.mask[..len], &s.mask[len..])
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scene_widened(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_width: f64,
    page_height: f64,
) {
    let wider = scene::widened(Rect::new(left, top, right, bottom), page_width, page_height);
    STATE.with_borrow_mut(|s| put(s, edges(wider)));
}

/// Whether a caption is segmented again at page scale; writes the crop.
#[unsafe(no_mangle)]
pub extern "C" fn scene_caption_crop(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_width: f64,
    page_height: f64,
) -> bool {
    let crop = scene::caption_crop(Rect::new(left, top, right, bottom), page_width, page_height);
    STATE.with_borrow_mut(|s| {
        crop.is_some_and(|c| {
            put(s, edges(c));
            true
        })
    })
}

/// Writes the first box moved into the second's pixels and kept inside it.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn scene_within(
    il: f64,
    it: f64,
    ir: f64,
    ib: f64,
    ol: f64,
    ot: f64,
    or: f64,
    ob: f64,
) {
    let inner = scene::within(Rect::new(il, it, ir, ib), Rect::new(ol, ot, or, ob));
    STATE.with_borrow_mut(|s| put(s, edges(inner)));
}

/// Writes where to look for the rest of a verified effect's strokes.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn scene_effect_probe(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    box_left: f64,
    box_top: f64,
    box_right: f64,
    box_bottom: f64,
    page_width: f64,
    page_height: f64,
) {
    let probe = scene::effect_probe(
        Rect::new(left, top, right, bottom),
        Rect::new(box_left, box_top, box_right, box_bottom),
        page_width,
        page_height,
    );
    STATE.with_borrow_mut(|s| put(s, edges(probe)));
}

/// Whether an effect has a trailing band to check; writes it.
#[unsafe(no_mangle)]
pub extern "C" fn scene_effect_tail(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_width: f64,
    page_height: f64,
) -> bool {
    let tail = scene::effect_tail(Rect::new(left, top, right, bottom), page_width, page_height);
    STATE.with_borrow_mut(|s| {
        tail.is_some_and(|t| {
            put(s, edges(t));
            true
        })
    })
}

/// Writes the smallest box holding both.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn scene_union(
    al: f64,
    at: f64,
    ar: f64,
    ab: f64,
    bl: f64,
    bt: f64,
    br: f64,
    bb: f64,
) {
    let both = scene::union(Rect::new(al, at, ar, ab), Rect::new(bl, bt, br, bb));
    STATE.with_borrow_mut(|s| put(s, edges(both)));
}
