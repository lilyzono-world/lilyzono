use lilyzono_reader::scan_review::{
    ProfileJsonResult, RawRegion, ReviewFrameInput, ScanMode, clean_profiles_json, drag_region,
    profile_name_u16, review_scans, scan_bounds, valid_region,
};
use std::cell::RefCell;

thread_local! {
    static F64_IN: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
    static U8_IN: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static U32_IN: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
    static U16_BUF: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
    static F64_OUT: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_review_f64_input(len: usize) -> *mut f64 {
    F64_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0.0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_review_u8_input(len: usize) -> *mut u8 {
    U8_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_review_u32_input(len: usize) -> *mut u32 {
    U32_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_review_u16_input(len: usize) -> *mut u16 {
    U16_BUF.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_review_f64_output() -> *const f64 {
    F64_OUT.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_review_u16_output() -> *const u16 {
    U16_BUF.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_valid_region(left: f64, top: f64, right: f64, bottom: f64) -> u32 {
    u32::from(valid_region(RawRegion {
        left,
        top,
        right,
        bottom,
    }))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_drag_region(x1: f64, y1: f64, x2: f64, y2: f64) -> u32 {
    match drag_region(x1, y1, x2, y2) {
        Some(region) => {
            F64_OUT.with_borrow_mut(|out| {
                out.clear();
                out.extend_from_slice(&[
                    region.left as f64,
                    region.top as f64,
                    region.right as f64,
                    region.bottom as f64,
                ]);
            });
            1
        }
        None => 0,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_bounds_calc(
    width: f64,
    height: f64,
    has_region: u32,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) {
    let region = (has_region != 0).then_some(RawRegion {
        left,
        top,
        right,
        bottom,
    });
    let bounds = scan_bounds(width, height, region);
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[bounds.x, bounds.y, bounds.width, bounds.height]);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_review_run(
    n_frames: usize,
    mode_code: u32,
    has_region: u32,
    rl: f64,
    rt: f64,
    rr: f64,
    rb: f64,
    individual: u32,
) -> usize {
    let Some(mode) = ScanMode::from_code(mode_code) else {
        return usize::MAX;
    };
    let global_region = (has_region != 0).then_some(RawRegion {
        left: rl,
        top: rt,
        right: rr,
        bottom: rb,
    });

    F64_IN.with_borrow(|f64s| {
        U32_IN.with_borrow(|lens| {
            U8_IN.with_borrow(|grids| {
                let Some(expected_f64) = n_frames.checked_mul(9) else {
                    return usize::MAX;
                };
                if f64s.len() != expected_f64 || lens.len() != n_frames {
                    return usize::MAX;
                }
                let mut offset = 0usize;
                let mut frames = Vec::with_capacity(n_frames);
                for (i, &len_u32) in lens.iter().enumerate() {
                    let len = len_u32 as usize;
                    let Some(end) = offset.checked_add(len) else {
                        return usize::MAX;
                    };
                    let Some(grid) = grids.get(offset..end) else {
                        return usize::MAX;
                    };
                    let base = i * 9;
                    let comic_region = (f64s[base + 4] != 0.0).then_some(RawRegion {
                        left: f64s[base + 5],
                        top: f64s[base + 6],
                        right: f64s[base + 7],
                        bottom: f64s[base + 8],
                    });
                    frames.push(ReviewFrameInput {
                        width: f64s[base],
                        height: f64s[base + 1],
                        grid,
                        soft: f64s[base + 2] != 0.0,
                        skipped_before: f64s[base + 3] != 0.0,
                        comic_region,
                    });
                    offset = end;
                }
                if offset != grids.len() {
                    return usize::MAX;
                }
                let checks = review_scans(&frames, mode, global_region, individual != 0);
                F64_OUT.with_borrow_mut(|out| {
                    out.clear();
                    out.reserve(checks.len() * 7);
                    for c in &checks {
                        out.extend_from_slice(&[
                            c.overlap,
                            if c.mismatch { 1.0 } else { 0.0 },
                            c.duplicate as f64,
                            if c.incomplete { 1.0 } else { 0.0 },
                            if c.blur { 1.0 } else { 0.0 },
                            if c.skipped { 1.0 } else { 0.0 },
                            if c.gap { 1.0 } else { 0.0 },
                        ]);
                    }
                });
                checks.len()
            })
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_profile_name(len: usize) -> usize {
    U16_BUF.with_borrow_mut(|buf| {
        if buf.len() != len {
            return usize::MAX;
        }
        let cleaned = profile_name_u16(buf);
        buf.clear();
        buf.extend(cleaned.encode_utf16());
        buf.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_clean_profiles(len: usize, write_mode: u32) -> usize {
    U16_BUF.with_borrow_mut(|buf| {
        if buf.len() != len {
            return usize::MAX;
        }
        let raw = String::from_utf16_lossy(buf);
        match clean_profiles_json(&raw, write_mode != 0) {
            ProfileJsonResult::InvalidInput => usize::MAX,
            ProfileJsonResult::RejectedWrite => 0,
            ProfileJsonResult::Ok(encoded) => {
                let text = std::str::from_utf8(&encoded).expect("valid utf8 json");
                buf.clear();
                buf.extend(text.encode_utf16());
                buf.len()
            }
        }
    })
}
