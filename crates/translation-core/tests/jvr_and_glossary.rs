use lilyzono_translation::glossary_extract::{GlossaryEntryInput, extract_glossary_suggestions};
use lilyzono_translation::jvr_manga::{
    PageEntrySummary, PageSummary, classify_jvr_pronoun_registers, clean_jvr_translation_text,
    detect_jvr_ja_pronoun_cues, detect_jvr_pronoun_drift, has_jvr_english_leak,
    has_jvr_page_repetition_defect, has_jvr_repetition_defect, has_jvr_romaji_dialogue_leak,
    is_jvr_romaji_sfx_leak, lookup_jvr_sfx_hints, repair_jvr_translation_text,
};

fn kv(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
    pairs
        .iter()
        .map(|&(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

fn page(entries: &[(&str, &str)]) -> PageSummary {
    PageSummary {
        entries: entries
            .iter()
            .map(|&(ja, translation)| PageEntrySummary {
                ja: ja.to_string(),
                translation: translation.to_string(),
            })
            .collect(),
    }
}

#[test]
fn jvr_sfx_hints_page_repetition_cleaning_and_ja_cues() {
    assert!(is_jvr_romaji_sfx_leak("Doki"));
    assert!(is_jvr_romaji_sfx_leak("Shiiin!!"));
    assert!(!is_jvr_romaji_sfx_leak("THÌNH THỊCH"));

    let hints = lookup_jvr_sfx_hints(
        &kv(&[("B001", "おはよう"), ("B002", "ドキッ")]),
        &["B002".to_string()],
    );
    assert_eq!(hints.len(), 1);
    assert!(hints[0].contains("THÌNH THỊCH"));

    for defect in [
        "Tôi tôi tôi không biết",
        "Không, không, không thể nào",
        "Anh ơi anh ơi anh ơi",
        "Tôi không biết tôi không biết",
        "Ààààààà!",
        "tôitôitôitôi",
        "Cái gì cái gì cái gì cái gì cái gì cái gì",
    ] {
        assert!(has_jvr_repetition_defect(defect, ""), "{defect}");
    }
    for ok in ["Từ từ thôi!", "RÀO RÀO", "ẦM ẦM ẦM", "Đi đi!"] {
        assert!(!has_jvr_repetition_defect(ok, ""), "{ok}");
    }
    assert!(has_jvr_page_repetition_defect(
        &kv(&[
            ("B001", "Tôi không hiểu đâu"),
            ("B002", "Tôi không hiểu đâu"),
            ("B003", "Tôi không hiểu đâu"),
        ]),
        &kv(&[("B001", "あ"), ("B002", "い"), ("B003", "う")]),
    ));
    assert_eq!(
        clean_jvr_translation_text("  \"Xin chào......\"  "),
        "Xin chào…"
    );

    let ja_cues = detect_jvr_ja_pronoun_cues(&kv(&[
        ("B001", "お姉ちゃん、そっちは大丈夫？"),
        ("B002", "お前も先輩に挨拶しろ"),
        ("B003", "陛下のお通りだ"),
    ]));
    assert!(ja_cues.iter().any(|c| c.contains("chị – em")));
    assert!(ja_cues.iter().any(|c| c.contains("そっち/こっち")));
    assert!(ja_cues.iter().any(|c| c.contains("お前")));
    assert!(ja_cues.iter().any(|c| c.contains("陛下")));
}

#[test]
fn jvr_v2_5_classifies_self_name_catches_stutters_and_repairs_outputs() {
    assert!(
        classify_jvr_pronoun_registers(&["Mẹ ơi, hôm nay bé Hana được giải nhất!".to_string()])
            .contains(&"self-name".to_string())
    );
    assert!(
        !classify_jvr_pronoun_registers(&[
            "Cậu bé chạy nhanh quá!".to_string(),
            "Cô bé đó giỏi lắm!".to_string(),
        ])
        .contains(&"self-name".to_string())
    );

    let cues = detect_jvr_ja_pronoun_cues(&kv(&[
        ("B001", "お嬢様、お義兄さんが来ました"),
        ("B002", "あいつは逃げたぞ"),
    ]));
    assert!(cues.iter().any(|c| c.contains("tiểu thư")));
    assert!(cues.iter().any(|c| c.contains("anh rể")));
    assert!(cues.iter().any(|c| c.contains("thằng đó")));

    assert!(
        detect_jvr_pronoun_drift(
            &[page(&[("諸君", "Tại hạ đa tạ các hạ đã chỉ điểm.")])],
            &kv(&[("B001", "Bạn sao thế?")]),
            &kv(&[("B001", "どうした？")]),
            None,
        )
        .is_some()
    );
    assert!(
        detect_jvr_pronoun_drift(
            &[page(&[("我", "Ta cho ngươi một cơ hội.")])],
            &kv(&[("B001", "Bạn đi đi!")]),
            &kv(&[("B001", "行け！")]),
            None,
        )
        .is_some()
    );

    assert!(has_jvr_repetition_defect("đ-đ-đ-đợi đã!", ""));
    assert!(has_jvr_repetition_defect("k-k-k-không phải!", ""));
    assert!(!has_jvr_repetition_defect("Đ-Đâu phải!", ""));
    assert!(!has_jvr_repetition_defect("Ha ha ha!", "わはは！"));

    assert_eq!(
        repair_jvr_translation_text("Tôi tôi tôi không biết", ""),
        "Tôi không biết"
    );
    assert_eq!(
        repair_jvr_translation_text("Không, không, không thể nào", ""),
        "Không thể nào"
    );
    assert_eq!(repair_jvr_translation_text("Àààààà!", ""), "Ààà!");
    assert_eq!(repair_jvr_translation_text("tôitôitôitôi", ""), "tôi");
    assert_eq!(
        repair_jvr_translation_text("Chị ở đây với em, chị ở đây với em", ""),
        "Chị ở đây với em"
    );
    assert_eq!(
        repair_jvr_translation_text("Từ từ thôi!", ""),
        "Từ từ thôi!"
    );
    assert_eq!(
        repair_jvr_translation_text("Đ-Đâu phải!", ""),
        "Đ-Đâu phải!"
    );
    assert_eq!(
        repair_jvr_translation_text("Ha ha ha!", "ハハハ"),
        "Ha ha ha!"
    );
}

#[test]
fn jvr_v3_blocks_english_romaji_bridged_repeats_and_direct_honorific_drift() {
    assert!(has_jvr_english_leak(
        "Sera, the Lam Khung Thạch should be sleeping deep inside this ruin."
    ));
    assert!(!has_jvr_english_leak(
        "Sera, Lam Khung Thạch hẳn đang ngủ sâu trong phế tích này."
    ));
    assert!(has_jvr_romaji_dialogue_leak("Yaba, phải chạy nhanh lên!"));
    assert!(!has_jvr_romaji_dialogue_leak(
        "Nguy rồi, phải chạy nhanh lên!"
    ));

    let bridged = "Thầy ơi, kiểu kiếm hôm nay của hôm nay thế nào vậy!";
    assert!(has_jvr_repetition_defect(bridged, ""));
    assert_eq!(
        repair_jvr_translation_text(bridged, ""),
        "Thầy ơi, kiểu kiếm hôm nay thế nào vậy!"
    );

    assert!(
        detect_jvr_pronoun_drift(
            &[page(&[("お姉ちゃん", "Chị ơi, ở đây nhé.")])],
            &kv(&[("B001", "Cảm thấy đau à, có lẽ là bên đó chứ?")]),
            &kv(&[("B001", "痛かったの、もしかしてそっち？")]),
            None,
        )
        .is_some()
    );
    assert!(
        detect_jvr_pronoun_drift(
            &[page(&[("兄ちゃん", "Em xin lỗi anh nhé.")])],
            &kv(&[("B001", "Tôi không sao đâu.")]),
            &kv(&[("B001", "大丈夫だから。")]),
            None,
        )
        .is_some()
    );
    assert!(
        detect_jvr_pronoun_drift(
            &[],
            &kv(&[("B001", "Ngài ơi, sứ giả đến rồi.")]),
            &kv(&[("B001", "陛下、使者が参りました。")]),
            None,
        )
        .is_some()
    );
    assert!(
        detect_jvr_pronoun_drift(
            &[],
            &kv(&[("B001", "Thầy ơi, con tập xong rồi.")]),
            &kv(&[("B001", "師匠、終わりました！")]),
            None,
        )
        .is_some()
    );
    assert!(
        detect_jvr_pronoun_drift(
            &[],
            &kv(&[("B001", "Chị ơi đợi nhé!"), ("B002", "Ừ, tớ sẽ đợi ở đây.")]),
            &kv(&[
                ("B001", "お姉ちゃん待って！"),
                ("B002", "うん、ここで待ってるよ。"),
            ]),
            None,
        )
        .is_some()
    );
}

#[test]
fn glossary_suggestions_detect_recurring_terms_and_exclude_existing_lines() {
    let entries = vec![
        GlossaryEntryInput {
            ja: Some("ルフィは強いな".to_string()),
            translation: Some("Tên Luffy mạnh thật đấy!".to_string()),
        },
        GlossaryEntryInput {
            ja: Some("おいルフィ！".to_string()),
            translation: Some("Này Luffy ơi!".to_string()),
        },
        GlossaryEntryInput {
            ja: Some("ゾロさん、こっち".to_string()),
            translation: Some("Anh Zoro ơi, bên này!".to_string()),
        },
        GlossaryEntryInput {
            ja: Some("ゾロさんはすごい".to_string()),
            translation: Some("Chú ý Zoro giỏi quá!".to_string()),
        },
    ];
    let suggestions = extract_glossary_suggestions(&entries, "ゾロさん → Zoro", 12);
    assert_eq!(suggestions.len(), 1);
    assert_eq!(suggestions[0].source, "ルフィ");
    assert_eq!(suggestions[0].target, "Luffy");
    assert_eq!(suggestions[0].count, 2);
}
