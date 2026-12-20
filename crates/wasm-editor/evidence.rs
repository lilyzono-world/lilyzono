//! WASM bindings for `lilyzono_pipeline::evidence`.
//!
//! Texts are concatenated into `prepare_evidence_text` as UTF-8 bytes, and
//! each reading's `[byte_len, confidence]` pair goes into
//! `prepare_evidence_reads`.

use lilyzono_pipeline::evidence::{self, ConfirmOptions, Read, SceneOptions, TextKind};
use std::cell::RefCell;

#[derive(Default)]
struct State {
    text: Vec<u8>,
    meta: Vec<f64>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

fn decode_reads(state: &State) -> Vec<(String, f64)> {
    let mut out = Vec::with_capacity(state.meta.len() / 2);
    let mut offset = 0usize;
    for pair in state.meta.chunks_exact(2) {
        let len = if pair[0] >= 0.0 { pair[0] as usize } else { 0 };
        let end = offset.saturating_add(len).min(state.text.len());
        let slice = if offset <= end {
            &state.text[offset..end]
        } else {
            &[]
        };
        out.push((String::from_utf8_lossy(slice).into_owned(), pair[1]));
        offset = end;
    }
    out
}

fn with_reads<T>(run: impl FnOnce(&[Read<'_>]) -> T) -> T {
    STATE.with_borrow(|s| {
        let owned = decode_reads(s);
        let borrowed: Vec<Read<'_>> = owned
            .iter()
            .map(|(text, confidence)| Read::new(text, *confidence))
            .collect();
        run(&borrowed)
    })
}

fn text_kind(code: u32) -> TextKind {
    match code {
        0 => TextKind::Dialogue,
        1 => TextKind::FreeText,
        _ => TextKind::Other,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_evidence_text(len: usize) -> *mut u8 {
    STATE.with_borrow_mut(|s| {
        s.text.clear();
        s.text.resize(len, 0);
        s.text.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_evidence_reads(count: usize) -> *mut f64 {
    STATE.with_borrow_mut(|s| {
        s.meta.clear();
        s.meta.resize(count.saturating_mul(2), 0.0);
        s.meta.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn corroborated_japanese_phrase() -> bool {
    with_reads(evidence::corroborated_japanese_phrase)
}

#[unsafe(no_mangle)]
pub extern "C" fn corroborated_japanese_block(score: f64) -> bool {
    with_reads(|reads| evidence::corroborated_japanese_block(reads, score))
}

#[unsafe(no_mangle)]
pub extern "C" fn confirmed_scene_japanese(
    japanese_page: bool,
    support: f64,
    matched: bool,
    isolated_effect: bool,
    sfx: bool,
) -> bool {
    with_reads(|reads| {
        evidence::confirmed_scene_japanese(
            reads,
            SceneOptions {
                japanese_page,
                support,
                matched,
                isolated_effect,
                sfx,
            },
        )
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn confirmed_japanese(
    kind: u32,
    separated: bool,
    japanese_page: bool,
    detected: bool,
    in_balloon: bool,
) -> bool {
    with_reads(|reads| {
        evidence::confirmed_japanese(
            reads,
            text_kind(kind),
            ConfirmOptions {
                separated,
                japanese_page,
                detected,
                in_balloon,
            },
        )
    })
}

/// Expects the white-ink readings and last the manga reader's.
#[unsafe(no_mangle)]
pub extern "C" fn confirmed_white_reading(japanese_page: bool, matched: bool, sfx: bool) -> bool {
    with_reads(|reads| {
        reads.split_last().is_some_and(|(&manga, negative)| {
            let opts = SceneOptions {
                japanese_page,
                matched,
                sfx,
                ..SceneOptions::default()
            };
            evidence::confirmed_white_reading(negative, manga, opts)
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn latin_readings() -> bool {
    with_reads(evidence::latin_readings)
}

/// Expects `[...reads, isolated, contrast]` in the prepared readings buffer.
#[unsafe(no_mangle)]
pub extern "C" fn corroborated_outlined_japanese() -> bool {
    with_reads(|all| {
        let Some((&contrast, rest)) = all.split_last() else {
            return false;
        };
        let Some((&isolated, reads)) = rest.split_last() else {
            return false;
        };
        evidence::corroborated_outlined_japanese(reads, isolated, contrast)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn confirmed_white_japanese() -> bool {
    with_reads(evidence::confirmed_white_japanese)
}

#[unsafe(no_mangle)]
pub extern "C" fn numeric_caption_evidence() -> bool {
    with_reads(evidence::numeric_caption_evidence)
}
