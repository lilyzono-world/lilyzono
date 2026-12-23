use crate::{
    api_key::{
        TranslateApiPromptRequest, VisionPromptRequest, VisionRegionInput,
        build_translate_api_prompts, build_vision_api_prompts, claude_reply, extract_json_object,
        gemini_reply, normalize_vision_discovery, normalize_vision_regions,
    },
    jvr_manga::{
        PageSummary, detect_jvr_ja_pronoun_cues, detect_jvr_pronoun_drift, lookup_jvr_sfx_hints,
        summarize_jvr_pronoun_lock,
    },
    jvr_page::{JvrPageRequest, JvrPlan, build_jvr_prompt, choose_jvr_draft, plan_jvr_page},
    page_lines::{Lines, PageContextRequest, PageReplyRequest, check_page_reply, page_context},
    pronoun_memory::{
        ChapterPronounMemory, CharacterProfile, CharacterRelation, NormalizedBox, TurnLineInput,
        compute_som_badge_rect, extract_structured_api_lines, format_chapter_memory_prompt,
        merge_chapter_memory, previous_chapter_page_indices,
    },
    series_memory::{KeptLine, PageLine, forget, recall, remember},
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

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
struct JvrPromptReq {
    plan: JvrPlan,
    start: usize,
    end: usize,
    done: Lines,
    #[serde(default)]
    speakers: Lines,
}

#[derive(Deserialize)]
struct JvrReplyReq {
    plan: JvrPlan,
    start: usize,
    end: usize,
    raws: Vec<String>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum PronounParseReq {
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
struct SeriesMemoryReq {
    memory: Vec<KeptLine>,
    lines: Vec<PageLine>,
}

#[derive(Deserialize)]
struct ApiExtractJsonReq {
    raw: String,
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

pub fn dispatch(op: u32, value: &Value) -> Option<Value> {
    match op {
        20 => {
            let req: PageContextRequest = serde_json::from_value(value.clone()).ok()?;
            Some(serde_json::to_value(page_context(&req)).ok()?)
        }
        21 => {
            let req: PageReplyRequest = serde_json::from_value(value.clone()).ok()?;
            Some(serde_json::to_value(check_page_reply(&req)).ok()?)
        }
        22 => {
            let req: JvrSourceReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "cues": detect_jvr_ja_pronoun_cues(&req.source) }))
        }
        23 => {
            let req: JvrSfxHintsReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "hints": lookup_jvr_sfx_hints(&req.source, &req.sfx_keys) }))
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
        28 => {
            let req: JvrPageRequest = serde_json::from_value(value.clone()).ok()?;
            Some(match plan_jvr_page(&req) {
                Ok(plan) => json!({ "ok": true, "plan": plan }),
                Err(error) => json!({ "ok": false, "error": error }),
            })
        }
        29 => {
            let req: JvrPromptReq = serde_json::from_value(value.clone()).ok()?;
            Some(
                match build_jvr_prompt(&req.plan, req.start, req.end, &req.done, &req.speakers) {
                    Ok(prompt) => json!({ "ok": true, "prompt": prompt }),
                    Err(error) => json!({ "ok": false, "error": error }),
                },
            )
        }
        30 => {
            let req: JvrReplyReq = serde_json::from_value(value.clone()).ok()?;
            Some(
                serde_json::to_value(choose_jvr_draft(&req.plan, req.start, req.end, &req.raws))
                    .ok()?,
            )
        }
        32 => {
            let req: PronounParseReq = serde_json::from_value(value.clone()).ok()?;
            match req {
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
        39 => {
            let req: ApiExtractJsonReq = serde_json::from_value(value.clone()).ok()?;
            Some(json!({ "value": extract_json_object(&req.raw) }))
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
        44 => Some(gemini_reply(&value["response"], value["probe"].as_bool()?)),
        45 => Some(claude_reply(&value["response"])),
        46 => {
            let req: SeriesMemoryReq = serde_json::from_value(value.clone()).ok()?;
            Some(serde_json::to_value(recall(&req.memory, &req.lines)).ok()?)
        }
        47 => {
            let mut req: SeriesMemoryReq = serde_json::from_value(value.clone()).ok()?;
            let count = remember(&mut req.memory, &req.lines);
            Some(json!({ "memory": req.memory, "count": count }))
        }
        48 => {
            let mut req: SeriesMemoryReq = serde_json::from_value(value.clone()).ok()?;
            for line in &req.lines {
                forget(&mut req.memory, line);
            }
            Some(serde_json::to_value(req.memory).ok()?)
        }
        _ => None,
    }
}
