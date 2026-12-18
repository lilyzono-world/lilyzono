#![allow(clippy::too_many_arguments)]

use lilyzono_reader::{
    archive, backup,
    bubble_geometry::{self, BubbleImageRect, BubblePoint, BubbleTapRegionRequest, RawBox},
    enhance::{self, HeaderError, RecoverySettings},
    fit::{self, PageCrop},
    layer_pixels,
    library_collection::{self, LibraryCacheIndexData, LocalShelfPreference},
    live_tab::{self, LiveTabCropRegion},
    personal_collection::{self, PersonalLabel},
    qr,
    queue_cost::{self, QueueSettings},
    queue_state, scan_matcher, scan_seams, search_intel,
    video_crop::{self, Insets},
};
use std::cell::RefCell;
use std::collections::HashMap;

thread_local! {
    static JSON: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static U8_IN: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static U8_IN_B: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static U8_OUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static I32_IN: RefCell<Vec<i32>> = const { RefCell::new(Vec::new()) };
    static I32_OUT: RefCell<Vec<i32>> = const { RefCell::new(Vec::new()) };
    static F32_IN: RefCell<Vec<f32>> = const { RefCell::new(Vec::new()) };
    static F32_OUT: RefCell<Vec<f32>> = const { RefCell::new(Vec::new()) };
    static F64_IN: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
    static F64_OUT: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_abi_version() -> u32 {
    lilyzono_reader::ABI_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_u8_input(len: usize) -> *mut u8 {
    U8_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_u8_input_b(len: usize) -> *mut u8 {
    U8_IN_B.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_u8_output() -> *const u8 {
    U8_OUT.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_i32_input(len: usize) -> *mut i32 {
    I32_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_i32_output() -> *const i32 {
    I32_OUT.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_f32_input(len: usize) -> *mut f32 {
    F32_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0.0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_f32_output() -> *const f32 {
    F32_OUT.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_f64_input(len: usize) -> *mut f64 {
    F64_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0.0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_f64_output() -> *const f64 {
    F64_OUT.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_json(len: usize) -> *mut u8 {
    JSON.with_borrow_mut(|buffer| {
        buffer.resize(len, 0);
        buffer.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn json_pointer() -> *const u8 {
    JSON.with_borrow(|buffer| buffer.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_json(operation: u32) -> usize {
    JSON.with_borrow_mut(|buffer| {
        let result: Option<serde_json::Value> = serde_json::from_slice::<serde_json::Value>(buffer)
            .ok()
            .and_then(|value| match operation {
                1 => {
                    let req: BubbleTapRegionRequest = serde_json::from_value(value).ok()?;
                    let hit =
                        bubble_geometry::bubble_tap_region(req.around, req.point, &req.regions);
                    serde_json::to_value(hit).ok()
                }
                2 => {
                    let s = value.as_str()?;
                    serde_json::to_value(search_intel::normalize_search_text(s)).ok()
                }
                3 => {
                    let query = value.get("query")?.as_str()?;
                    let limit = value.get("limit").and_then(|v| v.as_u64()).unwrap_or(6) as usize;
                    serde_json::to_value(search_intel::resolve_local_title_suggestions(
                        query, limit,
                    ))
                    .ok()
                }
                4 => {
                    let s = value.as_str()?;
                    serde_json::to_value(search_intel::suggest_corrected_query(s)).ok()
                }
                5 => {
                    let s = value.as_str()?;
                    serde_json::to_value(search_intel::build_relaxed_search_terms(s)).ok()
                }
                6 => {
                    let a = value.get("a")?.as_str()?;
                    let b = value.get("b")?.as_str()?;
                    serde_json::to_value(search_intel::damerau_levenshtein(a, b)).ok()
                }
                7 => {
                    let raw = value.as_str()?;
                    serde_json::to_value(live_tab::parse_saved_live_crop(raw)).ok()
                }
                8 => {
                    let sfx_mode = value.get("sfxMode").and_then(|v| v.as_str()).unwrap_or("");
                    let regions = value.get("regions")?.as_array()?;
                    let keep: Vec<bool> = regions
                        .iter()
                        .map(|item| {
                            let kind = item.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                            if kind != "dialogue" {
                                return sfx_mode == "remove";
                            }
                            let Some(source) = item
                                .get("source")
                                .and_then(|s| serde_json::from_value::<RawBox>(s.clone()).ok())
                            else {
                                return true;
                            };
                            let balloon = item
                                .get("balloon")
                                .and_then(|b| serde_json::from_value::<RawBox>(b.clone()).ok());
                            !live_tab::is_clipped_live_dialogue(source, balloon)
                        })
                        .collect();
                    serde_json::to_value(keep).ok()
                }
                9 => serde_json::to_value(queue_cost::normalize_pricing(&value)).ok(),
                10 => {
                    let pages = value.get("pages")?.as_f64()?;
                    let pricing = value.get("pricing")?;
                    serde_json::to_value(queue_cost::estimate_cost(pages, pricing)).ok()
                }
                11 => {
                    let settings: QueueSettings =
                        serde_json::from_value(value.get("settings")?.clone()).ok()?;
                    let chapters = value.get("chapters")?.as_f64()?;
                    let pages = value.get("pages")?.as_f64()?;
                    serde_json::to_value(queue_cost::validate_approval_counts(
                        &settings, chapters, pages,
                    ))
                    .ok()
                }
                12 => {
                    let manga = value.get("manga")?.as_str()?;
                    let chapter = value.get("chapter")?.as_str()?;
                    serde_json::to_value(queue_state::chapter_id(manga, chapter)).ok()
                }
                13 => serde_json::to_value(queue_state::queueable(&value)).ok(),
                14 => {
                    let raw = value.as_str();
                    serde_json::to_value(queue_state::restore_queue(raw)).ok()
                }
                15 => {
                    let sources = value.get("sources")?.as_array()?;
                    let page_keys = value.get("pageKeys")?.as_array()?;
                    serde_json::to_value(library_collection::index_library_cache(
                        sources, page_keys,
                    ))
                    .ok()
                }
                16 => {
                    let history = value.get("history")?.as_array()?;
                    let follows = value.get("follows")?.as_array()?;
                    let preferences: Vec<LocalShelfPreference> = value
                        .get("preferences")
                        .and_then(|v| serde_json::from_value(v.clone()).ok())
                        .unwrap_or_default();
                    let cache: Option<LibraryCacheIndexData> = value
                        .get("cache")
                        .and_then(|v| serde_json::from_value(v.clone()).ok());
                    serde_json::to_value(library_collection::collect_library_series(
                        history,
                        follows,
                        &preferences,
                        cache.as_ref(),
                    ))
                    .ok()
                }
                17 => {
                    let series = value.get("series")?;
                    let shelf = value.get("shelf")?.as_str()?;
                    let now = value.get("now")?.as_f64()?;
                    serde_json::to_value(library_collection::in_library_shelf(series, shelf, now))
                        .ok()
                }
                18 => {
                    let series = value.get("series")?;
                    let query = value.get("query")?.as_str()?;
                    serde_json::to_value(library_collection::matches_library_search(series, query))
                        .ok()
                }
                19 => {
                    let s = value.as_str()?;
                    serde_json::to_value(personal_collection::valid_id(s)).ok()
                }
                20 => {
                    let s = value.as_str()?;
                    serde_json::to_value(personal_collection::clean_label(s)).ok()
                }
                21 => {
                    let s = value.as_str()?;
                    serde_json::to_value(personal_collection::chapter_number(s)).ok()
                }
                22 => {
                    let map: HashMap<String, PersonalLabel> =
                        personal_collection::parse_labels(value.as_str())
                            .into_iter()
                            .collect();
                    serde_json::to_value(map).ok()
                }
                23 => {
                    let s = value.as_str()?;
                    serde_json::to_value(personal_collection::series_key(s)).ok()
                }
                24 => {
                    let s = value.as_str()?;
                    serde_json::to_value(personal_collection::search_key(s)).ok()
                }
                25 => {
                    let records = value.get("records")?.as_array()?;
                    let labels: HashMap<String, PersonalLabel> = value
                        .get("labels")
                        .and_then(|v| serde_json::from_value(v.clone()).ok())
                        .unwrap_or_default();
                    serde_json::to_value(personal_collection::collect_personal(records, &labels))
                        .ok()
                }
                26 => {
                    let orders: Vec<Option<f64>> = serde_json::from_value(value).ok()?;
                    serde_json::to_value(personal_collection::next_number(&orders)).ok()
                }
                27 => {
                    let s = value.as_str()?;
                    serde_json::to_value(personal_collection::inferred_number(s)).ok()
                }
                28 => {
                    let records = value.get("records")?.as_array()?;
                    let now = value.get("now")?.as_f64()?;
                    serde_json::to_value(backup::build_backup_history(records, now)).ok()
                }
                29 => {
                    let raw = value.get("raw")?.as_str()?;
                    let now = value.get("now")?.as_f64()?;
                    serde_json::to_value(backup::parse_backup_payload(raw, now)).ok()
                }
                30 => {
                    let number = value.get("number")?.as_u64()? as usize;
                    let filename = value.get("filename")?.as_str()?;
                    serde_json::to_value(archive::validate_archive_filename(number, filename)).ok()
                }
                _ => None,
            });
        if let Some(value) = result {
            buffer.clear();
            serde_json::to_writer(&mut *buffer, &value).expect("write into vector");
            buffer.len()
        } else {
            0
        }
    })
}

// ---- QR ----

#[unsafe(no_mangle)]
pub extern "C" fn qr_encode() -> usize {
    U8_IN.with_borrow(|input| {
        let Some(matrix) = qr::encode_qr_matrix(input) else {
            return 0;
        };
        let size = matrix.size;
        U8_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend(matrix.modules.into_iter().map(u8::from));
        });
        size
    })
}

// ---- Page Fit & Video Crop ----

#[unsafe(no_mangle)]
pub extern "C" fn page_crop_detect(w: usize, h: usize) -> u32 {
    U8_IN.with_borrow(|input| {
        let Some(crop) = fit::detect_page_crop(input, w, h) else {
            return 0;
        };
        I32_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&[
                crop.x as i32,
                crop.y as i32,
                crop.width as i32,
                crop.height as i32,
            ]);
        });
        1
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn video_crop_measure(w: usize, h: usize) -> *const i32 {
    U8_IN.with_borrow(|input| {
        let edges = video_crop::measure_video_frame(input, w, h);
        I32_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&[edges.left, edges.top, edges.right, edges.bottom]);
            out.as_ptr()
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn video_crop_vote(count: usize) -> u32 {
    I32_IN.with_borrow(|input| {
        if input.len() < count * 4 {
            return 0;
        }
        let samples: Vec<Insets> = input[..count * 4]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|&[left, top, right, bottom]| Insets {
                left,
                top,
                right,
                bottom,
            })
            .collect();
        let Some(region) = video_crop::vote_video_crop(&samples) else {
            return 0;
        };
        I32_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&[region.left, region.top, region.right, region.bottom]);
        });
        1
    })
}

// ---- Reader Enhance ----

#[unsafe(no_mangle)]
pub extern "C" fn enhance_fits(w: f64, h: f64, scale: f64) -> u32 {
    u32::from(enhance::fits_recovery(w, h, scale))
}

#[unsafe(no_mangle)]
pub extern "C" fn enhance_check_header(total_size: usize) -> u32 {
    U8_IN.with_borrow(
        |input| match enhance::check_recovery_header(input, total_size) {
            Ok(()) => 0,
            Err(HeaderError::Range) => 1,
            Err(HeaderError::InvalidImage) => 2,
            Err(HeaderError::UnsupportedHeader) => 3,
        },
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn enhance_strips(w: usize, h: usize, scale: u32) -> usize {
    let Some(strips) = enhance::recovery_strips(w, h, scale) else {
        return 0;
    };
    let count = strips.len();
    I32_OUT.with_borrow_mut(|out| {
        out.clear();
        for s in strips {
            out.extend_from_slice(&[
                s.start as i32,
                s.height as i32,
                s.skip as i32,
                s.rows as i32,
            ]);
        }
    });
    count
}

#[unsafe(no_mangle)]
pub extern "C" fn enhance_recover(
    w: usize,
    h: usize,
    scale: u32,
    denoise: u32,
    sharpen: u32,
    tones: u32,
) -> usize {
    U8_IN.with_borrow(|input| {
        let opts = RecoverySettings {
            scale,
            denoise: denoise != 0,
            sharpen: sharpen != 0,
            tones: tones != 0,
        };
        let Some(result) = enhance::recover_strip(input, w, h, opts) else {
            return 0;
        };
        let len = result.len();
        U8_OUT.with_borrow_mut(|out| *out = result);
        len
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn enhance_predict() -> *const f32 {
    F32_IN.with_borrow(|input| {
        let mut patch = [0.0f32; 8];
        if input.len() >= 8 {
            patch.copy_from_slice(&input[..8]);
        }
        let pred = enhance::predict_subpixels(&patch);
        F32_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&pred);
            out.as_ptr()
        })
    })
}

// ---- Chapter Scan Matcher & Seams ----

#[unsafe(no_mangle)]
pub extern "C" fn scan_is_empty() -> u32 {
    U8_IN.with_borrow(|a| u32::from(scan_matcher::is_empty_scan(a)))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_same() -> u32 {
    U8_IN.with_borrow(|a| U8_IN_B.with_borrow(|b| u32::from(scan_matcher::same_scan(a, b))))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_sharpness() -> f64 {
    U8_IN.with_borrow(|a| scan_matcher::scan_sharpness(a))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_overlap() -> usize {
    U8_IN.with_borrow(|a| U8_IN_B.with_borrow(|b| scan_matcher::scan_overlap(a, b)))
}

#[unsafe(no_mangle)]
pub extern "C" fn seam_precise_overlap(estimate: usize) -> usize {
    U8_IN.with_borrow(|a| U8_IN_B.with_borrow(|b| scan_seams::precise_overlap(a, b, estimate)))
}

#[unsafe(no_mangle)]
pub extern "C" fn seam_row_costs() -> usize {
    U8_IN.with_borrow(|rows| {
        let costs = scan_seams::row_costs(rows);
        let len = costs.len();
        F32_OUT.with_borrow_mut(|out| *out = costs);
        len
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn seam_strip_break() -> usize {
    F32_IN.with_borrow(|cost| scan_seams::strip_break(cost))
}

// ---- Bubble Geometry ----

#[unsafe(no_mangle)]
pub extern "C" fn bubble_image_rect_calc(
    bl: f64,
    bt: f64,
    bw: f64,
    bh: f64,
    nw: f64,
    nh: f64,
) -> u32 {
    let Some(rect) = bubble_geometry::bubble_image_rect(bl, bt, bw, bh, nw, nh) else {
        return 0;
    };
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[rect.left, rect.top, rect.width, rect.height]);
    });
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn bubble_point_calc(
    rl: f64,
    rt: f64,
    rw: f64,
    rh: f64,
    x: f64,
    y: f64,
    clamp: u32,
) -> u32 {
    let rect = BubbleImageRect {
        left: rl,
        top: rt,
        width: rw,
        height: rh,
    };
    let Some(pt) = bubble_geometry::bubble_point(rect, x, y, clamp != 0) else {
        return 0;
    };
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[pt.x, pt.y]);
    });
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn bubble_rect_between_calc(ax: f64, ay: f64, bx: f64, by: f64) -> *const f64 {
    let r = bubble_geometry::bubble_rect_between(
        BubblePoint { x: ax, y: ay },
        BubblePoint { x: bx, y: by },
    );
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[r.left, r.top, r.right, r.bottom]);
        out.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn bubble_tap_window_calc(px: f64, py: f64, rw: f64, rh: f64) -> *const f64 {
    let r = bubble_geometry::bubble_tap_window(
        BubblePoint { x: px, y: py },
        BubbleImageRect {
            left: 0.0,
            top: 0.0,
            width: rw,
            height: rh,
        },
    );
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[r.left, r.top, r.right, r.bottom]);
        out.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn bubble_is_crop(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    width: f64,
    height: f64,
) -> u32 {
    u32::from(bubble_geometry::is_bubble_crop(
        RawBox {
            left,
            top,
            right,
            bottom,
        },
        width,
        height,
    ))
}

// ---- Layer Pixels ----

#[unsafe(no_mangle)]
pub extern "C" fn layer_placement_calc(
    angle: f64,
    width: f64,
    height: f64,
    ink_w: f64,
    ink_h: f64,
    left: f64,
    top: f64,
) -> *const f64 {
    let m = layer_pixels::layer_placement_matrix(angle, width, height, ink_w, ink_h, left, top);
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&m);
        out.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn layer_bounds_calc(
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
    ink_w: f64,
    ink_h: f64,
    page_w: f64,
    page_h: f64,
) -> *const f64 {
    let bounds =
        layer_pixels::layer_transformed_bounds([a, b, c, d, e, f], ink_w, ink_h, page_w, page_h);
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&bounds);
        out.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn layer_type_matrix_calc(orig_left: f64, orig_top: f64) -> *const f64 {
    F64_IN.with_borrow(|input| {
        let mut t = [0.0f64; 6];
        let mut old = [0.0f64; 6];
        if input.len() >= 12 {
            t.copy_from_slice(&input[..6]);
            old.copy_from_slice(&input[6..12]);
        }
        let m = layer_pixels::layer_type_matrix(t, orig_left, orig_top, old);
        F64_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&m);
            out.as_ptr()
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn layer_font_size(height: f64, has_text: u32) -> f64 {
    if has_text == 0 {
        return layer_pixels::layer_default_font_size(height, None);
    }
    U8_IN.with_borrow(|buf| {
        let text = std::str::from_utf8(buf).ok();
        layer_pixels::layer_default_font_size(height, text)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn layer_hex_rgb() -> u32 {
    U8_IN.with_borrow(|buf| {
        let s = std::str::from_utf8(buf).unwrap_or("");
        let [r, g, b] = layer_pixels::parse_hex_rgb(s);
        ((r as u32) << 16) | ((g as u32) << 8) | (b as u32)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn layer_paint_segment_bounds(
    fx: f64,
    fy: f64,
    tx: f64,
    ty: f64,
    radius: f64,
    w: f64,
    h: f64,
) -> u32 {
    let Some(b) = layer_pixels::paint_segment_bounds(fx, fy, tx, ty, radius, w, h) else {
        return 0;
    };
    I32_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[b.left as i32, b.top as i32, b.width as i32, b.height as i32]);
    });
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn layer_paint_selection_bounds(w: f64, h: f64) -> u32 {
    F64_IN.with_borrow(|input| {
        let pts: Vec<(f64, f64)> = input
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&[x, y]| (x, y))
            .collect();
        let Some(b) = layer_pixels::paint_selection_bounds(&pts, w, h) else {
            return 0;
        };
        I32_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&[b.left as i32, b.top as i32, b.width as i32, b.height as i32]);
        });
        1
    })
}

// ---- Page Crop Scaling & Live Tab ----

#[unsafe(no_mangle)]
pub extern "C" fn page_crop_scale(
    x: usize,
    y: usize,
    w: usize,
    h: usize,
    src_w: usize,
    src_h: usize,
    sample_w: usize,
    sample_h: usize,
) -> *const i32 {
    let scaled = fit::scale_page_crop(
        PageCrop {
            x,
            y,
            width: w,
            height: h,
        },
        src_w,
        src_h,
        sample_w,
        sample_h,
    );
    I32_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[
            scaled.x as i32,
            scaled.y as i32,
            scaled.width as i32,
            scaled.height as i32,
        ]);
        out.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn live_luma_grid(width: f64, height: f64) -> usize {
    U8_IN.with_borrow(|rgba| {
        let grid = live_tab::compute_luma_grid_from_rgba(rgba, width, height);
        let len = grid.len();
        U8_OUT.with_borrow_mut(|out| {
            *out = grid;
        });
        len
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn live_dhash64(width: usize, height: usize) -> usize {
    U8_IN.with_borrow(|grid| {
        let hex = live_tab::compute_dhash64_from_luma_grid(grid, width, height);
        let bytes = hex.into_bytes();
        let len = bytes.len();
        U8_OUT.with_borrow_mut(|out| {
            *out = bytes;
        });
        len
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn live_hamming64() -> u32 {
    U8_IN.with_borrow(|a| {
        U8_IN_B.with_borrow(|b| {
            let sa = std::str::from_utf8(a).unwrap_or("");
            let sb = std::str::from_utf8(b).unwrap_or("");
            live_tab::hamming_distance_hex64(sa, sb)
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn live_frame_diff(len: usize) -> f64 {
    U8_IN.with_borrow(|a| {
        U8_IN_B.with_borrow(|b| {
            let sa = a.get(..len).unwrap_or(a);
            let sb = b.get(..len).unwrap_or(b);
            live_tab::compute_frame_diff_score(sa, sb)
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn live_is_blank(len: usize) -> u32 {
    U8_IN.with_borrow(|a| {
        let slice = a.get(..len).unwrap_or(a);
        u32::from(live_tab::is_blank_sample_grid(slice))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn live_auto_crop(width: f64, height: f64) -> *const f64 {
    U8_IN.with_borrow(|rgba| {
        let region = live_tab::detect_auto_comic_crop_rect(rgba, width, height);
        F64_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&[region.x, region.y, region.w, region.h]);
            out.as_ptr()
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn live_capture_crop(
    video_w: f64,
    video_h: f64,
    trim_margins: u32,
    has_custom: u32,
    has_auto: u32,
) -> *const i32 {
    F64_IN.with_borrow(|f64_in| {
        let custom = if has_custom != 0 && f64_in.len() >= 4 {
            Some(LiveTabCropRegion {
                x: f64_in[0],
                y: f64_in[1],
                w: f64_in[2],
                h: f64_in[3],
            })
        } else {
            None
        };
        let auto = if has_auto != 0 && f64_in.len() >= 8 {
            Some(LiveTabCropRegion {
                x: f64_in[4],
                y: f64_in[5],
                w: f64_in[6],
                h: f64_in[7],
            })
        } else {
            None
        };
        let r =
            live_tab::compute_capture_crop_rect(video_w, video_h, trim_margins != 0, custom, auto);
        I32_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&[r.sx, r.sy, r.sw, r.sh, r.out_w, r.out_h]);
            out.as_ptr()
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn live_strip_overlap(width: usize) -> usize {
    U8_IN.with_borrow(|prev| {
        U8_IN_B.with_borrow(|next| live_tab::find_live_strip_overlap(prev, next, width))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn live_zoom_step(current: usize, step: isize, wrap: u32, len: usize) -> usize {
    live_tab::step_live_tab_zoom_index(current, step, wrap != 0, len)
}

// ---- Backup Base64URL & Archive Binary Helpers ----

#[unsafe(no_mangle)]
pub extern "C" fn backup_b64url_encode() -> usize {
    U8_IN.with_borrow(|input| {
        let encoded = backup::to_base64url(input).into_bytes();
        let len = encoded.len();
        U8_OUT.with_borrow_mut(|out| {
            *out = encoded;
        });
        len
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn backup_b64url_decode() -> usize {
    U8_IN.with_borrow(|input| {
        let Ok(s) = std::str::from_utf8(input) else {
            return 0;
        };
        let Some(decoded) = backup::from_base64url(s) else {
            return 0;
        };
        let len = decoded.len();
        U8_OUT.with_borrow_mut(|out| {
            *out = decoded;
        });
        len + 1
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn archive_parse_footer(archive_size: f64) -> u32 {
    if !archive_size.is_finite() || archive_size < 0.0 {
        return 0;
    }
    U8_IN.with_borrow(|footer| {
        let Some((count, directory)) = archive::parse_archive_footer(footer, archive_size as u64)
        else {
            return 0;
        };
        F64_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&[count as f64, directory as f64]);
        });
        1
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn archive_parse_header(offset: f64, directory: f64) -> u32 {
    if !offset.is_finite() || offset < 0.0 || !directory.is_finite() || directory < 0.0 {
        return 0;
    }
    U8_IN.with_borrow(|header| {
        let Some((size, name_end, data_start)) =
            archive::parse_archive_local_header(header, offset as u64, directory as u64)
        else {
            return 0;
        };
        F64_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&[size as f64, name_end as f64, data_start as f64]);
        });
        1
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn archive_rebase_tails(count: usize) -> usize {
    U8_IN.with_borrow(|concat| {
        I32_IN.with_borrow(|lens| {
            if lens.len() < count {
                return 0;
            }
            let mut tails = Vec::with_capacity(count);
            let mut cursor = 0usize;
            for &raw_len in &lens[..count] {
                if raw_len < 0 {
                    return 0;
                }
                let len = raw_len as usize;
                let Some(slice) = concat.get(cursor..cursor + len) else {
                    return 0;
                };
                tails.push(slice.to_vec());
                cursor += len;
            }
            let Some(rebased) = archive::rebase_nested_zip_tails(&tails) else {
                return 0;
            };
            let len = rebased.len();
            U8_OUT.with_borrow_mut(|out| {
                *out = rebased;
            });
            len
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_channel_handles_unknown_operation() {
        assert_eq!(reader_abi_version(), 1);
        let input = br#"{}"#;
        let ptr = prepare_json(input.len());
        unsafe {
            std::ptr::copy_nonoverlapping(input.as_ptr(), ptr, input.len());
        }
        assert_eq!(reader_json(u32::MAX), 0);
        assert!(!json_pointer().is_null());
    }
}
