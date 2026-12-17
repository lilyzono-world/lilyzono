use std::cell::RefCell;

thread_local! { static PIXELS: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) }; }

#[unsafe(no_mangle)]
pub extern "C" fn paint_input(length: usize) -> *mut u8 {
    PIXELS.with_borrow_mut(|buffer| {
        buffer.resize(length, 0);
        buffer.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn paint_selection(length: usize, color: u32, erase: bool) -> bool {
    PIXELS.with_borrow_mut(|buffer| {
        if length % 4 != 0 || length.checked_mul(2) != Some(buffer.len()) {
            return false;
        }
        let (target, mask) = buffer.split_at_mut(length);
        let color = color.to_be_bytes();
        for (pixel, mask) in target.chunks_exact_mut(4).zip(mask.chunks_exact(4)) {
            apply(pixel, &color, f64::from(mask[3]) / 255.0, erase);
        }
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn paint_segment(
    width: u32,
    height: u32,
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    radius: f64,
    color: u32,
    tool: u32,
) -> bool {
    PIXELS.with_borrow_mut(|buffer| {
        let Some(length) = (width as usize)
            .checked_mul(height as usize)
            .and_then(|size| size.checked_mul(4))
        else {
            return false;
        };
        if length.checked_mul(if tool == 2 { 2 } else { 1 }) != Some(buffer.len())
            || tool > 2
            || ![x1, y1, x2, y2, radius]
                .iter()
                .all(|value| value.is_finite())
            || radius <= 0.0
        {
            return false;
        }
        let (target, sample) = buffer.split_at_mut(length);
        let delta = [x2 - x1, y2 - y1];
        let squared = delta[0] * delta[0] + delta[1] * delta[1];
        let color = color.to_be_bytes();
        for (index, pixel) in target.chunks_exact_mut(4).enumerate() {
            let (x, y) = (
                (index % width as usize) as f64 + 0.5,
                (index / width as usize) as f64 + 0.5,
            );
            let along = if squared > 0.0 {
                (((x - x1) * delta[0] + (y - y1) * delta[1]) / squared).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let dx = x - x1 - along * delta[0];
            let dy = y - y1 - along * delta[1];
            let coverage = (radius + 0.5 - (dx * dx + dy * dy).sqrt()).clamp(0.0, 1.0);
            let ink = if tool == 2 {
                &sample[4 * index..4 * index + 4]
            } else {
                &color
            };
            apply(pixel, ink, coverage, tool == 1);
        }
        true
    })
}

fn apply(pixel: &mut [u8], ink: &[u8], coverage: f64, erase: bool) {
    if coverage == 0.0 {
        return;
    }
    if erase {
        pixel[3] = (f64::from(pixel[3]) * (1.0 - coverage)).round() as u8;
        return;
    }
    let alpha = f64::from(ink[3]) * coverage / 255.0;
    let previous = f64::from(pixel[3]) * (1.0 - alpha) / 255.0;
    let total = alpha + previous;
    if total > 0.0 {
        for channel in 0..3 {
            pixel[channel] =
                ((f64::from(ink[channel]) * alpha + f64::from(pixel[channel]) * previous) / total)
                    .round() as u8;
        }
        pixel[3] = (total * 255.0).round() as u8;
    }
}
