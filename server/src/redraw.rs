mod comic_text_detector;
mod manga_ocr;
mod native_onnx;

/// Writes a BGRA redraw layer into caller-owned memory. A changed channel
/// expands visibility to its immediate eight neighbours. Brush marks stay exact.
///
/// # Safety
/// Input buffers contain width * height pixels: three BGR bytes per image pixel
/// and one byte per mask pixel. Output must hold four bytes per pixel and must
/// not overlap an input. All buffers must remain valid until this call returns.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lilyzono_redraw(
    working: *const u8,
    original: *const u8,
    mask: *const u8,
    width: usize,
    height: usize,
    output: *mut u8,
) -> bool {
    let Some(n) = width.checked_mul(height) else {
        return false;
    };
    if n == 0 {
        return true;
    }
    if n > isize::MAX as usize / 4
        || [working, original, mask, output.cast_const()]
            .iter()
            .any(|p| p.is_null())
    {
        return false;
    }
    let (working, original, mask, out) = unsafe {
        (
            std::slice::from_raw_parts(working, 3 * n),
            std::slice::from_raw_parts(original, 3 * n),
            std::slice::from_raw_parts(mask, n),
            std::slice::from_raw_parts_mut(output, 4 * n),
        )
    };
    for (i, (bgr, bgra)) in working
        .chunks_exact(3)
        .zip(out.chunks_exact_mut(4))
        .enumerate()
    {
        bgra[..3].copy_from_slice(bgr);
        bgra[3] = if mask[i] > 0 { 255 } else { 0 };
    }
    for (i, (a, b)) in working
        .chunks_exact(3)
        .zip(original.chunks_exact(3))
        .enumerate()
    {
        if a.iter().zip(b).any(|(v, w)| v.abs_diff(*w) > 2) {
            let (x, y) = (i % width, i / width);
            for row in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for col in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    out[(row * width + col) * 4 + 3] = 255;
                }
            }
        }
    }
    true
}
/// Threshold the detector's probability map, then dilate strokes twice using
/// the same 5x5 ellipse as the desktop cleaner.
///
/// # Safety
/// Input and output must contain width * height elements and must not overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lilyzono_text_mask(
    input: *const f32,
    out: *mut u8,
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
    whole_box: bool,
) -> bool {
    let Some(n) = width.checked_mul(height) else {
        return false;
    };
    if input.is_null()
        || out.is_null()
        || n > isize::MAX as usize / 4
        || right > width
        || bottom > height
        || left >= right
        || top >= bottom
    {
        return false;
    }
    let source = unsafe { std::slice::from_raw_parts(input, n) };
    let output = unsafe { std::slice::from_raw_parts_mut(out, n) };
    output.fill(0);
    let (x0, y0) = (left.saturating_sub(10), top.saturating_sub(10));
    let (x1, y1) = ((right + 10).min(width), (bottom + 10).min(height));
    let mut found = false;
    for y in y0..y1 {
        for x in x0..x1 {
            if source[y * width + x] > 0.15 {
                output[y * width + x] = 255;
                found = true;
            }
        }
    }
    if !found && whole_box {
        for y in top..bottom {
            output[y * width + left..y * width + right].fill(255);
        }
    } else if !found {
        return true;
    }
    let (rx, ry) = (x0.saturating_sub(4), y0.saturating_sub(4));
    let (rw, rh) = ((x1 + 4).min(width) - rx, (y1 + 4).min(height) - ry);
    let mut tmp = vec![0u8; rw * rh];
    for pass in 0..2 {
        for y in 0..rh {
            for x in 0..rw {
                let val = if pass == 0 {
                    output[(ry + y) * width + rx + x]
                } else {
                    tmp[y * rw + x]
                };
                if val == 0 {
                    continue;
                }
                for yy in y.saturating_sub(2)..=(y + 2).min(rh - 1) {
                    let radius = if yy.abs_diff(y) == 2 { 0 } else { 2 };
                    let begin = x.saturating_sub(radius);
                    let end = (x + radius + 1).min(rw);
                    if pass == 0 {
                        tmp[yy * rw + begin..yy * rw + end].fill(255);
                    } else {
                        let row = (ry + yy) * width + rx;
                        output[row + begin..row + end].fill(255);
                    }
                }
            }
        }
    }
    true
}
