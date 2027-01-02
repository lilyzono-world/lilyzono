use lilyzono_pipeline::cleanup::patch;
use lilyzono_pipeline::strip::{self, Strip};
use lilyzono_pipeline::window_frames::{changes, live, picture};
use std::cell::{Cell, RefCell};

#[derive(Default)]
struct Tile {
    rgba: Vec<u8>,
    mask: Vec<u8>,
    tensor: Vec<f32>,
}
thread_local! {
    static TILE: RefCell<Tile> = RefCell::default();
    static COLUMNS: Cell<usize> = const { Cell::new(0) };
}

pub(crate) fn with_rgba<T>(read: impl FnOnce(&[u8]) -> T) -> T {
    TILE.with_borrow(|tile| read(&tile.rgba))
}

pub(crate) fn with_mask<T>(read: impl FnOnce(&[u8]) -> T) -> T {
    TILE.with_borrow(|tile| read(&tile.mask))
}

pub(crate) fn with_page_and_mask<T>(read: impl FnOnce(&[u8], &[u8]) -> T) -> T {
    TILE.with_borrow(|tile| read(&tile.rgba, &tile.mask))
}

pub(crate) fn with_rgba_and_mask_mut<T>(run: impl FnOnce(&mut [u8], &mut Vec<u8>) -> T) -> T {
    TILE.with_borrow_mut(|tile| run(&mut tile.rgba, &mut tile.mask))
}

#[unsafe(no_mangle)]
pub extern "C" fn live_displacement(w: usize, h: usize) -> i32 {
    with_page_and_mask(|previous, current| {
        let shift = live::displacement(previous, current, w, h);
        COLUMNS.set(shift.map_or(0, |shift| shift.columns));
        shift.map_or(i32::MIN, |shift| shift.rows)
    })
}

/// In how many columns from the left the pictures of the last `live_displacement` match.
#[unsafe(no_mangle)]
pub extern "C" fn live_columns() -> usize {
    COLUMNS.get()
}

/// What changed from the picture in `prepare_rgba` to the one in `prepare_image_mask`, for the app.
/// It takes the place of the first; its length, or 0 when their sizes differ.
#[unsafe(no_mangle)]
pub extern "C" fn live_changes(w: usize, h: usize) -> usize {
    TILE.with_borrow_mut(|tile| {
        tile.rgba = changes::pack(&tile.rgba, &tile.mask, w, h).unwrap_or_default();
        tile.rgba.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn live_changes_output() -> *const u8 {
    TILE.with_borrow(|tile| tile.rgba.as_ptr())
}

thread_local! {
    static HEADER: RefCell<[u8; picture::HEADER]> = const { RefCell::new([0; picture::HEADER]) };
}

/// The bytes before the pixels of an uncompressed picture file, null when it would be too large.
#[unsafe(no_mangle)]
pub extern "C" fn picture_header(w: u32, h: u32) -> *const u8 {
    picture::header(w, h).map_or(std::ptr::null(), |header| {
        HEADER.with_borrow_mut(|kept| {
            *kept = header;
            kept.as_ptr()
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn picture_header_length() -> usize {
    picture::HEADER
}

#[unsafe(no_mangle)]
pub extern "C" fn live_paper(w: usize, h: usize, l: usize, t: usize, r: usize, b: usize) -> bool {
    with_rgba_and_mask_mut(|page, layer| {
        lilyzono_pipeline::window_frames::live::paper(page, layer, w, h, [l, t, r, b])
    })
}

thread_local! {
    static PATCH: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// What covers the text in this box of the picture in `prepare_rgba`: left, top, right and bottom
/// as 32-bit numbers, the pixels, and as many again that are white where one is painted.
/// Its length, or 0 when nothing is painted.
#[unsafe(no_mangle)]
pub extern "C" fn paper_patch(w: usize, h: usize, l: usize, t: usize, r: usize, b: usize) -> usize {
    let found = with_rgba_and_mask_mut(|page, _| {
        lilyzono_pipeline::window_frames::live::patch(page, w, h, [l, t, r, b])
    });
    PATCH.with_borrow_mut(|out| {
        out.clear();
        if let Some((bounds, pixels)) = found {
            out.extend(bounds.iter().flat_map(|&at| (at as u32).to_le_bytes()));
            out.extend_from_slice(&pixels);
            out.extend(pixels.as_chunks::<4>().0.iter().flat_map(|p| [p[3]; 4]));
        }
        out.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn paper_patch_output() -> *const u8 {
    PATCH.with_borrow(|out| out.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_balloon(
    w: usize,
    h: usize,
    l: usize,
    t: usize,
    r: usize,
    b: usize,
) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        if l >= r
            || t >= b
            || r > w
            || b > h
            || tile.rgba.len() != w.saturating_mul(h).saturating_mul(4)
            || !super::enclosed_paper::interior(w, h, [l, t, r, b], &tile.rgba, &mut tile.mask)
        {
            return std::ptr::null();
        }
        tile.mask.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn white_balloon_fill(
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
    enclosed: bool,
) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        if left >= right
            || top >= bottom
            || right > width
            || bottom > height
            || tile.rgba.len() != width.saturating_mul(height).saturating_mul(4)
        {
            return std::ptr::null();
        }
        let rect = [left, top, right, bottom];
        let filled = if enclosed {
            super::enclosed_paper::fill(width, height, rect, &tile.rgba, &mut tile.mask)
        } else {
            super::balloon::white_lettering(width, height, &tile.rgba, rect, &mut tile.mask)
        };
        if !filled {
            return std::ptr::null();
        }
        tile.mask.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn dark_balloon_fill(
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        if left >= right
            || top >= bottom
            || right > width
            || bottom > height
            || tile.rgba.len() != width.saturating_mul(height).saturating_mul(4)
            || !super::enclosed_paper::fill_dark(
                width,
                height,
                [left, top, right, bottom],
                &tile.rgba,
                &mut tile.mask,
            )
        {
            return std::ptr::null();
        }
        tile.mask.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn white_margin_fill(
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
    edge: u8,
) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        if left >= right
            || top >= bottom
            || right > width
            || bottom > height
            || tile.rgba.len() != width.saturating_mul(height).saturating_mul(4)
            || !super::balloon::margin_lettering(
                width,
                height,
                &tile.rgba,
                [left, top, right, bottom],
                edge,
                &mut tile.mask,
            )
        {
            return std::ptr::null();
        }
        tile.mask.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scene_outline(
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) -> bool {
    left < right
        && top < bottom
        && right <= width
        && bottom <= height
        && with_rgba(|rgba| {
            rgba.len() == width.saturating_mul(height).saturating_mul(4)
                && super::balloon::has_outline(width, height, rgba, [left, top, right, bottom])
        })
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_rgba(pixels: usize) -> *mut u8 {
    let Some(len) = pixels.checked_mul(4) else {
        return std::ptr::null_mut();
    };
    TILE.with_borrow_mut(|t| {
        t.rgba.resize(len, 0);
        t.rgba.as_mut_ptr()
    })
}

/// Planar RGB followed by a single-channel mask for ONNX. Empty bounds mean
/// the detector consumes all pixels. LaMa consumes zeros beneath its mask.
#[unsafe(no_mangle)]
pub extern "C" fn image_tensor(
    width: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) -> *const f32 {
    TILE.with_borrow_mut(|tile| {
        let masked = left < right && top < bottom;
        image_input(&tile.rgba, &mut tile.tensor, masked, |i| {
            (left..right).contains(&(i % width)) && (top..bottom).contains(&(i / width))
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_image_mask(pixels: usize) -> *mut u8 {
    let Some(len) = pixels.checked_mul(4) else {
        return std::ptr::null_mut();
    };
    TILE.with_borrow_mut(|tile| {
        tile.mask.resize(len, 0);
        tile.mask.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn masked_image_tensor() -> *const f32 {
    TILE.with_borrow_mut(|tile| {
        image_input(&tile.rgba, &mut tile.tensor, true, |i| {
            tile.mask.get(4 * i + 3).copied().unwrap_or(0) >= 128
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn paper_fill(width: usize, height: usize, tolerance: f64) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let len = width.saturating_mul(height).saturating_mul(4);
        if width == 0
            || height == 0
            || tile.rgba.len() != len
            || tile.mask.len() != len
            || !super::paper::fill(width, height, &mut tile.rgba, &tile.mask, tolerance)
        {
            return std::ptr::null();
        }
        tile.rgba.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn separate_flat_ink(width: usize, height: usize) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let length = width.saturating_mul(height).saturating_mul(4);
        if width == 0
            || height == 0
            || tile.rgba.len() != length
            || tile.mask.len() != length
            || !super::paper::separate_flat_ink(width, height, &mut tile.rgba, &mut tile.mask)
        {
            return std::ptr::null();
        }
        tile.rgba.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn screentone_fill(width: usize, height: usize) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let length = width.saturating_mul(height).saturating_mul(4);
        if width == 0
            || height == 0
            || tile.rgba.len() != length
            || tile.mask.len() != length
            || !super::screentone::fill(width, height, &mut tile.rgba, &tile.mask)
        {
            return std::ptr::null();
        }
        tile.rgba.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn balloon_fill(
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
    smooth_paper: bool,
) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        if left >= right
            || top >= bottom
            || right > width
            || bottom > height
            || tile.rgba.len() != width.saturating_mul(height).saturating_mul(4)
            || !super::balloon::restore(
                width,
                height,
                [left, top, right, bottom],
                &tile.rgba,
                &mut tile.mask,
                smooth_paper,
            )
        {
            return std::ptr::null();
        }
        tile.mask.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn isolated_balloon_fill(
    width: usize,
    height: usize,
    l: usize,
    t: usize,
    r: usize,
    b: usize,
) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        if l >= r
            || t >= b
            || r > width
            || b > height
            || tile.rgba.len() != width.saturating_mul(height).saturating_mul(4)
            || !super::balloon::isolated_paper(
                width,
                height,
                [l, t, r, b],
                &tile.rgba,
                &mut tile.mask,
            )
        {
            return std::ptr::null();
        }
        tile.mask.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn isolated_scene_ink(width: usize, height: usize) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        if tile.rgba.len() != width.saturating_mul(height).saturating_mul(4)
            || !super::scene_ink::mask(width, height, &tile.rgba, &mut tile.mask)
        {
            return std::ptr::null();
        }
        tile.mask.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn tight_scene_mask(
    width: usize,
    height: usize,
    core_radius: u8,
    halo_radius: u8,
) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let len = width.saturating_mul(height).saturating_mul(4);
        if width == 0 || height == 0 || tile.rgba.len() != len || tile.mask.len() != len {
            return std::ptr::null();
        }
        super::glyph_protection::tight_scene_mask(
            width,
            height,
            &tile.rgba,
            &mut tile.mask,
            core_radius,
            halo_radius,
        );
        tile.mask.as_ptr()
    })
}

/// LaMa's output (`prepare_model_output`) as pixels, matched to the window in
/// `prepare_rgba` around the mask in `prepare_image_mask`. Null when the sizes
/// differ or the output holds a value that is not a number.
#[unsafe(no_mangle)]
pub extern "C" fn finish_inpaint(width: usize, height: usize) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let Some(pixels) = patch::finish(width, height, &tile.rgba, &tile.mask, &tile.tensor)
        else {
            return std::ptr::null();
        };
        tile.rgba = pixels;
        tile.rgba.as_ptr()
    })
}

/// Makes the alpha of the pixels in `prepare_rgba` all or nothing.
#[unsafe(no_mangle)]
pub extern "C" fn binary_alpha() -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        patch::binary_alpha(&mut tile.rgba);
        tile.rgba.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn complete_outlined_glyphs(width: usize, height: usize) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let len = width.saturating_mul(height).saturating_mul(4);
        if width == 0 || height == 0 || tile.rgba.len() != len || tile.mask.len() != len {
            return std::ptr::null();
        }
        super::glyph_protection::complete_outlined_glyphs(
            width,
            height,
            &tile.rgba,
            &mut tile.mask,
        );
        tile.mask.as_ptr()
    })
}

fn image_input(
    rgba: &[u8],
    tensor: &mut Vec<f32>,
    masked: bool,
    inside: impl Fn(usize) -> bool,
) -> *const f32 {
    let n = rgba.len() / 4;
    tensor.resize(n * if masked { 4 } else { 3 }, 0.0);
    for (i, pixel) in rgba.chunks_exact(4).enumerate() {
        let hidden = masked && inside(i);
        for c in 0..3 {
            tensor[c * n + i] = if hidden { 0.0 } else { pixel[c] as f32 / 255.0 };
        }
        if masked {
            tensor[3 * n + i] = u8::from(hidden) as f32;
        }
    }
    tensor.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_model_output(pixels: usize) -> *mut f32 {
    let Some(len) = pixels.checked_mul(3) else {
        return std::ptr::null_mut();
    };
    TILE.with_borrow_mut(|t| {
        t.tensor.resize(len, 0.0);
        t.tensor.as_mut_ptr()
    })
}

/// Recover weaker edges next to confident letters before padding the mask.
/// Isolated low scores are often screentone or pencil lines.
#[unsafe(no_mangle)]
pub extern "C" fn glyph_mask(width: usize, height: usize, stride: usize) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        if width == 0
            || height == 0
            || width > stride
            || height.saturating_mul(stride) > tile.tensor.len()
        {
            return std::ptr::null();
        }
        let samples = &tile.tensor[..height * stride];
        let logits = samples.iter().any(|&p| !(0.0..=1.0).contains(&p));
        let cutoff = |probability: f32| {
            if logits {
                (probability / (1.0 - probability)).ln()
            } else {
                probability
            }
        };
        let strong = cutoff(0.49);
        let weak = cutoff(0.26);
        let nearby = |mask: &[bool], x: usize, y: usize| {
            (y.saturating_sub(1)..=(y + 1).min(height - 1)).any(|row| {
                (x.saturating_sub(1)..=(x + 1).min(width - 1))
                    .any(|column| mask[row * width + column])
            })
        };
        let mut accepted: Vec<_> = samples
            .chunks_exact(stride)
            .flat_map(|row| row[..width].iter().map(|&value| value >= strong))
            .collect();
        let mut grown = accepted.clone();
        for _ in 0..2 {
            for y in 0..height {
                for x in 0..width {
                    let index = y * width + x;
                    grown[index] = accepted[index]
                        || (samples[y * stride + x] >= weak && nearby(&accepted, x, y));
                }
            }
            std::mem::swap(&mut accepted, &mut grown);
        }
        tile.rgba.resize(width * height * 4, 0);
        for y in 0..height {
            for x in 0..width {
                let ink = nearby(&accepted, x, y);
                tile.rgba[(y * width + x) * 4 + 3] = if ink { 255 } else { 0 };
            }
        }
        tile.rgba.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn project_cleanup(pixels: usize) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let length = pixels.saturating_mul(4);
        if tile.rgba.len() != length.saturating_mul(2) {
            return std::ptr::null();
        }
        let (raw, overlay) = tile.rgba.split_at_mut(length);
        for (raw, layer) in raw.chunks_exact(4).zip(overlay.chunks_exact_mut(4)) {
            if raw == layer {
                layer[3] = 0;
            }
        }
        overlay.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn printed_ink_mask(width: usize, height: usize, kind: u32) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        if tile.rgba.len() != width.saturating_mul(height).saturating_mul(4)
            || !(match kind {
                3 | 4 => {
                    super::outlined::mask(width, height, &tile.rgba, &mut tile.mask, kind == 4)
                }
                _ => super::printed_ink::mask(width, height, &tile.rgba, &mut tile.mask, kind),
            })
        {
            return std::ptr::null();
        }
        tile.mask.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn supported_caption_alpha(pixels: usize) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let len = pixels.saturating_mul(4);
        if pixels == 0 || tile.rgba.len() != len || tile.mask.len() != len {
            return std::ptr::null();
        }
        if super::cleanup_ops::supported_caption_alpha(&mut tile.rgba, &tile.mask) {
            tile.rgba.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn include_caption_ellipses(
    width: usize,
    height: usize,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let len = width.saturating_mul(height).saturating_mul(4);
        if width == 0 || height == 0 || tile.rgba.len() != len || tile.mask.len() != len {
            return std::ptr::null();
        }
        super::cleanup_ops::include_caption_ellipses(
            &mut tile.mask,
            &tile.rgba,
            width,
            height,
            [left, top, right, bottom].map(|edge| edge.ceil() as usize),
        );
        tile.mask.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn include_isolated_text_marks(
    width: usize,
    height: usize,
    src_x0: i32,
    src_y0: i32,
    src_x1: i32,
    src_y1: i32,
    light_ink: bool,
) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let len = width.saturating_mul(height).saturating_mul(4);
        if width == 0 || height == 0 || tile.rgba.len() != len || tile.mask.len() != len {
            return std::ptr::null();
        }
        if super::cleanup_ops::include_isolated_text_marks(
            &mut tile.rgba,
            &mut tile.mask,
            width,
            height,
            [src_x0, src_y0, src_x1, src_y1],
            light_ink,
        ) {
            tile.mask.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn complete_scene_strokes(
    width: usize,
    height: usize,
    rel_left: i32,
    rel_top: i32,
    rel_right: i32,
    rel_bottom: i32,
    minimum_coverage: f64,
) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let len = width.saturating_mul(height).saturating_mul(4);
        if width == 0 || height == 0 || tile.rgba.len() != len || tile.mask.len() != len {
            return std::ptr::null();
        }
        if super::cleanup_ops::complete_scene_strokes(
            &tile.rgba,
            &mut tile.mask,
            width,
            height,
            [rel_left, rel_top, rel_right, rel_bottom],
            minimum_coverage,
        ) {
            tile.mask.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn white_letter_mask(width: usize, height: usize, has_anchor: bool) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let len = width.saturating_mul(height).saturating_mul(4);
        if width == 0 || height == 0 || tile.rgba.len() != len {
            return std::ptr::null();
        }
        if !has_anchor {
            tile.mask.resize(len, 0);
        } else if tile.mask.len() != len {
            return std::ptr::null();
        }
        if super::cleanup_ops::white_letter_mask(
            &tile.rgba,
            &mut tile.mask,
            width,
            height,
            has_anchor,
        ) {
            tile.mask.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn complete_letter_keylines(
    width: usize,
    height: usize,
    rel_left: i32,
    rel_top: i32,
    rel_right: i32,
    rel_bottom: i32,
) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let len = width.saturating_mul(height).saturating_mul(4);
        if width == 0 || height == 0 || tile.rgba.len() != len || tile.mask.len() != len {
            return std::ptr::null();
        }
        if super::cleanup_ops::complete_letter_keylines(
            &tile.rgba,
            &mut tile.mask,
            width,
            height,
            [rel_left, rel_top, rel_right, rel_bottom],
        ) {
            tile.mask.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn continue_background_bands(width: usize, height: usize) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let len = width.saturating_mul(height).saturating_mul(4);
        if width == 0
            || height == 0
            || tile.rgba.len() != len.saturating_mul(2)
            || tile.mask.len() != len
        {
            return std::ptr::null();
        }
        let (original, painted) = tile.rgba.split_at_mut(len);
        super::cleanup_ops::continue_background_bands(original, painted, &tile.mask, width, height);
        painted.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn seam_error(width: usize, height: usize) -> f64 {
    TILE.with_borrow(|tile| {
        let len = width.saturating_mul(height).saturating_mul(4);
        if width == 0
            || height == 0
            || tile.rgba.len() != len.saturating_mul(2)
            || tile.mask.len() != len
        {
            return 0.0;
        }
        let (original, painted) = tile.rgba.split_at(len);
        lilyzono_pipeline::cleanup::review::seam_error(original, painted, &tile.mask, width, height)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn image_rgba_ptr() -> *const u8 {
    TILE.with_borrow(|tile| tile.rgba.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn image_mask_ptr() -> *const u8 {
    TILE.with_borrow(|tile| tile.mask.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_mask_bytes(len: usize) -> *mut u8 {
    TILE.with_borrow_mut(|tile| {
        tile.mask.resize(len, 0);
        tile.mask.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn retained_ink(width: usize, height: usize, skipped: bool) -> usize {
    TILE.with_borrow_mut(|tile| {
        let Some(area) = width.checked_mul(height) else {
            return 0;
        };
        let Some(len) = area.checked_mul(4) else {
            return 0;
        };
        let Some(double_len) = len.checked_mul(2) else {
            return 0;
        };
        if width == 0 || height == 0 || tile.rgba.len() != double_len || tile.mask.len() != len {
            return 0;
        }
        let (original, current) = tile.rgba.split_at(len);
        let previous_alpha: Vec<u8> = tile
            .mask
            .as_chunks::<4>()
            .0
            .iter()
            .map(|px| u8::from(px[3] >= 128))
            .collect();
        lilyzono_pipeline::cleanup::review::retained_ink(
            original,
            current,
            &previous_alpha,
            &mut tile.mask[..area],
            width,
            height,
            skipped,
        )
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn white_ink_threshold(pixels: usize) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let Some(len) = pixels.checked_mul(4) else {
            return std::ptr::null();
        };
        if pixels == 0 || tile.rgba.len() != len {
            return std::ptr::null();
        }
        super::cleanup_ops::white_ink_threshold(&mut tile.rgba);
        tile.rgba.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn confirmed_mask(width: usize, height: usize, has_support: bool) -> usize {
    TILE.with_borrow_mut(|tile| {
        let Some(area) = width.checked_mul(height) else {
            return 0;
        };
        let Some(len) = area.checked_mul(4) else {
            return 0;
        };
        let Some(expected_rgba) = (if has_support {
            len.checked_mul(2)
        } else {
            Some(len)
        }) else {
            return 0;
        };
        if width == 0 || height == 0 || tile.rgba.len() != expected_rgba || tile.mask.len() < area {
            return 0;
        }
        let evidence = tile.mask[..area].to_vec();
        if has_support {
            let (image, support) = tile.rgba.split_at_mut(len);
            lilyzono_pipeline::cleanup::review::confirmed_mask(
                image,
                &evidence,
                Some(&support[..len]),
                &mut tile.mask[..area],
                width,
                height,
            )
        } else {
            lilyzono_pipeline::cleanup::review::confirmed_mask(
                &mut tile.rgba[..len],
                &evidence,
                None,
                &mut tile.mask[..area],
                width,
                height,
            )
        }
    })
}

/// Checks whether a residual repair moved enough confirmed seeds away from ink.
/// `prepare_rgba(area * 2)` holds `[before, after]` and `prepare_mask_bytes(area)`
/// holds `seeds`.
#[unsafe(no_mangle)]
pub extern "C" fn residual_improved(area: usize, confirmed: f64) -> bool {
    TILE.with_borrow(|tile| {
        let Some(len) = area.checked_mul(4) else {
            return false;
        };
        let Some(double_len) = len.checked_mul(2) else {
            return false;
        };
        if tile.rgba.len() != double_len || tile.mask.len() < area {
            return false;
        }
        let (before, after) = tile.rgba.split_at(len);
        lilyzono_pipeline::cleanup::review::residual_improved(
            before,
            after,
            &tile.mask[..area],
            confirmed,
        )
    })
}

/// Checks whether a white-paper patch covers enough dark retained ink.
/// `prepare_rgba(area * 2)` holds `[before, raster]` and `prepare_mask_bytes(area)`
/// holds `evidence`.
#[unsafe(no_mangle)]
pub extern "C" fn review_white_paper_covered(area: usize) -> bool {
    TILE.with_borrow(|tile| {
        let Some(len) = area.checked_mul(4) else {
            return false;
        };
        let Some(double_len) = len.checked_mul(2) else {
            return false;
        };
        if tile.rgba.len() != double_len || tile.mask.len() < area {
            return false;
        }
        let (before, raster) = tile.rgba.split_at(len);
        lilyzono_pipeline::cleanup::review::white_paper_covered(before, raster, &tile.mask[..area])
    })
}

/// True when any pixel in `prepare_rgba(area)` has alpha >= 128.
#[unsafe(no_mangle)]
pub extern "C" fn has_painted_alpha(area: usize) -> bool {
    TILE.with_borrow(|tile| {
        let Some(len) = area.checked_mul(4) else {
            return false;
        };
        if tile.rgba.len() != len {
            return false;
        }
        lilyzono_pipeline::cleanup::review::has_painted_alpha(&tile.rgba)
    })
}

// Cleanup mask work from lilyzono_pipeline::cleanup. The page or region is
// the RGBA from `prepare_rgba`, the mask the RGBA from `prepare_image_mask`;
// both must be width × height. Results replace the buffer they came from and
// come back as a pointer to it, or null when the sizes do not match.

fn tile_sized(tile: &Tile, width: usize, height: usize, page: bool) -> bool {
    let len = width
        .checked_mul(height)
        .and_then(|area| area.checked_mul(4));
    len.is_some_and(|len| tile.mask.len() == len && (!page || tile.rgba.len() == len))
}

fn replace_mask(
    width: usize,
    height: usize,
    page: bool,
    run: impl FnOnce(&Tile) -> Vec<u8>,
) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        if !tile_sized(tile, width, height, page) {
            return std::ptr::null();
        }
        tile.mask = run(tile);
        tile.mask.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_dilate(width: usize, height: usize, radius: f64) -> *const u8 {
    replace_mask(width, height, false, |t| {
        lilyzono_pipeline::cleanup::alpha::dilate(&t.mask, width, height, radius)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_guard_borders(width: usize, height: usize) -> *const u8 {
    replace_mask(width, height, true, |t| {
        lilyzono_pipeline::cleanup::borders::guard(&t.rgba, &t.mask, width, height)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_halo_dilation(
    width: usize,
    height: usize,
    base: f64,
    extra: f64,
) -> *const u8 {
    replace_mask(width, height, true, |t| {
        lilyzono_pipeline::cleanup::borders::halo_dilation(
            &t.rgba, &t.mask, width, height, base, extra,
        )
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_cover_outline(width: usize, height: usize, reach: usize) -> *const u8 {
    replace_mask(width, height, true, |t| {
        lilyzono_pipeline::cleanup::borders::cover_outline(&t.rgba, &t.mask, width, height, reach)
    })
}

/// Mask in, and the page's pixels in `prepare_rgba`: the mask for LaMa.
#[unsafe(no_mangle)]
pub extern "C" fn mask_for_repair(width: usize, height: usize, radius: f64) -> *const u8 {
    replace_mask(width, height, true, |t| {
        lilyzono_pipeline::cleanup::borders::repair_mask(&t.rgba, &t.mask, width, height, radius)
    })
}

/// Paper over the masked text of a balloon, or of text outside any, as a layer that
/// replaces the pixels of `prepare_rgba`. Null when there is no plain paper.
#[unsafe(no_mangle)]
pub extern "C" fn balloon_paper(width: usize, height: usize, balloon: bool) -> *const u8 {
    use lilyzono_pipeline::cleanup::balloon_paper::{paint, paint_open};
    TILE.with_borrow_mut(|tile| {
        let fill = if balloon { paint } else { paint_open };
        let Some(layer) = fill(&tile.rgba, &tile.mask, width, height) else {
            return std::ptr::null();
        };
        tile.rgba = layer;
        tile.rgba.as_ptr()
    })
}

/// The masked arc of a balloon interrupted by a white-edged note.
#[unsafe(no_mangle)]
pub extern "C" fn balloon_outline(width: usize, height: usize) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let Some(layer) = lilyzono_pipeline::cleanup::balloon_outline::repair(
            &tile.rgba, &tile.mask, width, height,
        ) else {
            return std::ptr::null();
        };
        tile.rgba = layer;
        tile.rgba.as_ptr()
    })
}

/// Whether the layer from `balloon_paper` covers the whole mask.
#[unsafe(no_mangle)]
pub extern "C" fn balloon_paper_covers() -> bool {
    TILE.with_borrow(|tile| {
        lilyzono_pipeline::cleanup::balloon_paper::covers(&tile.rgba, &tile.mask)
    })
}

/// Size of the characters printed in the uploaded crop, or 0 when unknown.
#[unsafe(no_mangle)]
pub extern "C" fn studio_printed_cell(
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) -> f64 {
    TILE.with_borrow(|tile| {
        lilyzono_pipeline::lettering::caption::printed_cell(
            &tile.rgba,
            width,
            height,
            [left, top, right, bottom],
        )
        .unwrap_or(0.0)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn telea_smooth_boundary(width: usize, height: usize, max_grad: f64) -> bool {
    TILE.with_borrow(|tile| {
        tile_sized(tile, width, height, true)
            && lilyzono_pipeline::cleanup::telea::smooth_boundary(
                &tile.rgba, &tile.mask, width, height, max_grad,
            )
    })
}

/// Null when the fill does not follow from its surroundings.
#[unsafe(no_mangle)]
pub extern "C" fn telea_fill(width: usize, height: usize, radius: f64) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        if !tile_sized(tile, width, height, true) {
            return std::ptr::null();
        }
        let Some(filled) =
            lilyzono_pipeline::cleanup::telea::fill(&tile.rgba, &tile.mask, width, height, radius)
        else {
            return std::ptr::null();
        };
        tile.rgba = filled;
        tile.rgba.as_ptr()
    })
}

thread_local! {
    static BANDS: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

thread_local! {
    static STRIP: RefCell<Option<Strip>> = const { RefCell::new(None) };
}

/// Whether an image is a long strip. If so, its rows come next, from top to
/// bottom, through `prepare_rgba` and `strip_rows`.
#[unsafe(no_mangle)]
pub extern "C" fn strip_begin(width: usize, height: usize) -> bool {
    let strip = strip::is_strip(width, height);
    STRIP.set(strip.then(|| Strip::new(width)));
    strip
}

#[unsafe(no_mangle)]
pub extern "C" fn strip_rows() -> bool {
    STRIP.with_borrow_mut(|strip| {
        strip
            .as_mut()
            .is_some_and(|strip| with_rgba(|rows| strip.push(rows)))
    })
}

/// Number of cuts; read them as `[row, clear]` pairs from `numbers_ptr`.
#[unsafe(no_mangle)]
pub extern "C" fn strip_cuts() -> usize {
    let cuts = STRIP.take().map_or_else(Vec::new, |strip| strip.cuts());
    NUMBERS.with_borrow_mut(|n| {
        n.clear();
        n.extend(
            cuts.iter()
                .flat_map(|cut| [cut.row as f64, f64::from(u8::from(cut.clear))]),
        );
    });
    cuts.len()
}

/// Number of bands; read them as `[top, height]` pairs from `vertical_bands_ptr`.
#[unsafe(no_mangle)]
pub extern "C" fn vertical_bands(width: usize, height: usize, max_side: usize) -> usize {
    let bands = lilyzono_pipeline::cleanup::tiles::vertical_bands(width, height, max_side);
    BANDS.with_borrow_mut(|out| {
        out.clear();
        out.extend(bands.iter().flat_map(|b| [b.top as f64, b.height as f64]));
    });
    bands.len()
}

#[unsafe(no_mangle)]
pub extern "C" fn vertical_bands_ptr() -> *const f64 {
    BANDS.with_borrow(|out| out.as_ptr())
}

thread_local! {
    static MASK_BOXES: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

fn put_boxes(rects: &[lilyzono_pipeline::cleanup::windows::Rect]) -> usize {
    MASK_BOXES.with_borrow_mut(|out| {
        out.clear();
        out.extend(
            rects
                .iter()
                .flat_map(|r| [r.left, r.top, r.right, r.bottom]),
        );
    });
    rects.len()
}

/// Boxes around the masked parts of the `prepare_image_mask` buffer, as
/// `[left, top, right, bottom]` from `mask_boxes_ptr`; returns the count.
#[unsafe(no_mangle)]
pub extern "C" fn mask_regions(width: usize, height: usize, cell_size: f64) -> usize {
    let rects = TILE.with_borrow(|tile| {
        if tile_sized(tile, width, height, false) {
            lilyzono_pipeline::cleanup::regions::mask_regions(&tile.mask, width, height, cell_size)
        } else {
            Vec::new()
        }
    });
    put_boxes(&rects)
}

/// Room for `count` boxes of four numbers each, read by `split_mask_boxes`.
#[unsafe(no_mangle)]
pub extern "C" fn prepare_mask_boxes(count: usize) -> *mut f64 {
    MASK_BOXES.with_borrow_mut(|boxes| {
        boxes.clear();
        boxes.resize(count.saturating_mul(4), 0.0);
        boxes.as_mut_ptr()
    })
}

/// Splits the prepared boxes into tiles no larger than `max_span`; the
/// tiles replace them in `mask_boxes_ptr`. Returns the tile count.
#[unsafe(no_mangle)]
pub extern "C" fn split_mask_boxes(max_span: f64, overlap: f64) -> usize {
    let input: Vec<_> = MASK_BOXES.with_borrow(|boxes| {
        boxes
            .chunks_exact(4)
            .map(|b| lilyzono_pipeline::cleanup::windows::Rect::new(b[0], b[1], b[2], b[3]))
            .collect()
    });
    put_boxes(&lilyzono_pipeline::cleanup::regions::split_oversized(
        &input, max_span, overlap,
    ))
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_boxes_ptr() -> *const f64 {
    MASK_BOXES.with_borrow(|boxes| boxes.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_feather(width: usize, height: usize, radius: f64) -> *const u8 {
    replace_mask(width, height, false, |t| {
        lilyzono_pipeline::cleanup::regions::feather(&t.mask, width, height, radius)
    })
}

thread_local! {
    static TRIM_BOUNDS: RefCell<[f64; 4]> = const { RefCell::new([0.0; 4]) };
}

/// Thresholds the `prepare_image_mask` buffer at alpha 128, carves artwork
/// lines out of its fringe when `tighten` is set (the page under it from
/// `prepare_rgba`), and crops it to its pixels. Returns the cropped mask,
/// whose bounds `[x0, y0, x1, y1)` are at `trim_bounds_ptr`, or null when
/// nothing is left.
#[unsafe(no_mangle)]
pub extern "C" fn trim_mask(
    width: usize,
    height: usize,
    core_radius: u8,
    tighten: bool,
) -> *const u8 {
    use lilyzono_pipeline::cleanup::glyphs;
    TILE.with_borrow_mut(|tile| {
        if !tile_sized(tile, width, height, false) {
            return std::ptr::null();
        }
        glyphs::threshold_alpha(&mut tile.mask);
        if tighten && width >= 6 && height >= 6 && tile.rgba.len() == tile.mask.len() {
            super::glyph_protection::tighten_mask_on_page(
                width,
                height,
                &tile.rgba,
                &mut tile.mask,
                core_radius,
            );
        }
        let Some(bounds) = glyphs::alpha_bounds(&tile.mask, width, height) else {
            return std::ptr::null();
        };
        TRIM_BOUNDS.with_borrow_mut(|b| *b = bounds.map(|v| v as f64));
        tile.mask = glyphs::crop(&tile.mask, width, bounds);
        tile.mask.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn trim_bounds_ptr() -> *const f64 {
    TRIM_BOUNDS.with_borrow(|b| b.as_ptr())
}

thread_local! {
    static NUMBERS: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

/// Room for `len` numbers read by the call that follows.
#[unsafe(no_mangle)]
pub extern "C" fn prepare_numbers(len: usize) -> *mut f64 {
    NUMBERS.with_borrow_mut(|n| {
        n.clear();
        n.resize(len, 0.0);
        n.as_mut_ptr()
    })
}

/// Page bounds of the pixels with any alpha in the `prepare_image_mask`
/// buffer, which sits at `left`, `top`; written to `mask_boxes_ptr`.
#[unsafe(no_mangle)]
pub extern "C" fn mask_ink_bounds(width: usize, height: usize, left: f64, top: f64) -> bool {
    let bounds = TILE.with_borrow(|tile| {
        tile_sized(tile, width, height, false)
            .then(|| lilyzono_pipeline::cleanup::regions::ink_bounds(&tile.mask, width, height))
            .flatten()
    });
    bounds.is_some_and(|[x0, y0, x1, y1]| {
        put_boxes(&[lilyzono_pipeline::cleanup::windows::Rect::new(
            left + x0 as f64,
            top + y0 as f64,
            left + x1 as f64,
            top + y1 as f64,
        )]) == 1
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_selection(width: usize, height: usize) -> *const u8 {
    replace_mask(width, height, false, |t| {
        lilyzono_pipeline::cleanup::regions::selection(&t.mask)
    })
}

/// The selection grown or shrunk by `radius`; null when nothing is selected.
#[unsafe(no_mangle)]
pub extern "C" fn mask_resize_selection(
    width: usize,
    height: usize,
    radius: f64,
    grow: bool,
) -> *const u8 {
    TILE.with_borrow_mut(|tile| {
        let resized = tile_sized(tile, width, height, false)
            .then(|| {
                lilyzono_pipeline::cleanup::regions::resize_selection(
                    &tile.mask, width, height, radius, grow,
                )
            })
            .flatten();
        let Some(resized) = resized else {
            return std::ptr::null();
        };
        tile.mask = resized;
        tile.mask.as_ptr()
    })
}

/// Screentone probes over the mask: the prepared boxes are `pieces` LaMa
/// pieces followed by the artwork regions. Writes five numbers per probe
/// (piece index, box) to `numbers_ptr` and returns how many.
#[unsafe(no_mangle)]
pub extern "C" fn mask_tone_probes(width: usize, height: usize, pieces: usize) -> usize {
    use lilyzono_pipeline::cleanup::windows::Rect;
    let boxes: Vec<Rect> = MASK_BOXES.with_borrow(|b| {
        b.chunks_exact(4)
            .map(|v| Rect::new(v[0], v[1], v[2], v[3]))
            .collect()
    });
    let split = pieces.min(boxes.len());
    let probes = TILE.with_borrow(|tile| {
        if tile_sized(tile, width, height, false) {
            lilyzono_pipeline::cleanup::regions::tone_probes(
                &tile.mask,
                width,
                &boxes[..split],
                &boxes[split..],
            )
        } else {
            Vec::new()
        }
    });
    NUMBERS.with_borrow_mut(|n| {
        n.clear();
        n.extend(
            probes
                .iter()
                .flat_map(|(i, r)| [*i as f64, r.left, r.top, r.right, r.bottom]),
        );
    });
    probes.len()
}

#[unsafe(no_mangle)]
pub extern "C" fn numbers_ptr() -> *const f64 {
    NUMBERS.with_borrow(|n| n.as_ptr())
}

/// Trims free-text box `index` against the other detected boxes, prepared
/// with `prepare_numbers` as five numbers each (box, rejected). Writes the
/// trimmed box to `mask_boxes_ptr`; false when nothing is left.
#[unsafe(no_mangle)]
pub extern "C" fn trim_free_text(
    index: usize,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> bool {
    use lilyzono_pipeline::cleanup::windows::Rect;
    let others: Vec<(Rect, bool)> = NUMBERS.with_borrow(|n| {
        n.chunks_exact(5)
            .map(|v| (Rect::new(v[0], v[1], v[2], v[3]), v[4] != 0.0))
            .collect()
    });
    lilyzono_pipeline::cleanup::regions::trim_free_text(
        Rect::new(left, top, right, bottom),
        &others,
        index,
    )
    .is_some_and(|tight| put_boxes(&[tight]) == 1)
}
