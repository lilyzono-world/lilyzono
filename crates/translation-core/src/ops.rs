use crate::{
    api_key::{
        ChapterOcrPageInput, TranslateApiPromptRequest, VisionPromptRequest, VisionRegionInput,
        build_chapter_pronoun_analysis_prompt, build_translate_api_prompts,
        build_vision_api_prompts, evidenced_metadata, extract_json_object,
        normalize_vision_discovery, normalize_vision_regions,
    },
    glossary_extract::{GlossaryEntryInput, extract_glossary_suggestions},
    jvr_manga::{
        JvrPromptOptions, PageSummary, build_jvr_system_prompt, classify_jvr_pronoun_registers,
        clean_jvr_translation_text, detect_jvr_ja_pronoun_cues, detect_jvr_pronoun_drift,
        has_jvr_english_leak, has_jvr_page_repetition_defect, has_jvr_repetition_defect,
        has_jvr_romaji_dialogue_leak, is_jvr_romaji_sfx_leak, lookup_jvr_sfx_hints,
        repair_jvr_translation_text, summarize_jvr_pronoun_lock,
    },
    jvr9_quality::{Jvr9Row, build_jvr9_block_prompt, parse_jvr9_numbered, plan_jvr9},
    pronoun_memory::{
        ChapterPronounMemory, CharacterProfile, CharacterRelation, NormalizedBox,
        StructuredMemoryUpdate, TranslationTerm, TurnLineInput, append_pronoun_pair_to_guide,
        compute_som_badge_rect, extract_structured_api_lines, extract_structured_memory,
        format_chapter_memory_prompt, merge_chapter_memory, parse_character_profile,
        parse_relation_entry, parse_translation_term, previous_chapter_page_indices,
    },
    series_memory::{format_series_memory_fields, parse_series_memory_fields},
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

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum PronounParseReq {
    Character {
        #[serde(default)]
        raw: Value,
    },
    Relation {
        #[serde(default)]
        raw: Value,
    },
    Term {
        #[serde(default)]
        raw: Value,
    },
    StructuredMemory {
        #[serde(default)]
        raw: Value,
    },
    StructuredApiLines {
        #[serde(default)]
        raw: Value,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PronounMergeReq {
    memory: ChapterPronounMemory,
    #[serde(default)]
    characters: Vec<CharacterProfile>,
    #[serde(default)]
    relations: Vec<CharacterRelation>,
    #[serde(default)]
    lines: Vec<TurnLineInput>,
    #[serde(default)]
    page_index: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PronounPrevPagesReq {
    indices: Vec<Option<usize>>,
    #[serde(default)]
    page_index: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PronounFormatPromptReq {
    #[serde(default)]
    memory: Option<ChapterPronounMemory>,
    #[serde(default = "default_vi_lang")]
    language: String,
    #[serde(default)]
    page_index: Option<usize>,
}

fn default_vi_lang() -> String {
    "vi".to_string()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PronounSomBadgeReq {
    #[serde(rename = "box")]
    norm_box: NormalizedBox,
    width: f64,
    height: f64,
    badge_w: f64,
    badge_h: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PronounAppendGuideReq {
    guide: String,
    char_a: String,
    char_b: String,
    self_pronoun: String,
    other_pronoun: String,
    #[serde(default)]
    two_way: bool,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum SeriesMemoryFieldsReq {
    #[serde(rename_all = "camelCase")]
    Parse {
        register: String,
        learn_from_api: bool,
        characters_text: String,
        relations_text: String,
        terms_text: String,
    },
    Format {
        #[serde(default)]
        characters: Vec<CharacterProfile>,
        #[serde(default)]
        relations: Vec<CharacterRelation>,
        #[serde(default)]
        terms: Vec<TranslationTerm>,
    },
}

#[derive(Deserialize)]
struct ApiExtractJsonReq {
    raw: String,
}

#[derive(Deserialize)]
struct ApiEvidencedMetadataReq {
    metadata: StructuredMemoryUpdate,
    lines: Vec<TurnLineInput>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum ApiNormalizeVisionReq {
    #[serde(rename_all = "camelCase")]
    Regions {
        obj: Map<String, Value>,
        detected_regions: Vec<VisionRegionInput>,
        language: String,
        source_lang: String,
        sfx_keep: bool,
        #[serde(default)]
        guide: Option<String>,
        #[serde(default)]
        pages: Vec<PageSummary>,
    },
    #[serde(rename_all = "camelCase")]
    Discovery {
        obj: Map<String, Value>,
        language: String,
        source_lang: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiChapterPronounReq {
    pages_ocr: Vec<ChapterOcrPageInput>,
    #[serde(default = "default_ja_lang")]
    source_lang: String,
    #[serde(default = "default_vi_lang")]
    language: String,
    #[serde(default)]
    guide: String,
}

fn default_ja_lang() -> String {
    "ja".to_string()
}

pub fn dispatch(op: u32, value: &Value) -> Option<Value> {
    match op {
        20 => {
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
        21 => {
            let req: JvrPageRepetitionReq = serde_json::from_value(value.clone()).ok()?;
            Some(
                json!({ "defect": has_jvr_page_repetition_defect(&req.translations, &req.source) }),
            )
        }
        22 => {
            let req: JvrSourceReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "cues": detect_jvr_ja_pronoun_cues(&req.source) }))
        }
        23 => {
            let req: JvrSfxHintsReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "hints": lookup_jvr_sfx_hints(&req.source, &req.sfx_keys) }))
        }
        24 => {
            let req: JvrLinesReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "registers": classify_jvr_pronoun_registers(&req.lines) }))
        }
        25 => {
            let req: JvrPagesReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "pairs": summarize_jvr_pronoun_lock(&req.pages) }))
        }
        26 => {
            let req: JvrDriftReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({
                "drift": detect_jvr_pronoun_drift(&req.pages, &req.translations, &req.source, req.guide.as_deref())
            }))
        }
        27 => {
            let req: JvrPromptOptions = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "prompt": build_jvr_system_prompt(&req) }))
        }
        28 => {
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
        29 => {
            let req: Jvr9BuildPromptReq = serde_json::from_value(value.clone()).ok()?;
            match build_jvr9_block_prompt(&req.rows, &req.terms, &req.directives) {
                Ok(prompt) => Some(json!({ "ok": true, "prompt": prompt })),
                Err(error) => Some(json!({ "ok": false, "error": error })),
            }
        }
        30 => {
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
        31 => {
            let req: GlossaryExtractReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({
                "suggestions": extract_glossary_suggestions(&req.entries, &req.existing_glossary, req.limit)
            }))
        }
        32 => {
            let req: PronounParseReq = serde_json::from_value(value.clone()).ok()?;
            match req {
                PronounParseReq::Character { raw } => {
                    Some(json!({ "result": parse_character_profile(&raw) }))
                }
                PronounParseReq::Relation { raw } => {
                    Some(json!({ "result": parse_relation_entry(&raw) }))
                }
                PronounParseReq::Term { raw } => {
                    Some(json!({ "result": parse_translation_term(&raw) }))
                }
                PronounParseReq::StructuredMemory { raw } => {
                    Some(json!({ "result": extract_structured_memory(&raw) }))
                }
                PronounParseReq::StructuredApiLines { raw } => {
                    Some(json!({ "result": extract_structured_api_lines(&raw) }))
                }
            }
        }
        33 => {
            let mut req: PronounMergeReq = serde_json::from_value(value.clone()).ok()?;
            merge_chapter_memory(
                &mut req.memory,
                &req.characters,
                &req.relations,
                &req.lines,
                req.page_index,
            );
            Some(serde_json::to_value(req.memory).ok()?)
        }
        34 => {
            let req: PronounPrevPagesReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({
                "order": previous_chapter_page_indices(&req.indices, req.page_index)
            }))
        }
        35 => {
            let req: PronounFormatPromptReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({
                "prompt": format_chapter_memory_prompt(req.memory.as_ref(), &req.language, req.page_index)
            }))
        }
        36 => {
            let req: PronounSomBadgeReq = serde_json::from_value(value.clone()).ok()?;
            let rect = compute_som_badge_rect(
                req.norm_box.left,
                req.norm_box.top,
                req.width,
                req.height,
                req.badge_w,
                req.badge_h,
            );
            Some(json!({ "x": rect.x, "y": rect.y }))
        }
        37 => {
            let req: PronounAppendGuideReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({
                "guide": append_pronoun_pair_to_guide(
                    &req.guide,
                    &req.char_a,
                    &req.char_b,
                    &req.self_pronoun,
                    &req.other_pronoun,
                    req.two_way,
                )
            }))
        }
        38 => {
            let req: SeriesMemoryFieldsReq = serde_json::from_value(value.clone()).ok()?;
            match req {
                SeriesMemoryFieldsReq::Parse {
                    register,
                    learn_from_api,
                    characters_text,
                    relations_text,
                    terms_text,
                } => match parse_series_memory_fields(
                    &register,
                    learn_from_api,
                    &characters_text,
                    &relations_text,
                    &terms_text,
                ) {
                    Some(fields) => Some(json!({ "valid": true, "fields": fields })),
                    None => Some(json!({ "valid": false })),
                },
                SeriesMemoryFieldsReq::Format {
                    characters,
                    relations,
                    terms,
                } => Some(
                    serde_json::to_value(format_series_memory_fields(
                        &characters,
                        &relations,
                        &terms,
                    ))
                    .ok()?,
                ),
            }
        }
        39 => {
            let req: ApiExtractJsonReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "value": extract_json_object(&req.raw) }))
        }
        40 => {
            let req: ApiEvidencedMetadataReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "metadata": evidenced_metadata(req.metadata, &req.lines) }))
        }
        41 => {
            let req: TranslateApiPromptRequest = serde_json::from_value(value.clone()).ok()?;
            Some(serde_json::to_value(build_translate_api_prompts(&req)).ok()?)
        }
        42 => {
            let req: VisionPromptRequest = serde_json::from_value(value.clone()).ok()?;
            Some(serde_json::to_value(build_vision_api_prompts(&req)).ok()?)
        }
        43 => {
            let req: ApiNormalizeVisionReq = serde_json::from_value(value.clone()).ok()?;
            match req {
                ApiNormalizeVisionReq::Regions {
                    obj,
                    detected_regions,
                    language,
                    source_lang,
                    sfx_keep,
                    guide,
                    pages,
                } => Some(
                    serde_json::to_value(normalize_vision_regions(
                        &obj,
                        &detected_regions,
                        &language,
                        &source_lang,
                        sfx_keep,
                        guide.as_deref(),
                        &pages,
                    ))
                    .ok()?,
                ),
                ApiNormalizeVisionReq::Discovery {
                    obj,
                    language,
                    source_lang,
                } => Some(json!({
                    "entries": normalize_vision_discovery(&obj, &language, &source_lang)
                })),
            }
        }
        44 => {
            let req: ApiChapterPronounReq = serde_json::from_value(value.clone()).ok()?;
            Some(
                serde_json::to_value(build_chapter_pronoun_analysis_prompt(
                    &req.pages_ocr,
                    &req.source_lang,
                    &req.language,
                    &req.guide,
                ))
                .ok()?,
            )
        }
        _ => None,
    }
}
