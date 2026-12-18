use lilyzono_pipeline::quality::project_quality::{
    PageQualitySnapshot, QualityEntry, QualityIssue, QualityIssueKind, QualityPage,
    check_project_quality, editor_issue_positions,
};

fn dialogue(ja: &str, translation: &str) -> QualityEntry {
    QualityEntry {
        id: None,
        kind: "dialogue".to_string(),
        ja: ja.to_string(),
        translation: translation.to_string(),
        source: [20.0, 22.0, 38.0, 48.0],
        visible: true,
        font_role: None,
        outlined_effect: false,
    }
}

fn edited(entries: Vec<QualityEntry>) -> PageQualitySnapshot {
    PageQualitySnapshot {
        entries,
        ..Default::default()
    }
}

fn reader_check(entries: Vec<QualityEntry>) -> Vec<QualityIssue> {
    check_project_quality(
        &[QualityPage {
            page_index: 6,
            editor: Some(edited(entries)),
        }],
        "",
    )
    .issues
}

#[test]
fn numeric_review_reports_one_changed_value_with_bilingual_context() {
    let entries = vec![
        dialogue("待って", "Chờ đã"),
        dialogue("あと１２分！", "Còn ２１ phút!"),
    ];
    let issues = reader_check(entries);
    assert_eq!(
        issues,
        vec![QualityIssue {
            page_index: 6,
            line_index: Some(1),
            unplaced_index: None,
            excerpt: Some("Còn ２１ phút!".to_string()),
            kind: QualityIssueKind::Number {
                source: "12".to_string(),
                target: "21".to_string(),
            },
        }]
    );
}

#[test]
fn matches_unordered_integers_once_each_including_repeats_and_zero() {
    let issues = reader_check(vec![
        dialogue("３人で２日間", "2 days for 3 people"),
        dialogue("０７分", "7 phút"),
        dialogue("3人で3日間", "4 days for 3 people"),
        dialogue("남은 기회는 0번", "You have 1 try left"),
    ]);
    let summary: Vec<_> = issues
        .into_iter()
        .map(|i| match i.kind {
            QualityIssueKind::Number { source, target } => (i.line_index, source, target),
            other => panic!("expected number issue, got {other:?}"),
        })
        .collect();
    assert_eq!(
        summary,
        vec![
            (Some(2), "3".to_string(), "4".to_string()),
            (Some(3), "0".to_string(), "1".to_string()),
        ]
    );
}

#[test]
fn does_not_infer_numbers_from_formatting_words_codes_or_ambiguous_pairings() {
    let issues = reader_check(vec![
        dialogue("１，２００円です", "Giá 1.200 yên"),
        dialogue("1500円", "Giá 1\u{202f}500 yên"),
        dialogue("重さは２．５キロ", "Nặng 2,50 kg"),
        dialogue("２万円", "20000 yen"),
        dialogue("3000円", "3 nghìn yên"),
        dialogue("午後３時", "Lúc 15 giờ"),
        dialogue("３日後", "Ba ngày nữa"),
        dialogue("二人いる", "There are 2 people"),
        dialogue("3人で2日", "2 days for three people"),
        dialogue("3人で2日", "4 days for 5 people"),
        dialogue("型番A12", "Model B13"),
        dialogue("１２？", "21!"),
    ]);
    assert!(issues.is_empty(), "unexpected issues: {issues:?}");
}

#[test]
fn only_translated_visible_dialogue_gets_numeric_warnings_existing_issues_preserved() {
    let mut hidden = dialogue("あと3回", "4 lần nữa");
    hidden.visible = false;
    let mut free_text = dialogue("あと3回", "4 lần nữa");
    free_text.kind = "free_text".to_string();
    let mut sfx = dialogue("あと3回", "4 lần nữa");
    sfx.font_role = Some("sfx".to_string());
    let mut outlined = dialogue("あと3回", "4 lần nữa");
    outlined.outlined_effect = true;

    let issues = reader_check(vec![
        hidden,
        free_text,
        sfx,
        outlined,
        dialogue("あと3回", ""),
        dialogue("あと3回", "あと4回"),
    ]);
    let summary: Vec<_> = issues.iter().map(|i| (i.line_index, &i.kind)).collect();
    assert_eq!(
        summary,
        vec![
            (Some(4), &QualityIssueKind::Missing),
            (Some(5), &QualityIssueKind::Original),
        ]
    );
}

#[test]
fn review_checks_all_pages_unassigned_lines_and_unprocessed_pages() {
    let mut hidden = dialogue("会いたい", "");
    hidden.visible = false;
    let mut free_text = dialogue("ドン", "");
    free_text.kind = "free_text".to_string();

    let pages = vec![
        QualityPage {
            page_index: 0,
            editor: Some(PageQualitySnapshot {
                entries: vec![
                    dialogue("会いたい", "  "),
                    dialogue("안 녕!", "안녕。"),
                    dialogue("面白い", "That was 面白い!"),
                    dialogue("", "Wait! ﾊｲ"),
                    hidden,
                    free_text,
                    dialogue("！？", "!?"),
                    dialogue("", "A very long English line"),
                    dialogue("It is me.", "IT IS ME!"),
                    dialogue("Nagi", "Nagi"),
                ],
                unplaced: vec!["Next script line".to_string(), "  ".to_string()],
                overflow: vec![4, 7],
                cleanup_skipped: vec![7],
                layout_pending: false,
            }),
        },
        QualityPage {
            page_index: 1,
            editor: Some(PageQualitySnapshot {
                entries: vec![dialogue("またね", "Hẹn gặp lại")],
                unplaced: vec![],
                overflow: vec![0],
                cleanup_skipped: vec![],
                layout_pending: true,
            }),
        },
        QualityPage {
            page_index: 2,
            editor: None,
        },
    ];
    let report = check_project_quality(&pages, "");
    assert_eq!(report.page_count, 3);
    assert_eq!(report.pending_layouts, 1);
    assert_eq!(report.checked_lines, 8);
    let summary: Vec<_> = report
        .issues
        .iter()
        .map(|i| (&i.kind, i.page_index, i.line_index.or(i.unplaced_index)))
        .collect();
    assert_eq!(
        summary,
        vec![
            (&QualityIssueKind::Missing, 0, Some(0)),
            (&QualityIssueKind::Unchanged, 0, Some(1)),
            (&QualityIssueKind::Original, 0, Some(2)),
            (&QualityIssueKind::Original, 0, Some(3)),
            (&QualityIssueKind::Overflow, 0, Some(7)),
            (&QualityIssueKind::Uncleaned, 0, Some(7)),
            (&QualityIssueKind::Unchanged, 0, Some(8)),
            (&QualityIssueKind::Unplaced, 0, Some(0)),
            (&QualityIssueKind::Unopened, 2, None),
        ]
    );
}

#[test]
fn glossary_review_matches_longest_source_first_with_sensible_target_boundaries() {
    let report = check_project_quality(
        &[QualityPage {
            page_index: 4,
            editor: Some(edited(vec![
                dialogue("凪子と話した。", "I spoke to Nagiko."),
                dialogue("凪さんだよ。", "That’s Kanagi."),
                dialogue("凪と凪が話した。", "Nagi talked to his friend."),
                dialogue("玲 is speaking", "Đa\u{0323}i   Linh đang nói."),
                dialogue("Xưng hô: Mai", "Current pronoun"),
                dialogue("曖昧だ", "This is ambiguous"),
                dialogue("Sara is arriving", "Sarah is arriving"),
                dialogue("Saran is arriving", "Saran is here"),
            ])),
        }],
        &[
            "- 凪 -> Nagi",
            "凪子 → Nagiko",
            "玲 => Đại Linh",
            "Xưng hô: Mai → An (xưng \"em\", gọi \"chị\")",
            "曖昧 = Unclear",
            "曖昧 → Ambiguous",
            "Sara → Sara",
            "別名 → Nickname/Alias",
        ]
        .join("\n"),
    );
    let summary: Vec<_> = report
        .issues
        .iter()
        .map(|i| (i.line_index, &i.kind))
        .collect();
    assert_eq!(
        summary,
        vec![
            (
                Some(1),
                &QualityIssueKind::Term {
                    source: "凪".to_string(),
                    target: "Nagi".to_string(),
                }
            ),
            (
                Some(6),
                &QualityIssueKind::Term {
                    source: "Sara".to_string(),
                    target: "Sara".to_string(),
                }
            ),
        ]
    );
}

#[test]
fn renderer_indices_translate_to_editor_rows_across_reordered_or_cloned_blocks() {
    let mut stable = dialogue("雪", "Snow");
    stable.id = Some("snow".to_string());
    let legacy = dialogue("水", "Water");
    let a = dialogue("文", "Text");
    let b = a.clone();
    let rendered = vec![
        stable.clone(),
        dialogue("", "An added effect"),
        legacy.clone(),
        b.clone(),
        a.clone(),
    ];
    let entries = vec![legacy, stable, a, b];
    // Only `rendered[4]` matches `entries[2]` by JS object reference identity.
    let ref_matches = vec![None, None, None, None, Some(2)];
    assert_eq!(
        editor_issue_positions(&entries, &rendered, &ref_matches, &[1, 2, 3, 4, 5, 0, 6, 1]),
        vec![1, 0, 2]
    );
}
