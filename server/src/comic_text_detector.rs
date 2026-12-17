use std::{
    ffi::{CStr, c_char},
    path::Path,
    ptr, slice,
};

use ort::{session::Session, value::Tensor};

use super::native_onnx::{directml_session, environment, resample_axis};

const SIZE: usize = 1024;
const PLANE: usize = SIZE * SIZE;

#[repr(C)]
pub struct Detection {
    left: u32,
    top: u32,
    right: u32,
    bottom: u32,
    score: f32,
}

pub struct ComicTextDetector(Session);

impl ComicTextDetector {
    fn open(
        runtime: &Path,
        model: &Path,
        threads: usize,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let env = environment(runtime)?;
        Ok(Self(directml_session(&env, model, threads)?))
    }

    fn infer(
        &mut self,
        image: &[u8],
        width: usize,
        height: usize,
        mask: &mut [f32],
    ) -> Result<Vec<Detection>, ort::Error> {
        let scale = SIZE as f64 / width.max(height) as f64;
        let w = (width as f64 * scale)
            .round_ties_even()
            .clamp(1.0, SIZE as f64) as usize;
        let h = (height as f64 * scale)
            .round_ties_even()
            .clamp(1.0, SIZE as f64) as usize;
        let mut input = vec![114.0f32 / 255.0; 3 * PLANE];
        let columns = resample_axis(width, w);
        for (row, (y0, y1, dy)) in resample_axis(height, h).into_iter().enumerate() {
            for (column, &(x0, x1, dx)) in columns.iter().enumerate() {
                for (channel, bgr) in [2, 1, 0].into_iter().enumerate() {
                    let pixel = |x, y| f64::from(image[(y * width + x) * 3 + bgr]);
                    let upper = pixel(x0, y0) * (1.0 - dx) + pixel(x1, y0) * dx;
                    let lower = pixel(x0, y1) * (1.0 - dx) + pixel(x1, y1) * dx;
                    input[channel * PLANE + row * SIZE + column] =
                        (upper * (1.0 - dy) + lower * dy).round_ties_even() as f32 / 255.0;
                }
            }
        }
        let outputs = self
            .0
            .run(ort::inputs!["images" => Tensor::from_array(([1, 3, SIZE, SIZE], input))?])?;
        let (shape, probabilities) = outputs
            .get("seg")
            .ok_or_else(|| ort::Error::new("Missing detector mask"))?
            .try_extract_tensor::<f32>()?;
        if shape.as_ref() != [1, 1, SIZE as i64, SIZE as i64] {
            return Err(ort::Error::new("Invalid detector mask dimensions"));
        }
        let mut cropped = Vec::with_capacity(h * w);
        for row in probabilities.chunks_exact(SIZE).take(h) {
            cropped.extend_from_slice(&row[..w]);
        }
        if cropped.iter().any(|p| *p < 0.0 || *p > 1.0) {
            for p in &mut cropped {
                *p = 1.0 / (1.0 + (-*p).exp());
            }
        }

        let columns = resample_axis(w, width);
        for (row, (y0, y1, dy)) in mask.chunks_exact_mut(width).zip(resample_axis(h, height)) {
            for (out, &(x0, x1, dx)) in row.iter_mut().zip(&columns) {
                let pixel = |x, y| f64::from(cropped[y * w + x]);
                let upper = pixel(x0, y0) * (1.0 - dx) + pixel(x1, y0) * dx;
                let lower = pixel(x0, y1) * (1.0 - dx) + pixel(x1, y1) * dx;
                *out = (upper * (1.0 - dy) + lower * dy) as f32;
            }
        }

        let (shape, boxes) = outputs
            .get("blk")
            .ok_or_else(|| ort::Error::new("Missing detector boxes"))?
            .try_extract_tensor::<f32>()?;
        let length = shape.last().copied().unwrap_or(0) as usize;
        if length < 6 {
            return Err(ort::Error::new("Invalid detector box dimensions"));
        }
        let project = |value, edge| ((value as f64 / scale).clamp(0.0, edge as f64)) as u32;
        Ok(boxes
            .chunks_exact(length)
            .filter_map(|b| {
                let score = b[4] * b[5..].iter().copied().fold(0.0, f32::max);
                if !(score > 0.4) {
                    return None;
                }
                let left = project(b[0] - b[2] / 2.0, width);
                let top = project(b[1] - b[3] / 2.0, height);
                let right = project(b[0] + b[2] / 2.0, width);
                let bottom = project(b[1] + b[3] / 2.0, height);
                (right.saturating_sub(left) > 4 && bottom.saturating_sub(top) > 4).then_some(
                    Detection {
                        left,
                        top,
                        right,
                        bottom,
                        score,
                    },
                )
            })
            .collect())
    }
}

/// # Safety
/// Both pointers are nul-terminated UTF-8 paths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lilyzono_detector_open(
    runtime: *const c_char,
    model: *const c_char,
    threads: usize,
    gpu: bool,
) -> *mut ComicTextDetector {
    if runtime.is_null() || model.is_null() || !cfg!(windows) || !gpu {
        return ptr::null_mut();
    }
    let paths = unsafe {
        (
            CStr::from_ptr(runtime).to_str(),
            CStr::from_ptr(model).to_str(),
        )
    };
    let (Ok(runtime), Ok(model)) = paths else {
        return ptr::null_mut();
    };
    ComicTextDetector::open(Path::new(runtime), Path::new(model), threads)
        .map_or(ptr::null_mut(), |detector| {
            Box::into_raw(Box::new(detector))
        })
}

/// # Safety
/// The handle must be live and free of concurrent borrowing.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lilyzono_detector_free(handle: *mut ComicTextDetector) {
    if !handle.is_null() {
        drop(unsafe { Box::from_raw(handle) });
    }
}

/// # Safety
/// The exclusively borrowed handle receives a packed BGR image. Outputs must
/// not overlap each other or the input. The mask is width * height floats.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lilyzono_detector_infer(
    handle: *mut ComicTextDetector,
    image: *const u8,
    width: usize,
    height: usize,
    mask: *mut f32,
    output: *mut Detection,
    capacity: usize,
) -> isize {
    if handle.is_null()
        || image.is_null()
        || mask.is_null()
        || output.is_null()
        || width == 0
        || height == 0
    {
        return -1;
    }
    let Some(area) = width
        .checked_mul(height)
        .filter(|&n| n <= isize::MAX as usize / 4)
    else {
        return -1;
    };
    let pixels = unsafe { slice::from_raw_parts(image, area * 3) };
    let mask = unsafe { slice::from_raw_parts_mut(mask, area) };
    let Ok(boxes) = (unsafe { &mut *handle }).infer(pixels, width, height, mask) else {
        return -1;
    };
    if boxes.len() > capacity {
        return -1;
    }
    unsafe { ptr::copy_nonoverlapping(boxes.as_ptr(), output, boxes.len()) };
    boxes.len() as isize
}
