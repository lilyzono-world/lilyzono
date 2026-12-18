use lilyzono_translation::pronoun_memory::{
    ChapterPronounMemory, CharacterProfile, CharacterRelation, TurnLineInput,
    append_pronoun_pair_to_guide, compute_som_badge_rect, extract_structured_api_lines,
    format_chapter_memory_prompt, merge_chapter_memory, previous_chapter_page_indices,
};
use serde_json::json;

#[test]
fn extract_structured_api_lines_supports_speaker_aware_nested_and_flat_json() {
    let structured = extract_structured_api_lines(&json!({
        "characters": [{ "name": "Aoi", "traits": "chị gái" }, "Sora (em trai)"],
        "relations": [
            "Sora → Aoi: em / chị",
            { "speaker": "Aoi", "listener": "Sora", "self": "chị", "other": "em" },
        ],
        "lines": {
            "B001": { "sp": "Sora", "to": "Aoi", "tr": "Chị đi đâu thế?" },
            "B002": { "speaker": "Aoi", "listener": "Sora", "translation": "Chị ra ngoài chút." },
            "B003": "BỊCH!",
        },
    }))
    .expect("structured payload should parse");
    assert_eq!(structured.characters.len(), 2);
    assert_eq!(structured.characters[1].name, "Sora");
    assert_eq!(structured.characters[1].traits.as_deref(), Some("em trai"));
    assert_eq!(structured.relations.len(), 2);
    assert_eq!(structured.relations[0].self_pronoun, "em");
    assert_eq!(structured.relations[0].other_pronoun, "chị");
    assert_eq!(structured.speakers["B001"]["sp"], "Sora");
    assert_eq!(structured.speakers["B001"]["to"], "Aoi");
    assert_eq!(structured.flat_lines["B001"], "Chị đi đâu thế?");
    assert_eq!(structured.flat_lines["B003"], "BỊCH!");

    let legacy_flat =
        extract_structured_api_lines(&json!({ "B001": "Xin chào", "B002": "Tạm biệt" }))
            .expect("flat payload should parse");
    assert_eq!(legacy_flat.flat_lines["B001"], "Xin chào");
    assert_eq!(legacy_flat.flat_lines["B002"], "Tạm biệt");
}

#[test]
fn merge_chapter_memory_deduplicates_relations_and_enforces_18_turn_rolling_cap() {
    let mut mem = ChapterPronounMemory {
        genre: Some("Học đường".to_string()),
        ..Default::default()
    };
    for p in 0..22 {
        merge_chapter_memory(
            &mut mem,
            &[
                CharacterProfile {
                    name: "Minh".to_string(),
                    traits: Some("nam sinh".to_string()),
                },
                CharacterProfile {
                    name: "Linh".to_string(),
                    traits: Some("đàn chị".to_string()),
                },
            ],
            &[CharacterRelation {
                speaker: "Minh".to_string(),
                listener: "Linh".to_string(),
                self_pronoun: "em".to_string(),
                other_pronoun: "chị".to_string(),
                note: None,
            }],
            &[TurnLineInput {
                sp: Some("Minh".to_string()),
                to: Some("Linh".to_string()),
                src: format!("src-{p}"),
                tr: format!("Chị ơi {p}"),
            }],
            p,
        );
    }
    assert_eq!(mem.characters.len(), 2);
    assert_eq!(mem.relations.len(), 1);
    assert_eq!(mem.recent_turns.len(), 18);
    assert_eq!(mem.recent_turns[0].src, "src-4");

    let prompt = format_chapter_memory_prompt(Some(&mem), "vi", None);
    assert!(prompt.contains("[Character & Pronoun Memory (Cross-Page)]"));
    assert!(prompt.contains("Minh → Linh: tự xưng \"em\", gọi \"chị\""));
    assert!(prompt.contains("[Minh → Linh]"));
}

#[test]
fn page_jump_keeps_earlier_dialogue_in_story_order_without_mutating_memory() {
    let mut memory = ChapterPronounMemory::default();
    let indices = [Some(7), Some(3), Some(1), Some(4)];
    for index in [7, 3, 1, 4] {
        merge_chapter_memory(
            &mut memory,
            &[],
            &[],
            &[TurnLineInput {
                sp: None,
                to: None,
                src: "source".to_string(),
                tr: format!("line-{index}"),
            }],
            index,
        );
    }
    let prev = previous_chapter_page_indices(&indices, Some(4)).unwrap();
    let prev_pages: Vec<usize> = prev.into_iter().map(|i| indices[i].unwrap()).collect();
    assert_eq!(prev_pages, vec![1, 3]);

    let around = format_chapter_memory_prompt(Some(&memory), "vi", Some(4));
    let p1 = around.find("line-1").expect("line-1 present");
    let p3 = around.find("line-3").expect("line-3 present");
    assert!(p1 < p3);
    assert!(!around.contains("line-4"));
    assert!(!around.contains("line-7"));
    assert_eq!(
        format_chapter_memory_prompt(Some(&memory), "en", Some(0)),
        ""
    );

    let turn_pages: Vec<usize> = memory.recent_turns.iter().map(|t| t.page).collect();
    assert_eq!(turn_pages, vec![8, 4, 2, 5]);
    assert_eq!(previous_chapter_page_indices(&indices, None), None);
}

#[test]
fn som_badge_and_append_pronoun_pair_to_guide_format_dedup_and_cap_1200_chars() {
    let top_corner = compute_som_badge_rect(0.01, 0.005, 400.0, 600.0, 22.0, 18.0);
    assert!(top_corner.x >= 1.0 && top_corner.y >= 1.0);

    let added = append_pronoun_pair_to_guide("Kuro → Kuro", "Minh", "Linh", "em", "chị", true);
    assert!(added.contains("Xưng hô: Minh → Linh (xưng \"em\", gọi \"chị\")"));
    assert!(added.contains("Xưng hô: Linh → Minh (xưng \"chị\", gọi \"em\")"));

    let deduped = append_pronoun_pair_to_guide(&added, "Minh", "Linh", "em", "chị", true);
    assert_eq!(deduped, added);

    // Empty name/pronoun returns guide unchanged, and oversized guide truncates at 1200 UTF-16 units.
    assert_eq!(
        append_pronoun_pair_to_guide("Kuro", "  ", "Linh", "em", "chị", false),
        "Kuro"
    );
    let long_guide = "a".repeat(1195);
    let capped = append_pronoun_pair_to_guide(&long_guide, "A", "B", "em", "chị", false);
    assert_eq!(capped.encode_utf16().count(), 1200);
}
