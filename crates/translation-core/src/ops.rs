use crate::{
    glossary_extract::{GlossaryEntryInput, extract_glossary_suggestions},
    japanese_evidence::{
        ConfirmedJapaneseOptions, DialogueKind, OcrEvidenceRead, SceneJapaneseOptions,
        confirmed_japanese, confirmed_scene_japanese, confirmed_white_japanese,
        corroborated_japanese_block, corroborated_japanese_phrase, corroborated_outlined_japanese,
        numeric_caption_evidence,
    },
    jvr_manga::{
        JvrPromptOptions, PageSummary, build_jvr_system_prompt, classify_jvr_pronoun_registers,
        clean_jvr_translation_text, detect_jvr_ja_pronoun_cues, detect_jvr_pronoun_drift,
        has_jvr_english_leak, has_jvr_page_repetition_defect, has_jvr_repetition_defect,
        has_jvr_romaji_dialogue_leak, is_jvr_romaji_sfx_leak, lookup_jvr_sfx_hints,
        repair_jvr_translation_text, summarize_jvr_pronoun_lock,
    },
    jvr9_quality::{Jvr9Row, build_jvr9_block_prompt, parse_jvr9_numbered, plan_jvr9},
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum JvrLineRequest {
    Clean {
        text: String,
    },
    Repair {
        text: String,
        #[serde(default)]
        ja_source: String,
    },
    Repetition {
        text: String,
        #[serde(default)]
        ja_source: String,
    },
    English {
        text: String,
    },
    RomajiDialogue {
        text: String,
    },
    RomajiSfx {
        text: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct JvrPageRepetitionReq {
    translations: Vec<(String, String)>,
    source: Vec<(String, String)>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct JvrSourceReq {
    source: Vec<(String, String)>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct JvrSfxHintsReq {
    source: Vec<(String, String)>,
    sfx_keys: Vec<String>,
}

#[derive(Deserialize)]
struct JvrLinesReq {
    lines: Vec<String>,
}

#[derive(Deserialize)]
struct JvrPagesReq {
    pages: Vec<PageSummary>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct JvrDriftReq {
    pages: Vec<PageSummary>,
    translations: Vec<(String, String)>,
    source: Vec<(String, String)>,
    #[serde(default)]
    guide: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum EvidenceRequest {
    Phrase {
        reads: Vec<OcrEvidenceRead>,
    },
    Block {
        reads: Vec<OcrEvidenceRead>,
        score: f64,
    },
    Scene {
        reads: Vec<OcrEvidenceRead>,
        #[serde(flatten)]
        opts: SceneJapaneseOptions,
    },
    Confirmed {
        reads: Vec<OcrEvidenceRead>,
        #[serde(rename = "dialogueKind")]
        dialogue_kind: DialogueKind,
        #[serde(flatten)]
        opts: ConfirmedJapaneseOptions,
    },
    Outlined {
        reads: Vec<OcrEvidenceRead>,
        isolated: OcrEvidenceRead,
        contrast: OcrEvidenceRead,
    },
    White {
        reads: Vec<OcrEvidenceRead>,
    },
    Numeric {
        reads: Vec<OcrEvidenceRead>,
    },
}

#[derive(Deserialize)]
struct Jvr9PlanReq {
    src: Vec<(String, String)>,
    sfx: Vec<String>,
    guide: String,
}

#[derive(Deserialize)]
struct Jvr9BuildPromptReq {
    rows: Vec<Jvr9Row>,
    terms: Vec<(String, String)>,
    directives: Vec<String>,
}

#[derive(Deserialize)]
struct Jvr9ParseReq {
    raw: String,
    keys: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GlossaryExtractReq {
    entries: Vec<GlossaryEntryInput>,
    #[serde(default)]
    existing_glossary: String,
    #[serde(default = "default_glossary_limit")]
    limit: usize,
}

fn default_glossary_limit() -> usize {
    12
}

pub fn dispatch(op: u32, value: &Value) -> Option<Value> {
    match op {
        10 => {
            let req: JvrLineRequest = serde_json::from_value(value.clone()).ok()?;
            match req {
                JvrLineRequest::Clean { text } => {
                    Some(json!({ "text": clean_jvr_translation_text(&text) }))
                }
                JvrLineRequest::Repair { text, ja_source } => {
                    Some(json!({ "text": repair_jvr_translation_text(&text, &ja_source) }))
                }
                JvrLineRequest::Repetition { text, ja_source } => {
                    Some(json!({ "matched": has_jvr_repetition_defect(&text, &ja_source) }))
                }
                JvrLineRequest::English { text } => {
                    Some(json!({ "matched": has_jvr_english_leak(&text) }))
                }
                JvrLineRequest::RomajiDialogue { text } => {
                    Some(json!({ "matched": has_jvr_romaji_dialogue_leak(&text) }))
                }
                JvrLineRequest::RomajiSfx { text } => {
                    Some(json!({ "matched": is_jvr_romaji_sfx_leak(&text) }))
                }
            }
        }
        11 => {
            let req: JvrPageRepetitionReq = serde_json::from_value(value.clone()).ok()?;
            Some(
                json!({ "defect": has_jvr_page_repetition_defect(&req.translations, &req.source) }),
            )
        }
        12 => {
            let req: JvrSourceReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "cues": detect_jvr_ja_pronoun_cues(&req.source) }))
        }
        13 => {
            let req: JvrSfxHintsReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "hints": lookup_jvr_sfx_hints(&req.source, &req.sfx_keys) }))
        }
        14 => {
            let req: JvrLinesReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "registers": classify_jvr_pronoun_registers(&req.lines) }))
        }
        15 => {
            let req: JvrPagesReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "pairs": summarize_jvr_pronoun_lock(&req.pages) }))
        }
        16 => {
            let req: JvrDriftReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({
                "drift": detect_jvr_pronoun_drift(&req.pages, &req.translations, &req.source, req.guide.as_deref())
            }))
        }
        17 => {
            let req: JvrPromptOptions = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "prompt": build_jvr_system_prompt(&req) }))
        }
        18 => {
            let req: EvidenceRequest = serde_json::from_value(value.clone()).ok()?;
            let confirmed = match req {
                EvidenceRequest::Phrase { reads } => corroborated_japanese_phrase(&reads),
                EvidenceRequest::Block { reads, score } => {
                    corroborated_japanese_block(&reads, score)
                }
                EvidenceRequest::Scene { reads, opts } => confirmed_scene_japanese(&reads, opts),
                EvidenceRequest::Confirmed {
                    reads,
                    dialogue_kind,
                    opts,
                } => confirmed_japanese(&reads, dialogue_kind, opts),
                EvidenceRequest::Outlined {
                    reads,
                    isolated,
                    contrast,
                } => corroborated_outlined_japanese(&reads, &isolated, &contrast),
                EvidenceRequest::White { reads } => confirmed_white_japanese(&reads),
                EvidenceRequest::Numeric { reads } => numeric_caption_evidence(&reads),
            };
            Some(json!({ "confirmed": confirmed }))
        }
        19 => {
            let req: Jvr9PlanReq = serde_json::from_value(value.clone()).ok()?;
            match plan_jvr9(&req.src, &req.sfx, &req.guide) {
                Ok(plan) => Some(json!({
                    "ok": true,
                    "systemPrompt": plan.system_prompt,
                    "fastSystemPrompt": plan.fast_system_prompt,
                    "rows": plan.rows,
                    "terms": plan.terms,
                    "directives": plan.directives,
                    "batches": plan.batches,
                })),
                Err(error) => Some(json!({ "ok": false, "error": error })),
            }
        }
        20 => {
            let req: Jvr9BuildPromptReq = serde_json::from_value(value.clone()).ok()?;
            match build_jvr9_block_prompt(&req.rows, &req.terms, &req.directives) {
                Ok(prompt) => Some(json!({ "ok": true, "prompt": prompt })),
                Err(error) => Some(json!({ "ok": false, "error": error })),
            }
        }
        21 => {
            let req: Jvr9ParseReq = serde_json::from_value(value.clone()).ok()?;
            let lines = parse_jvr9_numbered(&req.raw, &req.keys).map(|pairs| {
                let mut map = Map::with_capacity(pairs.len());
                for (k, v) in pairs {
                    map.insert(k, Value::String(v));
                }
                Value::Object(map)
            });
            Some(json!({ "lines": lines }))
        }
        22 => {
            let req: GlossaryExtractReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({
                "suggestions": extract_glossary_suggestions(&req.entries, &req.existing_glossary, req.limit)
            }))
        }
        _ => None,
    }
}
