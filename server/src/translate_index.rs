use serde::de::{self, DeserializeSeed, MapAccess, SeqAccess, Visitor};
use serde::ser::SerializeMap;
use serde::{Serialize, Serializer};
use serde_json::{Map, Number, Value, json};
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs::{self, File};
use std::io::{self, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const MODEL: &str = "index-translate-9b";
const PROJECT_LIMIT: u64 = 384 * 1024 * 1024;
const SCRIPT_LIMIT: usize = 2 * 1024 * 1024;
const RESPONSE_LIMIT: usize = 2 * 1024 * 1024;
const HISTORY_PAGES: usize = 4;
const HISTORY_CHARS: usize = 4500;

struct UniqueValue(Value);

struct UniqueValueSeed;

impl<'de> DeserializeSeed<'de> for UniqueValueSeed {
    type Value = Value;

    fn deserialize<D>(self, deserializer: D) -> Result<Self::Value, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        deserializer.deserialize_any(UniqueValueVisitor)
    }
}

struct UniqueValueVisitor;

impl<'de> Visitor<'de> for UniqueValueVisitor {
    type Value = Value;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("any valid JSON value with unique object keys")
    }

    fn visit_bool<E>(self, v: bool) -> Result<Self::Value, E> {
        Ok(Value::Bool(v))
    }

    fn visit_i64<E>(self, v: i64) -> Result<Self::Value, E> {
        Ok(Value::Number(Number::from(v)))
    }

    fn visit_u64<E>(self, v: u64) -> Result<Self::Value, E> {
        Ok(Value::Number(Number::from(v)))
    }

    fn visit_f64<E>(self, v: f64) -> Result<Self::Value, E>
    where
        E: de::Error,
    {
        Number::from_f64(v)
            .map(Value::Number)
            .ok_or_else(|| E::custom("invalid JSON number"))
    }

    fn visit_str<E>(self, v: &str) -> Result<Self::Value, E> {
        Ok(Value::String(v.to_owned()))
    }

    fn visit_string<E>(self, v: String) -> Result<Self::Value, E> {
        Ok(Value::String(v))
    }

    fn visit_unit<E>(self) -> Result<Self::Value, E> {
        Ok(Value::Null)
    }

    fn visit_none<E>(self) -> Result<Self::Value, E> {
        Ok(Value::Null)
    }

    fn visit_some<D>(self, deserializer: D) -> Result<Self::Value, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        UniqueValueSeed.deserialize(deserializer)
    }

    fn visit_seq<A>(self, mut seq: A) -> Result<Self::Value, A::Error>
    where
        A: SeqAccess<'de>,
    {
        let mut vec = Vec::with_capacity(seq.size_hint().unwrap_or(0));
        while let Some(elem) = seq.next_element_seed(UniqueValueSeed)? {
            vec.push(elem);
        }
        Ok(Value::Array(vec))
    }

    fn visit_map<A>(self, mut map: A) -> Result<Self::Value, A::Error>
    where
        A: MapAccess<'de>,
    {
        let mut obj = Map::new();
        while let Some(key) = map.next_key::<String>()? {
            if obj.contains_key(&key) {
                return Err(de::Error::custom("JSON có mã vùng bị lặp."));
            }
            let value = map.next_value_seed(UniqueValueSeed)?;
            obj.insert(key, value);
        }
        Ok(Value::Object(obj))
    }
}

struct OrderedObject<'a, V>(&'a [(String, V)]);

impl<'a, V: Serialize> Serialize for OrderedObject<'a, V> {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let mut map = serializer.serialize_map(Some(self.0.len()))?;
        for (k, v) in self.0 {
            map.serialize_entry(k, v)?;
        }
        map.end()
    }
}

fn parse_unique_json(bytes: &[u8]) -> Result<Value, String> {
    let mut de = serde_json::Deserializer::from_slice(bytes);
    let value = UniqueValueSeed.deserialize(&mut de).map_err(|err| {
        let msg = err.to_string();
        if msg.starts_with("JSON có mã vùng bị lặp.") {
            "JSON có mã vùng bị lặp.".to_owned()
        } else {
            msg
        }
    })?;
    de.end().map_err(|err| err.to_string())?;
    Ok(UniqueValue(value).0)
}

fn has_kana(text: &str) -> bool {
    text.chars().any(|ch| {
        matches!(
            ch,
            '\u{3041}'..='\u{3096}' | '\u{30a1}'..='\u{30fa}' | '\u{31f0}'..='\u{31ff}'
        )
    })
}

fn valid_image_name(name: &str) -> bool {
    if name.is_empty() || name.contains(['/', '\\', '\r', '\n']) {
        return false;
    }
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return false;
    };
    !stem.is_empty()
        && matches!(
            ext.to_ascii_lowercase().as_str(),
            "png" | "jpg" | "jpeg" | "webp" | "gif" | "avif"
        )
}

fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn check_project<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Result<Value, String> {
    let mut names = HashSet::with_capacity(archive.len());
    let mut total_size: u64 = 0;
    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|err| format!("Lỗi đọc tệp LZP: {err}"))?;
        if !names.insert(entry.name().to_owned()) {
            return Err("Dự án có mục trùng tên hoặc vượt giới hạn 384 MB.".into());
        }
        total_size = total_size
            .checked_add(entry.size())
            .ok_or_else(|| "Dự án có mục trùng tên hoặc vượt giới hạn 384 MB.".to_string())?;
        if total_size > PROJECT_LIMIT {
            return Err("Dự án có mục trùng tên hoặc vượt giới hạn 384 MB.".into());
        }
    }

    let mut project_bytes = Vec::new();
    {
        let entry = archive
            .by_name("project.json")
            .map_err(|_| "Dự án thiếu project.json.".to_string())?;
        entry
            .take(PROJECT_LIMIT + 1)
            .read_to_end(&mut project_bytes)
            .map_err(|err| format!("Không đọc được project.json: {err}"))?;
    }
    let manifest = parse_unique_json(&project_bytes)
        .map_err(|err| format!("project.json không hợp lệ: {err}"))?;
    let Some(obj) = manifest.as_object() else {
        return Err("Cần dự án Lilyzono LZP phiên bản 2 có OCR tiếng Nhật.".into());
    };
    if obj.get("app").and_then(Value::as_str) != Some("Lilyzono")
        || obj.get("version").and_then(Value::as_u64) != Some(2)
    {
        return Err("Cần dự án Lilyzono LZP phiên bản 2 có OCR tiếng Nhật.".into());
    }
    let Some(pages) = obj.get("pages").and_then(Value::as_array) else {
        return Err("Dự án không có trang.".into());
    };
    if pages.is_empty() {
        return Err("Dự án không có trang.".into());
    }

    let mut any_ja = false;
    for (index, page) in pages.iter().enumerate() {
        let Some(page_obj) = page.as_object() else {
            return Err(format!("Trang {} có tên không hợp lệ.", index + 1));
        };
        if !page_obj.get("name").is_some_and(Value::is_string) {
            return Err(format!("Trang {} có tên không hợp lệ.", index + 1));
        }
        let Some(entries) = page_obj.get("entries").and_then(Value::as_array) else {
            return Err(format!("Trang {} có vùng chữ sai định dạng.", index + 1));
        };
        if entries.len() > 1000 {
            return Err(format!("Trang {} có vùng chữ sai định dạng.", index + 1));
        }
        for entry in entries {
            let Some(entry_obj) = entry.as_object() else {
                return Err(format!("Trang {} có vùng chữ sai định dạng.", index + 1));
            };
            let Some(ja) = entry_obj.get("ja").and_then(Value::as_str) else {
                return Err(format!("Trang {} có vùng chữ sai định dạng.", index + 1));
            };
            if !entry_obj.get("translation").is_some_and(Value::is_string) {
                return Err(format!("Trang {} có vùng chữ sai định dạng.", index + 1));
            }
            if !ja.trim().is_empty() {
                any_ja = true;
            }
        }
        let Some(raw) = page_obj.get("raw").and_then(Value::as_str) else {
            return Err(format!("Trang {} thiếu ảnh gốc.", index + 1));
        };
        if !names.contains(raw) {
            return Err(format!("Trang {} thiếu ảnh gốc.", index + 1));
        }
    }
    if !any_ja {
        return Err("Dự án chưa có chữ Nhật từ OCR.".into());
    }
    Ok(manifest)
}

fn system_prompt(guide: &str) -> String {
    let base = "Translate Japanese manga dialogue, narration and sound effects into natural Vietnamese. \
Preserve meaning, uncertainty, tone and the exact numbered JSON keys. \
Use the page's reading order and previous pages to resolve omitted subjects. \
Use the exact character names and forms of address stated in the guide. Do not substitute synonyms. \
When a relationship is unclear, use neutral phrasing \
or omit the pronoun; never invent a speaker, gender or relationship. \
Keep each balloon concise without dropping information. \
Provide exactly one Vietnamese string per input key. Do not add notes or markdown.";
    if guide.is_empty() {
        base.to_owned()
    } else {
        format!(
            "{base}\n[Hard Constraint] Use these names, terms and forms of address exactly:\n{guide}"
        )
    }
}

fn recent_history(history: &[(String, String)]) -> Vec<Value> {
    let mut chosen = Vec::new();
    let mut size = 0usize;
    let start = history.len().saturating_sub(HISTORY_PAGES);
    for (source, answer) in history[start..].iter().rev() {
        size += source.chars().count() + answer.chars().count();
        if size > HISTORY_CHARS {
            break;
        }
        chosen.push((source, answer));
    }
    chosen.reverse();
    let mut messages = Vec::with_capacity(chosen.len() * 2);
    for (source, answer) in chosen {
        messages.push(json!({ "role": "user", "content": source }));
        messages.push(json!({ "role": "assistant", "content": answer }));
    }
    messages
}

fn checked_answer(
    completion: &Value,
    pending: &[(String, String)],
) -> Result<HashMap<String, String>, String> {
    let choice = completion
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|choices| choices.first())
        .ok_or_else(|| "Máy chủ trả phản hồi không hợp lệ.".to_string())?;
    let content = choice
        .get("message")
        .and_then(|msg| msg.get("content"))
        .ok_or_else(|| "Máy chủ trả phản hồi không hợp lệ.".to_string())?;
    if choice.get("finish_reason").and_then(Value::as_str) != Some("stop") {
        return Err("Model chưa trả xong trang.".into());
    }
    let Some(content_str) = content.as_str() else {
        return Err("Model chưa trả xong trang.".into());
    };
    let parsed = parse_unique_json(content_str.as_bytes()).map_err(|err| {
        if err == "JSON có mã vùng bị lặp." {
            err
        } else {
            "Model trả bản dịch sai định dạng JSON.".to_string()
        }
    })?;
    let Some(obj) = parsed.as_object() else {
        return Err("Bản dịch thiếu hoặc thừa mã vùng thoại.".into());
    };
    if obj.len() != pending.len() {
        return Err("Bản dịch thiếu hoặc thừa mã vùng thoại.".into());
    }
    let mut out = HashMap::with_capacity(pending.len());
    for (key, _) in pending {
        let Some(val) = obj.get(key) else {
            return Err("Bản dịch thiếu hoặc thừa mã vùng thoại.".into());
        };
        let Some(text) = val.as_str() else {
            return Err(format!("Vùng {key} bị bỏ trống."));
        };
        if text.trim().is_empty() {
            return Err(format!("Vùng {key} bị bỏ trống."));
        }
        let cleaned = collapse_whitespace(text);
        if has_kana(&cleaned) {
            return Err(format!("Vùng {key} còn chữ kana tiếng Nhật."));
        }
        out.insert(key.clone(), cleaned);
    }
    Ok(out)
}

async fn request_json(
    client: &reqwest::Client,
    base_url: &str,
    path: &str,
    data: Option<&Value>,
) -> Result<Value, String> {
    let url = format!("{base_url}/v1/{path}");
    let builder = if let Some(body) = data {
        client
            .post(&url)
            .timeout(Duration::from_secs(180))
            .header("Content-Type", "application/json")
            .json(body)
    } else {
        client.get(&url).timeout(Duration::from_secs(5))
    };
    let mut response = builder
        .send()
        .await
        .map_err(|err| format!("Không gọi được Index-Translate tại {base_url}: {err}"))?;
    let status = response.status();
    if status.is_redirection() {
        return Err("Máy chủ dịch phải chạy tại 127.0.0.1 và không được chuyển hướng.".into());
    }
    if !status.is_success() {
        return Err(format!(
            "Không gọi được Index-Translate tại {base_url}: HTTP {status}"
        ));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| format!("Không gọi được Index-Translate tại {base_url}: {err}"))?
    {
        if bytes.len() + chunk.len() > RESPONSE_LIMIT {
            return Err("Phản hồi từ máy chủ vượt giới hạn 2 MB.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    parse_unique_json(&bytes)
}

type TranslationPair<'a> = (&'a HashMap<String, String>, &'a HashMap<String, String>);

async fn translate_page(
    client: &reqwest::Client,
    base_url: &str,
    system: &str,
    pending: &[(String, String)],
    history: &[(String, String)],
    last: Option<TranslationPair<'_>>,
) -> Result<HashMap<String, String>, String> {
    let ordered = serde_json::to_string(&OrderedObject(pending)).map_err(|err| err.to_string())?;
    let keys: Vec<&str> = pending.iter().map(|(k, _)| k.as_str()).collect();
    let properties: Vec<(String, Value)> = pending
        .iter()
        .map(|(k, _)| (k.clone(), json!({ "type": "string" })))
        .collect();
    let schema = json!({
        "type": "object",
        "properties": OrderedObject(&properties),
        "required": keys,
        "additionalProperties": false,
    });
    let context = recent_history(history);
    for attempt in 0..2 {
        let mut messages = vec![json!({ "role": "system", "content": system })];
        if attempt == 0 {
            messages.extend(context.iter().cloned());
        }
        messages.push(json!({ "role": "user", "content": ordered }));
        let payload = json!({
            "model": MODEL,
            "messages": messages,
            "temperature": 0.0,
            "max_tokens": 4096,
            "chat_template_kwargs": { "enable_thinking": false },
            "response_format": { "type": "json_object", "schema": schema },
        });
        let attempt_res = async {
            let completion =
                request_json(client, base_url, "chat/completions", Some(&payload)).await?;
            let answer = checked_answer(&completion, pending)?;
            if let Some((last_source, last_answer)) = last {
                let echoed = pending
                    .iter()
                    .filter(|(key, src)| {
                        last_source.get(key).map(String::as_str) != Some(src.as_str())
                            && answer.get(key) == last_answer.get(key)
                    })
                    .count();
                if echoed >= 2 && 2 * echoed >= pending.len() {
                    return Err("Model lặp bản dịch của trang trước cho thoại khác.".into());
                }
            }
            Ok(answer)
        }
        .await;
        match attempt_res {
            Ok(answer) => return Ok(answer),
            Err(err) if attempt == 0 => {
                let _ = err;
                continue;
            }
            Err(err) => return Err(err),
        }
    }
    unreachable!()
}

fn local_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|err| format!("Không khởi tạo được HTTP client: {err}"))
}

async fn translate_with_base(
    manifest: &mut Value,
    base_url: &str,
    guide: &str,
    replace: bool,
) -> Result<(), String> {
    let client = local_client()?;
    let server = request_json(&client, base_url, "models", None).await?;
    let has_model = server
        .get("data")
        .and_then(Value::as_array)
        .is_some_and(|models| {
            models
                .iter()
                .any(|item| item.get("id").and_then(Value::as_str) == Some(MODEL))
        });
    if !has_model {
        return Err(format!("Máy chủ phải công bố model với bí danh {MODEL}."));
    }

    let mut history: Vec<(String, String)> = Vec::new();
    let mut last_pair: Option<(HashMap<String, String>, HashMap<String, String>)> = None;
    let system = system_prompt(guide);

    let pages = manifest
        .get_mut("pages")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| "Dự án không có trang.".to_string())?;

    for (index_zero, page) in pages.iter_mut().enumerate() {
        let index = index_zero + 1;
        let page_name = page
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let entries = page
            .get_mut("entries")
            .and_then(Value::as_array_mut)
            .ok_or_else(|| format!("Trang {index} có vùng chữ sai định dạng."))?;
        let total_entries = entries.len();

        let mut source: Vec<(String, String)> = Vec::new();
        let mut entry_indices: Vec<usize> = Vec::new();
        let mut pending: Vec<(String, String)> = Vec::new();
        let mut approved: Vec<(String, [String; 2])> = Vec::new();

        for (i, entry) in entries.iter().enumerate() {
            let ja = entry.get("ja").and_then(Value::as_str).unwrap_or("").trim();
            if ja.is_empty() {
                continue;
            }
            let key = format!("B{:03}", i + 1);
            let existing = entry
                .get("translation")
                .and_then(Value::as_str)
                .unwrap_or("");
            source.push((key.clone(), ja.to_owned()));
            entry_indices.push(i);
            if replace || existing.trim().is_empty() {
                pending.push((key, ja.to_owned()));
            } else {
                approved.push((key, [ja.to_owned(), existing.to_owned()]));
            }
        }

        let mut did_translate = false;
        if !pending.is_empty() {
            eprintln!(
                "Đang dịch trang {index}: {page_name} ({} vùng)",
                pending.len()
            );
            let page_system = if approved.is_empty() {
                system.clone()
            } else {
                let reference =
                    serde_json::to_string(&OrderedObject(&approved)).map_err(|e| e.to_string())?;
                format!(
                    "{system}\nKeep wording consistent with these approved lines from this page: {reference}"
                )
            };
            let last_ref = last_pair.as_ref().map(|(s, a)| (s, a));
            let answer = translate_page(
                &client,
                base_url,
                &page_system,
                &pending,
                &history,
                last_ref,
            )
            .await
            .map_err(|err| format!("Trang {index} ({page_name}): {err}"))?;
            let source_map: HashMap<&str, &str> = source
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_str()))
                .collect();
            for (pos, &entry_idx) in entry_indices.iter().enumerate() {
                let key = &source[pos].0;
                if let Some(val) = answer.get(key) {
                    let stored = if Some(val.as_str()) == source_map.get(key.as_str()).copied() {
                        ""
                    } else {
                        val.as_str()
                    };
                    if let Some(obj) = entries[entry_idx].as_object_mut() {
                        obj.insert("translation".into(), Value::String(stored.to_owned()));
                    }
                }
            }
            did_translate = true;
        }

        if !source.is_empty() {
            let mut accepted = Vec::with_capacity(source.len());
            let mut src_map = HashMap::with_capacity(source.len());
            let mut acc_map = HashMap::with_capacity(source.len());
            for (pos, (key, src)) in source.iter().enumerate() {
                let tr = entries[entry_indices[pos]]
                    .get("translation")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let acc = if tr.is_empty() {
                    src.clone()
                } else {
                    tr.to_owned()
                };
                accepted.push((key.clone(), acc.clone()));
                src_map.insert(key.clone(), src.clone());
                acc_map.insert(key.clone(), acc);
            }
            let src_json =
                serde_json::to_string(&OrderedObject(&source)).map_err(|e| e.to_string())?;
            let acc_json =
                serde_json::to_string(&OrderedObject(&accepted)).map_err(|e| e.to_string())?;
            history.push((src_json, acc_json));
            last_pair = Some((src_map, acc_map));
        }

        let missing = total_entries - source.len();
        if missing > 0 {
            eprintln!("Trang {index}: giữ nguyên {missing} vùng chưa có chữ OCR.");
        }
        if did_translate && let Some(page_obj) = page.as_object_mut() {
            page_obj.insert("language".into(), Value::String("vi".into()));
        }
    }
    Ok(())
}

fn script_text(manifest: &Value) -> Result<Vec<u8>, String> {
    let pages = manifest
        .get("pages")
        .and_then(Value::as_array)
        .ok_or_else(|| "Dự án không có trang.".to_string())?;
    let mut blocks = Vec::with_capacity(pages.len());
    let mut seen = HashSet::with_capacity(pages.len());
    for page in pages {
        let name = page.get("name").and_then(Value::as_str).ok_or_else(|| {
            "TXT cần tên ảnh hợp lệ và không trùng nhau. Hãy xuất LZP.".to_string()
        })?;
        let normalized = name.to_lowercase();
        if !valid_image_name(name) || !seen.insert(normalized) {
            return Err("TXT cần tên ảnh hợp lệ và không trùng nhau. Hãy xuất LZP.".into());
        }
        let entries = page
            .get("entries")
            .and_then(Value::as_array)
            .ok_or_else(|| "Trang có vùng chữ sai định dạng.".to_string())?;
        let dialogue: Vec<&Value> = entries
            .iter()
            .filter(|entry| entry.get("kind").and_then(Value::as_str) == Some("dialogue"))
            .collect();
        let lines: Vec<&Value> = if dialogue.is_empty() {
            entries.iter().collect()
        } else {
            dialogue
        };
        let mut block = Vec::with_capacity(lines.len() + 1);
        block.push(format!("=== {name} ==="));
        for entry in lines {
            let tr = entry
                .get("translation")
                .and_then(Value::as_str)
                .unwrap_or("");
            if tr.trim().is_empty() {
                return Err(format!(
                    "{name} có vùng chưa dịch. Hãy xuất LZP để giữ đúng vị trí."
                ));
            }
            block.push(format!("⟦⟧{}", collapse_whitespace(tr)));
        }
        blocks.push(block.join("\n"));
    }
    let data = format!("{}\n", blocks.join("\n\n")).into_bytes();
    if data.len() > SCRIPT_LIMIT {
        return Err("TXT vượt giới hạn 2 MB. Hãy xuất LZP.".into());
    }
    Ok(data)
}

fn is_txt_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("txt"))
}

fn is_lzp_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("lzp"))
}

fn save<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    manifest: &Value,
    output: &Path,
) -> Result<(), String> {
    let parent = match output.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let file_name = output
        .file_name()
        .ok_or_else(|| "Đường dẫn đích không hợp lệ.".to_string())?;
    let temp_dir =
        tempfile::tempdir_in(parent).map_err(|err| format!("Không tạo được tệp tạm: {err}"))?;
    let temporary = temp_dir.path().join(file_name);

    if is_txt_path(output) {
        let data = script_text(manifest)?;
        fs::write(&temporary, data).map_err(|err| format!("Không ghi được TXT: {err}"))?;
    } else {
        let encoded = serde_json::to_vec(manifest).map_err(|err| err.to_string())?;
        let mut total = encoded.len() as u64;
        for i in 0..archive.len() {
            let entry = archive
                .by_index(i)
                .map_err(|err| format!("Lỗi đọc LZP: {err}"))?;
            if entry.name() != "project.json" {
                total = total
                    .checked_add(entry.size())
                    .ok_or_else(|| "Dự án sau khi dịch vượt giới hạn 384 MB.".to_string())?;
                if total > PROJECT_LIMIT {
                    return Err("Dự án sau khi dịch vượt giới hạn 384 MB.".into());
                }
            }
        }
        let out_file =
            File::create(&temporary).map_err(|err| format!("Không tạo được LZP: {err}"))?;
        let mut writer = ZipWriter::new(out_file);
        for i in 0..archive.len() {
            let mut entry = archive
                .by_index(i)
                .map_err(|err| format!("Lỗi đọc LZP: {err}"))?;
            let name = entry.name().to_owned();
            if name != "project.json" {
                let options =
                    SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
                writer
                    .start_file(&name, options)
                    .map_err(|err| format!("Lỗi ghi LZP: {err}"))?;
                io::copy(&mut entry, &mut writer)
                    .map_err(|err| format!("Lỗi sao chép LZP: {err}"))?;
            }
        }
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        writer
            .start_file("project.json", options)
            .map_err(|err| format!("Lỗi ghi project.json: {err}"))?;
        writer
            .write_all(&encoded)
            .map_err(|err| format!("Lỗi ghi project.json: {err}"))?;
        writer
            .finish()
            .map_err(|err| format!("Lỗi hoàn tất LZP: {err}"))?;
    }

    fs::hard_link(&temporary, output)
        .or_else(|err| {
            if output.exists() {
                Err(err)
            } else {
                fs::rename(&temporary, output)
            }
        })
        .map_err(|err| format!("Không lưu được tệp đích: {err}"))?;
    Ok(())
}

struct CliArgs {
    input: PathBuf,
    output: PathBuf,
    guide: Option<PathBuf>,
    port: u16,
    replace: bool,
}

fn parse_args(args: &[String]) -> Result<CliArgs, String> {
    let mut positional: Vec<String> = Vec::new();
    let mut guide: Option<PathBuf> = None;
    let mut port: u16 = 8787;
    let mut replace = false;

    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if arg == "--replace" {
            replace = true;
        } else if arg == "--guide" {
            let value = iter
                .next()
                .ok_or_else(|| "Thiếu đường dẫn cho --guide.".to_string())?;
            guide = Some(PathBuf::from(value));
        } else if let Some(value) = arg.strip_prefix("--guide=") {
            guide = Some(PathBuf::from(value));
        } else if arg == "--port" {
            let value = iter
                .next()
                .ok_or_else(|| "Cần tệp đích .lzp hoặc .txt và cổng hợp lệ.".to_string())?;
            port = parse_valid_port(value)?;
        } else if let Some(value) = arg.strip_prefix("--port=") {
            port = parse_valid_port(value)?;
        } else if arg.starts_with('-') {
            return Err(format!("Tham số không hợp lệ: {arg}"));
        } else {
            positional.push(arg.clone());
        }
    }

    if positional.len() != 2 {
        return Err(
            "Cách dùng: translate-index <input.lzp> <output.lzp|output.txt> [--guide <file>] [--port <n>] [--replace]"
                .into(),
        );
    }
    let input = PathBuf::from(&positional[0]);
    let output = PathBuf::from(&positional[1]);
    if !is_lzp_path(&output) && !is_txt_path(&output) {
        return Err("Cần tệp đích .lzp hoặc .txt và cổng hợp lệ.".into());
    }
    Ok(CliArgs {
        input,
        output,
        guide,
        port,
        replace,
    })
}

fn parse_valid_port(raw: &str) -> Result<u16, String> {
    let parsed: u16 = raw
        .parse()
        .map_err(|_| "Cần tệp đích .lzp hoặc .txt và cổng hợp lệ.".to_string())?;
    if parsed == 0 {
        return Err("Cần tệp đích .lzp hoặc .txt và cổng hợp lệ.".into());
    }
    Ok(parsed)
}

pub async fn command(args: &[String]) -> Result<PathBuf, String> {
    let cli = parse_args(args)?;
    let base_url = format!("http://127.0.0.1:{}", cli.port);
    run_with_base(
        &cli.input,
        &cli.output,
        cli.guide.as_deref(),
        &base_url,
        cli.replace,
    )
    .await?;
    Ok(cli.output)
}

async fn run_with_base(
    input: &Path,
    output: &Path,
    guide_path: Option<&Path>,
    base_url: &str,
    replace: bool,
) -> Result<(), String> {
    if output.exists() {
        return Err("Tệp đích đã tồn tại. Hãy chọn tên khác.".into());
    }
    let guide = match guide_path {
        Some(path) => {
            let text = fs::read_to_string(path)
                .map_err(|err| format!("Không đọc được tệp thuật ngữ: {err}"))?;
            text.trim_start_matches('\u{feff}').trim().to_owned()
        }
        None => String::new(),
    };
    let file = File::open(input).map_err(|err| format!("Không mở được dự án: {err}"))?;
    let mut archive =
        ZipArchive::new(file).map_err(|err| format!("Tệp LZP không hợp lệ: {err}"))?;
    let mut manifest = check_project(&mut archive)?;
    translate_with_base(&mut manifest, base_url, &guide, replace).await?;
    save(&mut archive, &manifest, output)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Json, Router,
        routing::{get, post},
    };
    use std::sync::{Arc, Mutex};

    fn make_test_lzp(path: &Path, pages: Value) {
        let file = File::create(path).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        for page in pages.as_array().unwrap() {
            let raw = page["raw"].as_str().unwrap();
            zip.start_file(raw, opts).unwrap();
            zip.write_all(b"PNGDATA").unwrap();
        }
        zip.start_file("project.json", opts).unwrap();
        let manifest = json!({
            "app": "Lilyzono",
            "version": 2,
            "pages": pages,
        });
        zip.write_all(&serde_json::to_vec(&manifest).unwrap())
            .unwrap();
        zip.finish().unwrap();
    }

    #[test]
    fn unique_json_rejects_duplicate_keys() {
        let err = parse_unique_json(br#"{"B001":"a","B001":"b"}"#).unwrap_err();
        assert_eq!(err, "JSON có mã vùng bị lặp.");
        let nested_err = parse_unique_json(br#"{"outer":{"x":1,"x":2}}"#).unwrap_err();
        assert_eq!(nested_err, "JSON có mã vùng bị lặp.");
    }

    #[test]
    fn validates_kana_and_image_names() {
        assert!(has_kana("Còn あ nè"));
        assert!(has_kana("カタカナ"));
        assert!(!has_kana("Xin chào Thế giới 123"));
        assert!(valid_image_name("001.PNG"));
        assert!(valid_image_name("page_01.avif"));
        assert!(!valid_image_name("dir/001.png"));
        assert!(!valid_image_name("001.txt"));
        assert!(!valid_image_name(".png"));
    }

    #[tokio::test]
    async fn end_to_end_translate_lzp_and_txt_with_retries_and_guide() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("in.lzp");
        let output_lzp = dir.path().join("out.lzp");
        let output_txt = dir.path().join("out.txt");
        let guide = dir.path().join("guide.txt");
        fs::write(&guide, "\u{feff}凪 → Nagi\n").unwrap();

        let pages = json!([
            {
                "name": "001.png",
                "raw": "raw/001.png",
                "entries": [
                    { "ja": "おはよう", "translation": "Chào buổi sáng", "kind": "dialogue" },
                    { "ja": "凪、おはよう", "translation": "", "kind": "dialogue" },
                    { "ja": "", "translation": "", "kind": "free_text" }
                ]
            },
            {
                "name": "002.png",
                "raw": "raw/002.png",
                "entries": [
                    { "ja": "また明日", "translation": "", "kind": "dialogue" },
                    { "ja": "ドン", "translation": "", "kind": "free_text" }
                ]
            }
        ]);
        make_test_lzp(&input, pages);

        let requests = Arc::new(Mutex::new(Vec::<Value>::new()));
        let reqs_clone = Arc::clone(&requests);
        let calls = Arc::new(Mutex::new(0usize));
        let calls_clone = Arc::clone(&calls);

        let app = Router::new()
            .route(
                "/v1/models",
                get(|| async { Json(json!({ "data": [{ "id": MODEL }] })) }),
            )
            .route(
                "/v1/chat/completions",
                post(move |Json(body): Json<Value>| {
                    let reqs = Arc::clone(&reqs_clone);
                    let calls = Arc::clone(&calls_clone);
                    async move {
                        reqs.lock().unwrap().push(body.clone());
                        let mut count = calls.lock().unwrap();
                        *count += 1;
                        let content = match *count {
                            // Page 1 attempt 1: returns kana -> triggers retry without history
                            1 => json!({ "B002": "Nagi おはよう" }).to_string(),
                            // Page 1 attempt 2: valid translation
                            2 => json!({ "B002": "Nagi, chào   buổi sáng" }).to_string(),
                            // Page 2 attempt 1: valid translation
                            _ => json!({ "B001": "Hẹn mai nhé", "B002": "RẦM" }).to_string(),
                        };
                        Json(json!({
                            "choices": [{
                                "finish_reason": "stop",
                                "message": { "content": content }
                            }]
                        }))
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let base_url = format!("http://{addr}");

        run_with_base(&input, &output_lzp, Some(&guide), &base_url, false)
            .await
            .unwrap();

        {
            let recorded = requests.lock().unwrap();
            assert_eq!(recorded.len(), 3);
            let page1_sys = recorded[0]["messages"][0]["content"].as_str().unwrap();
            assert!(page1_sys.contains("凪 → Nagi"));
            assert!(page1_sys.contains("approved lines from this page"));
            // Page 2 carries page 1 in history.
            assert_eq!(recorded[2]["messages"].as_array().unwrap().len(), 4);
        }

        let mut out_zip = ZipArchive::new(File::open(&output_lzp).unwrap()).unwrap();
        let mut proj = String::new();
        out_zip
            .by_name("project.json")
            .unwrap()
            .read_to_string(&mut proj)
            .unwrap();
        let parsed: Value = serde_json::from_str(&proj).unwrap();
        assert_eq!(
            parsed["pages"][0]["entries"][1]["translation"],
            "Nagi, chào buổi sáng"
        );
        assert_eq!(parsed["pages"][0]["language"], "vi");
        assert_eq!(
            parsed["pages"][1]["entries"][0]["translation"],
            "Hẹn mai nhé"
        );

        // Verify rejecting existing output before exporting TXT.
        *calls.lock().unwrap() = 0;
        let dup_err = run_with_base(&input, &output_lzp, None, &base_url, false)
            .await
            .unwrap_err();
        assert_eq!(dup_err, "Tệp đích đã tồn tại. Hãy chọn tên khác.");

        // Re-run writing .txt output
        run_with_base(&input, &output_txt, Some(&guide), &base_url, false)
            .await
            .unwrap();
        let txt = fs::read_to_string(&output_txt).unwrap();
        assert_eq!(
            txt,
            "=== 001.png ===\n⟦⟧Chào buổi sáng\n⟦⟧Nagi, chào buổi sáng\n\n=== 002.png ===\n⟦⟧Hẹn mai nhé\n"
        );

        server.abort();
    }

    #[tokio::test]
    async fn echo_guard_rejects_repeated_previous_page_translation() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("in.lzp");
        let output = dir.path().join("out.lzp");
        let pages = json!([
            {
                "name": "001.png",
                "raw": "raw/001.png",
                "entries": [
                    { "ja": "あ", "translation": "", "kind": "dialogue" },
                    { "ja": "い", "translation": "", "kind": "dialogue" }
                ]
            },
            {
                "name": "002.png",
                "raw": "raw/002.png",
                "entries": [
                    { "ja": "う", "translation": "", "kind": "dialogue" },
                    { "ja": "え", "translation": "", "kind": "dialogue" }
                ]
            }
        ]);
        make_test_lzp(&input, pages);

        let calls = Arc::new(Mutex::new(0usize));
        let calls_clone = Arc::clone(&calls);
        let app = Router::new()
            .route(
                "/v1/models",
                get(|| async { Json(json!({ "data": [{ "id": MODEL }] })) }),
            )
            .route(
                "/v1/chat/completions",
                post(move || {
                    let calls = Arc::clone(&calls_clone);
                    async move {
                        let mut count = calls.lock().unwrap();
                        *count += 1;
                        let content = match *count {
                            1 => json!({ "B001": "Một", "B002": "Hai" }).to_string(),
                            // Page 2 echoes page 1 on attempt 1, succeeds on retry attempt 2
                            2 => json!({ "B001": "Một", "B002": "Hai" }).to_string(),
                            _ => json!({ "B001": "Ba", "B002": "Bốn" }).to_string(),
                        };
                        Json(json!({
                            "choices": [{
                                "finish_reason": "stop",
                                "message": { "content": content }
                            }]
                        }))
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        run_with_base(&input, &output, None, &format!("http://{addr}"), false)
            .await
            .unwrap();
        assert_eq!(*calls.lock().unwrap(), 3);
        server.abort();
    }
}
