//! Balance Vietnamese manga dialogue across already-fitted line budgets.

use super::vi_compounds::is_vi_compound;
use regex::Regex;
use std::collections::HashSet;
use std::sync::LazyLock;

static WEAK_END: LazyLock<HashSet<&'static str>> = LazyLock::new(|| {
    "của với và từ để vì mà những các một đang sẽ đã khi nếu cho tại về được rất là cái bị phải"
        .split(' ')
        .collect()
});

static JOINED: LazyLock<HashSet<&'static str>> = LazyLock::new(|| {
    [
        "có thể",
        "không thể",
        "không phải",
        "cô ấy",
        "anh ấy",
        "bọn họ",
        "chúng ta",
        "chúng tôi",
        "tất cả",
        "mọi người",
        "bao giờ",
        "tại sao",
        "thế nào",
        "như vậy",
        "làm sao",
        "cái gì",
        "bản thân",
        "sẵn sàng",
        "từ bỏ",
        "nỗi đau",
        "cuộc sống",
        "yên bình",
        "cố gắng",
        "bất cứ",
        "chiến đấu",
        "sức mạnh",
        "lựa chọn",
        "chăm chỉ",
        "cần mẫn",
        "mong muốn",
        "thế kỷ",
        "lễ hội",
        "nóng bừng",
        "rượu giả",
        "hôm nay",
        "bây giờ",
        "lúc nãy",
        "tiểu thư",
        "ở đây",
        "hay là",
        "thế kia",
        "thế thì",
        "có lẽ",
        "không biết",
        "được không",
        "đừng lo",
        "xin lỗi",
        "cảm ơn",
    ]
    .into_iter()
    .collect()
});

static LEADING_PUNCT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[,.;:!?…%”)\]]").unwrap());
static TRAILING_OPEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[(“\[]$").unwrap());
static SENTENCE_END: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[.!?…,:;]$").unwrap());
static TRAIL_PUNCT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[,.;:!?…]+$").unwrap());
static ORPHAN_PUNCT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[!?…]|\.{2,}").unwrap());

fn break_cost(a: &str, b: &str) -> f64 {
    if LEADING_PUNCT.is_match(b) || TRAILING_OPEN.is_match(a) {
        return 20.0;
    }
    if SENTENCE_END.is_match(a) {
        return -0.16;
    }
    let clean_b = TRAIL_PUNCT.replace(b, "");
    let pair = format!("{a} {clean_b}");
    if JOINED.contains(pair.as_str()) || is_vi_compound(pair.as_str()) {
        return 1.6;
    }
    if a == "là" && b != "gì" {
        return 0.12;
    }
    if WEAK_END.contains(a) { 0.65 } else { 0.0 }
}

/// Keep the page fitter in charge of geometry. Only move breaks between whole
/// words at the fitted size, retaining the row count and the original ink budget.
pub fn balance_manga_vi(
    text: &str,
    lines: &[String],
    measure: &dyn Fn(&str) -> f64,
    available: f64,
    row_widths: Option<&[f64]>,
) -> Vec<String> {
    let count = lines.len();
    if !(2..=18).contains(&count)
        || text.contains(['\r', '\n'])
        || !available.is_finite()
        || available <= 0.0
    {
        return lines.to_vec();
    }
    let words: Vec<&str> = text.split_whitespace().collect();
    let n = words.len();
    if n <= count || n > 72 || words.join(" ") != lines.join(" ") {
        return lines.to_vec();
    }
    let lower: Vec<String> = words.iter().map(|w| w.to_lowercase()).collect();
    let widths: Vec<f64> = lines.iter().map(|l| measure(l)).collect();
    if let Some(rw) = row_widths
        && (rw.len() != count || rw.iter().any(|w| !w.is_finite() || *w <= 0.0))
    {
        return lines.to_vec();
    }
    let cap_src = row_widths.unwrap_or(&widths);
    let max_width = cap_src
        .iter()
        .copied()
        .reduce(f64::max)
        .unwrap_or(f64::NEG_INFINITY);
    let cap = available.min(max_width);
    if !cap.is_finite() || cap <= 0.0 {
        return lines.to_vec();
    }
    let mean = widths.iter().sum::<f64>() / count as f64;
    // Taper the ends without wasting the wider center of an oval. The measured
    // row limits below always take priority over this visual preference.
    let profile: Vec<f64> = (0..count)
        .map(|row| {
            if count <= 2 {
                1.0
            } else {
                let t = (2.0 * row as f64 + 1.0 - count as f64) / (count as f64 - 1.0);
                1.0 - 0.38 * t * t
            }
        })
        .collect();
    let scale = mean * count as f64 / profile.iter().sum::<f64>();
    let spans: Vec<Vec<(usize, f64)>> = (0..n)
        .map(|start| {
            let mut options = Vec::new();
            for end in start + 1..=n {
                let width = measure(&words[start..end].join(" "));
                if width > cap + 0.01 {
                    break;
                }
                options.push((end, width));
            }
            options
        })
        .collect();
    let mut prev = vec![vec![-1i16; n + 1]; count];
    let mut costs = vec![f64::INFINITY; n + 1];
    costs[0] = 0.0;
    for row in 0..count {
        let mut next = vec![f64::INFINITY; n + 1];
        let limit = row_widths.map_or(cap, |rw| rw[row]);
        let target = limit.min(profile[row] * scale);
        for start in row..n {
            if !costs[start].is_finite() {
                continue;
            }
            for &(end, width) in &spans[start] {
                if n - end < count - row - 1 {
                    break;
                }
                if width > limit {
                    continue;
                }
                let cut = if end < n {
                    break_cost(&lower[end - 1], &lower[end])
                } else {
                    0.0
                };
                let orphan = if end == n
                    && end == start + 1
                    && width < mean * 0.55
                    && !ORPHAN_PUNCT.is_match(words[start])
                {
                    1.25
                } else {
                    0.0
                };
                let score = costs[start] + 3.0 * ((width - target) / cap).powi(2) + cut + orphan;
                if score < next[end] {
                    next[end] = score;
                    prev[row][end] = start as i16;
                }
            }
        }
        costs = next;
    }
    if !costs[n].is_finite() {
        return lines.to_vec();
    }
    let mut result = vec![String::new(); count];
    let mut end = n;
    for row in (0..count).rev() {
        let start = prev[row][end] as usize;
        result[row] = words[start..end].join(" ");
        end = start;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn char_width(text: &str) -> f64 {
        text.chars().count() as f64
    }

    #[test]
    fn manga_vi_keeps_phrases_together_within_budget() {
        let input: Vec<String> = ["CÔ ẤY SẴN", "SÀNG TỪ", "BỎ TẤT", "CẢ"]
            .into_iter()
            .map(String::from)
            .collect();
        let output = balance_manga_vi(&input.join(" "), &input, &char_width, 10.0, None);
        assert_eq!(output, vec!["CÔ ẤY", "SẴN SÀNG", "TỪ BỎ", "TẤT CẢ"]);
        assert_eq!(output.join(" "), input.join(" "));
        assert!(output.iter().all(|line| char_width(line) <= 10.0));
    }

    #[test]
    fn manga_vi_leaves_explicit_breaks_hyphenation_and_unfit_alone() {
        let lines = vec!["TỪ BỎ".to_owned(), "TẤT CẢ".to_owned()];
        for text in ["TỪ BỎ\nTẤT CẢ", "TỪ BỎ\r\nTẤT CẢ", "TỪ BỎ TẤT-CẢ"] {
            assert_eq!(
                balance_manga_vi(text, &lines, &char_width, 14.0, None),
                lines
            );
        }
        assert_eq!(
            balance_manga_vi(&lines.join(" "), &lines, &char_width, 2.0, None),
            lines
        );
    }

    #[test]
    fn manga_vi_keeps_short_edge_and_respects_row_widths() {
        let input: Vec<String> = [
            "HỰ... SAO",
            "NGƯỜI MÌNH",
            "LẠI NÓNG",
            "BỪNG LÊN",
            "THẾ NÀY...",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        let bands = [9.0, 13.0, 14.0, 12.0, 10.0];
        let result = balance_manga_vi(&input.join(" "), &input, &char_width, 14.0, Some(&bands));
        assert!(
            result
                .iter()
                .zip(bands)
                .all(|(line, band)| char_width(line) <= band)
        );
        assert!(result.iter().any(|line| line.contains("NÓNG BỪNG")));
        assert_eq!(result.join(" "), input.join(" "));
        assert_eq!(
            balance_manga_vi(
                &input.join(" "),
                &input,
                &char_width,
                14.0,
                Some(&[9.0, 12.0])
            ),
            input
        );
    }
}
