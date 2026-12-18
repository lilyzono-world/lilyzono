use lilyzono_reader::scan::{
    self, SamplerPendingAction, ScanMode, StripOp, VideoFrameTransition, VideoImportCheck,
    VideoScheduleResult,
};

use super::{F32_IN, F32_OUT, F64_IN, F64_OUT, I32_OUT, U8_IN, U8_IN_B, U8_OUT};

// ---- Chapter Scan Capture ----

#[unsafe(no_mangle)]
pub extern "C" fn scan_patch_origins(
    box_x: f64,
    box_y: f64,
    box_w: f64,
    box_h: f64,
    min_height: f64,
) -> u32 {
    let Some(origins) = scan::scan_patch_origins(box_x, box_y, box_w, box_h, min_height) else {
        return 0;
    };
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        for (x, y) in origins {
            out.push(x);
            out.push(y);
        }
    });
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_is_soft_patch() -> u32 {
    U8_IN.with_borrow(|patch| u32::from(scan::is_soft_scan_patch(patch)))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_is_supported_replacement_file(size: f64) -> u32 {
    U8_IN.with_borrow(|mime_bytes| {
        let Ok(mime) = std::str::from_utf8(mime_bytes) else {
            return 0;
        };
        u32::from(scan::is_supported_scan_replacement_file(size, mime))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_is_valid_replacement_size(width: f64, height: f64) -> u32 {
    u32::from(scan::is_valid_replacement_frame_size(width, height))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_sampler_pending(
    mode: u32,
    has_previous: u32,
    pending_since: f64,
    pending_sharpness: f64,
    pending_overlaps: u32,
    pending_keyframe: u32,
    now: f64,
    has_detail: u32,
) -> i32 {
    let Some(mode) = ScanMode::from_u32(mode) else {
        return -1;
    };
    U8_IN.with_borrow(|pending_grid| {
        U8_IN_B.with_borrow(|grid| {
            match scan::sampler_evaluate_pending(
                pending_grid,
                grid,
                mode,
                has_previous != 0,
                pending_since,
                pending_sharpness,
                pending_overlaps != 0,
                pending_keyframe != 0,
                now,
                has_detail != 0,
            ) {
                SamplerPendingAction::SameResolved {
                    replace,
                    sharpness,
                    flush,
                } => {
                    F64_OUT.with_borrow_mut(|out| {
                        out.clear();
                        out.push(sharpness);
                    });
                    I32_OUT.with_borrow_mut(|out| {
                        out.clear();
                        out.extend_from_slice(&[i32::from(replace), i32::from(flush)]);
                    });
                    0
                }
                SamplerPendingAction::SameNeedsDetail => 1,
                SamplerPendingAction::FlushPending => 2,
                SamplerPendingAction::DropPending { skipped: false } => 3,
                SamplerPendingAction::DropPending { skipped: true } => 4,
            }
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_sampler_same_decision(
    sharpness: f64,
    pending_sharpness: f64,
    pending_since: f64,
    now: f64,
    has_detail: u32,
) -> u32 {
    let (replace, flush) = scan::sampler_same_frame_decision(
        sharpness,
        pending_sharpness,
        pending_since,
        now,
        has_detail != 0,
    );
    u32::from(replace) | (u32::from(flush) << 1)
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_sampler_candidate(mode: u32, has_previous: u32, has_detail: u32) -> i32 {
    let Some(mode) = ScanMode::from_u32(mode) else {
        return -1;
    };
    U8_IN.with_borrow(|grid| {
        U8_IN_B.with_borrow(|prev| {
            let previous = (has_previous != 0).then_some(prev.as_slice());
            let Some(cand) =
                scan::sampler_evaluate_candidate(grid, previous, mode, has_detail != 0)
            else {
                return 0;
            };
            I32_OUT.with_borrow_mut(|out| {
                out.clear();
                out.extend_from_slice(&[
                    i32::from(cand.overlaps),
                    i32::from(cand.keyframe),
                    i32::from(cand.flush_now),
                    cand.delay_ms,
                ]);
            });
            F64_OUT.with_borrow_mut(|out| {
                out.clear();
                out.push(cand.sharpness);
            });
            1
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_hd_detail_sharpness() -> f64 {
    U8_IN
        .with_borrow(|patches| U8_IN_B.with_borrow(|grid| scan::hd_detail_sharpness(patches, grid)))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_is_valid_track_size(width: f64, height: f64) -> u32 {
    u32::from(scan::is_valid_track_frame_size(width, height))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_capture_size(width: f64, height: f64, hd: u32) -> u32 {
    let Some((w, h)) = scan::scan_capture_size(width, height, hd != 0) else {
        return 0;
    };
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[w, h]);
    });
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_overlap_applicable(
    a_width: f64,
    a_height: f64,
    b_width: f64,
    b_height: f64,
    mode: u32,
) -> i32 {
    let Some(mode) = ScanMode::from_u32(mode) else {
        return -1;
    };
    i32::from(scan::overlap_applicable(
        a_width, a_height, b_width, b_height, mode,
    ))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_overlap_rows(
    has_a: u32,
    a_width: f64,
    a_height: f64,
    b_width: f64,
    b_height: f64,
    mode: u32,
) -> f64 {
    let Some(mode) = ScanMode::from_u32(mode) else {
        return f64::NAN;
    };
    U8_IN.with_borrow(|b_grid| {
        U8_IN_B.with_borrow(|a_grid| {
            let a = (has_a != 0).then_some(a_grid.as_slice());
            scan::overlap_rows(a, a_width, a_height, b_grid, b_width, b_height, mode)
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_format_filename(index: i32) -> usize {
    U8_IN.with_borrow(|mime_bytes| {
        let mime = std::str::from_utf8(mime_bytes).unwrap_or("");
        let name = scan::scan_filename(mime, index).into_bytes();
        let len = name.len();
        U8_OUT.with_borrow_mut(|out| {
            *out = name;
        });
        len
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_should_prepare_crop(width: f64, height: f64, has_region: u32) -> u32 {
    u32::from(scan::should_prepare_crop(width, height, has_region != 0))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_validate_manual_overlap(
    mode: u32,
    img_w: f64,
    img_h: f64,
    has_next: u32,
    next_w: f64,
    next_h: f64,
    has_requested: u32,
    requested: f64,
) -> f64 {
    let Some(mode) = ScanMode::from_u32(mode) else {
        return f64::NAN;
    };
    match scan::validate_manual_overlap(
        mode,
        img_w,
        img_h,
        has_next != 0,
        next_w,
        next_h,
        has_requested != 0,
        requested,
    ) {
        Some(v) => v as f64,
        None => -1.0,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_plan_frame_strip(
    used: usize,
    top: usize,
    img_height: usize,
    overlap: usize,
    connected: u32,
) -> i32 {
    U8_IN.with_borrow(|rows| {
        F32_OUT.with_borrow_mut(|costs| {
            F32_IN.with_borrow(|in_costs| {
                costs.clear();
                costs.extend_from_slice(in_costs);
            });
            let Ok(plan) = scan::plan_frame_strip_ops(
                costs,
                used,
                rows,
                top,
                img_height,
                overlap,
                connected != 0,
            ) else {
                return -1;
            };
            I32_OUT.with_borrow_mut(|out| {
                out.clear();
                out.push(plan.next_used as i32);
                out.push(plan.next_top as i32);
                out.push(plan.ops.len() as i32);
                for op in plan.ops {
                    match op {
                        StripOp::Copy {
                            src_y,
                            dst_y,
                            rows: count,
                        } => out.extend_from_slice(&[0, src_y as i32, dst_y as i32, count as i32]),
                        StripOp::Emit { count, remaining } => {
                            out.extend_from_slice(&[1, count as i32, remaining as i32, 0]);
                        }
                    }
                }
                out.len() as i32
            })
        })
    })
}

// ---- Scan Video Extraction ----

#[unsafe(no_mangle)]
pub extern "C" fn scan_video_validate_import(slots: f64, bytes: f64, file_size: f64) -> u32 {
    U8_IN.with_borrow(|type_bytes| {
        U8_IN_B.with_borrow(|name_bytes| {
            let file_type = std::str::from_utf8(type_bytes).unwrap_or("");
            let file_name = std::str::from_utf8(name_bytes).unwrap_or("");
            match scan::validate_video_import(slots, bytes, file_size, file_type, file_name) {
                VideoImportCheck::Ok { cache_limit } => {
                    F64_OUT.with_borrow_mut(|out| {
                        out.clear();
                        out.push(cache_limit);
                    });
                    0
                }
                VideoImportCheck::Limit => 1,
                VideoImportCheck::Unsupported => 2,
                VideoImportCheck::TooLarge => 3,
            }
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_video_valid_size(width: f64, height: f64) -> u32 {
    u32::from(scan::is_valid_video_size(width, height))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_video_plan_schedule(duration: f64) -> u32 {
    match scan::plan_video_schedule(duration) {
        VideoScheduleResult::Ok {
            intervals,
            inset,
            end,
        } => {
            I32_OUT.with_borrow_mut(|out| {
                out.clear();
                out.push(intervals as i32);
            });
            F64_OUT.with_borrow_mut(|out| {
                out.clear();
                out.extend_from_slice(&[inset, end]);
            });
            0
        }
        VideoScheduleResult::Unsupported => 1,
        VideoScheduleResult::TooLong => 2,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_video_sample_step(
    index: usize,
    intervals: usize,
    inset: f64,
    end: f64,
    ready_state: i32,
    current_time: f64,
) -> i32 {
    let Some(step) =
        scan::video_sample_step(index, intervals, inset, end, ready_state, current_time)
    else {
        return -1;
    };
    I32_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[step.percent, i32::from(step.seek_time.is_some())]);
    });
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.push(step.seek_time.unwrap_or(0.0));
    });
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_video_can_cache_preview(
    has_region: u32,
    cached: f64,
    remaining: f64,
    cache_limit: f64,
) -> u32 {
    u32::from(scan::video_can_cache_preview(
        has_region != 0,
        cached,
        remaining,
        cache_limit,
    ))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_video_should_keep_preview(
    cached: f64,
    page_size: f64,
    remaining: f64,
    cache_limit: f64,
) -> u32 {
    u32::from(scan::video_should_keep_preview(
        cached,
        page_size,
        remaining,
        cache_limit,
    ))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_video_evict_preview_cache(
    cached: f64,
    remaining: f64,
    count: usize,
) -> usize {
    F64_IN.with_borrow(|sizes| {
        let slice = sizes.get(..count).unwrap_or(sizes);
        let (next_cached, evicted) = scan::video_evict_preview_cache(cached, remaining, slice);
        let evicted_len = evicted.len();
        F64_OUT.with_borrow_mut(|out| {
            out.clear();
            out.push(next_cached);
        });
        I32_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend(evicted.into_iter().map(|idx| idx as i32));
        });
        evicted_len
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_video_frame_transition(
    has_pending: u32,
    pending_stable: u32,
    pending_overlap: usize,
    mode: u32,
) -> i32 {
    let Some(mode) = ScanMode::from_u32(mode) else {
        return -1;
    };
    U8_IN.with_borrow(|grid| {
        U8_IN_B.with_borrow(|pending_grid| {
            let pending = (has_pending != 0).then_some(pending_grid.as_slice());
            match scan::video_frame_transition(
                grid,
                pending,
                pending_stable != 0,
                pending_overlap,
                mode,
            ) {
                VideoFrameTransition::SkipEmpty => 0,
                VideoFrameTransition::NoPending => 1,
                VideoFrameTransition::RepeatPending => 2,
                VideoFrameTransition::SavePending => 3,
                VideoFrameTransition::DropPending { fast: false } => 4,
                VideoFrameTransition::DropPending { fast: true } => 5,
            }
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_video_frame_candidate(
    has_previous: u32,
    has_pending: u32,
    pending_overlap: usize,
    mode: u32,
) -> i32 {
    let Some(mode) = ScanMode::from_u32(mode) else {
        return -1;
    };
    U8_IN.with_borrow(|grid| {
        U8_IN_B.with_borrow(|previous_grid| {
            let previous = (has_previous != 0).then_some(previous_grid.as_slice());
            let Some(cand) = scan::video_frame_candidate(
                grid,
                previous,
                has_pending != 0,
                pending_overlap,
                mode,
            ) else {
                return 0;
            };
            I32_OUT.with_borrow_mut(|out| {
                out.clear();
                out.push(cand.overlap as i32);
            });
            F64_OUT.with_borrow_mut(|out| {
                out.clear();
                out.push(cand.base_sharpness);
            });
            1
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_video_frame_accept(
    base_sharpness: f64,
    has_patches: u32,
    has_pending: u32,
    pending_sharpness: f64,
) -> u32 {
    U8_IN.with_borrow(|patch_buf| {
        let patches = (has_patches != 0).then_some(patch_buf.as_slice());
        let res =
            scan::video_frame_accept(base_sharpness, patches, has_pending != 0, pending_sharpness);
        F64_OUT.with_borrow_mut(|out| {
            out.clear();
            out.push(res.sharpness);
        });
        u32::from(res.replace)
    })
}

// ---- Live Tab Frame Trim ----

#[unsafe(no_mangle)]
pub extern "C" fn scan_live_trim_rect(bitmap_width: f64, bitmap_height: f64, rows: f64) -> u32 {
    let Some(rect) = scan::trim_live_frame_rect(bitmap_width, bitmap_height, rows) else {
        return 0;
    };
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[rect.crop_y, rect.width, rect.height]);
    });
    1
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        reader_f32_input, reader_f64_output, reader_i32_output, reader_u8_input, reader_u8_output,
    };

    #[test]
    fn wasm_scan_exports_reject_invalid_inputs_and_format_filenames() {
        assert_eq!(scan_sampler_pending(99, 0, 0.0, 0.0, 0, 0, 0.0, 0), -1);
        assert_eq!(scan_sampler_candidate(99, 0, 0), -1);
        assert_eq!(scan_overlap_applicable(100.0, 100.0, 100.0, 100.0, 99), -1);
        assert!(scan_overlap_rows(0, 100.0, 100.0, 100.0, 100.0, 99).is_nan());
        assert!(scan_validate_manual_overlap(99, 100.0, 100.0, 1, 100.0, 100.0, 1, 10.0).is_nan());
        assert_eq!(scan_video_frame_transition(0, 0, 0, 99), -1);
        assert_eq!(scan_video_frame_candidate(0, 0, 0, 99), -1);
        assert_eq!(scan_video_sample_step(0, 0, 0.001, 1.0, 2, 0.0), -1);

        let _ = reader_f32_input(10);
        assert_eq!(scan_plan_frame_strip(0, 0, 100, 0, 0), -1);

        let mime = b"image/webp";
        let ptr = reader_u8_input(mime.len());
        unsafe {
            std::ptr::copy_nonoverlapping(mime.as_ptr(), ptr, mime.len());
        }
        let len = scan_format_filename(6);
        let out = unsafe { std::slice::from_raw_parts(reader_u8_output(), len) };
        assert_eq!(out, b"007.webp");

        assert_eq!(scan_live_trim_rect(640.0, 1200.0, 48.0), 1);
        let rect = unsafe { std::slice::from_raw_parts(reader_f64_output(), 3) };
        assert_eq!(rect, &[240.0, 640.0, 960.0]);
        assert_eq!(scan_live_trim_rect(640.0, 1200.0, 240.0), 0);

        assert_eq!(scan_video_plan_schedule(10.0), 0);
        let ints = unsafe { std::slice::from_raw_parts(reader_i32_output(), 1) };
        assert_eq!(ints, &[50]);
    }
}
