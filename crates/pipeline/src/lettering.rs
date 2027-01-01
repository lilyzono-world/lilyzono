//! Vietnamese phrase balancing and two-syllable compound gap detection for
//! manga lettering.

use icu_normalizer::ComposingNormalizerBorrowed;
use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};
use std::collections::HashSet;
use std::sync::OnceLock;

// Two-syllable Vietnamese words and fixed pairs that read badly when a line
// break separates them. Lower case, NFC. Breaking inside one is still allowed
// when nothing else fits; the balancer only charges it a cost.
const VI_COMPOUNDS_RAW: &str = "
ai cũng|ai đó|an toàn|anh em|anh ấy|anh hùng|anh ta|ăn cơm|ăn uống|ẩn nấp
ba mẹ|bà ấy|bác sĩ|bài học|bàn tay|bạn bè|bảo vệ|bản thân|bao giờ|bao lâu|bao nhiêu|bắt đầu|bắt buộc|bất cứ|bất kỳ|bất ngờ|bất tỉnh|bây giờ|bầu trời|bên cạnh|bên kia|bên này|bên trong|bên ngoài|bí mật|biến mất|biết đâu|biết bao|binh lính|bình an|bình thường|bình tĩnh|bóng tối|bố mẹ|bỗng nhiên|bọn chúng|bọn họ|bọn mình|bọn tao|bọn tôi|buổi sáng|buổi tối|buồn cười|buồn ngủ|bữa ăn|bức tường|bực mình|bỏ đi|bỏ cuộc|bỏ qua|bị thương|bệnh viện
cả hai|các cậu|các người|các ngươi|cái chết|cái gì|cái này|cái đó|cảm giác|cảm thấy|cảm ơn|cảnh báo|cảnh sát|câm miệng|cẩn thận|cần thiết|cấm kỵ|cậu ấy|cậu chủ|cây cối|cha mẹ|chán ghét|chạy trốn|chắc chắn|chẳng hạn|chẳng lẽ|chẳng phải|chân thật|chấp nhận|chết tiệt|chi tiết|chỉ huy|chỉ có|chiến binh|chiến đấu|chiến thắng|chiến tranh|chìa khóa|chịu đựng|chính xác|chính là|chính phủ|cho phép|chờ đã|chờ chút|chú ý|chúc mừng|chúng mày|chúng ta|chúng tôi|chúng nó|chủ nhân|chuẩn bị|chuyện gì|chuyện này|chuyện đó|chưa từng|chứng minh|có điều|có lẽ|có khi|có thể|có vẻ|cô bé|cô gái|cô ấy|cô ta|cô nương|cố gắng|công chúa|công việc|công tử|cơ hội|cơ thể|của mình|cùng nhau|cuộc chiến|cuộc đời|cuộc sống|cứ việc|cứu mạng|cứu giúp|cửa hàng|cửa sổ
dạy dỗ|dám nghĩ|dễ dàng|dễ thương|di chuyển|diễn ra|du lịch|dù sao|dùng lại|dũng cảm|dừng lại|dường như|dữ liệu|dịu dàng
đã từng|đánh bại|đánh nhau|đau đớn|đằng kia|đằng sau|đặc biệt|đâm chém|đầu tiên|đất nước|để ý|đến đây|đi đâu|đi thôi|địa điểm|địa ngục|điên rồ|điều đó|điều gì|điều này|điều kiện|đó là|đội trưởng|đồ ăn|đồ ngốc|đồng đội|đồng hồ|đồng ý|đôi khi|đôi mắt|đúng rồi|đúng vậy|đừng lo|đừng có|đương nhiên|được rồi|được không|đầy đủ|đáng sợ|đáng ghét|đáng yêu|đẹp trai|đứa bé|đứa trẻ|đi học|đi làm|đi ngủ|đàn ông|đàn bà|đối thủ|đối với|đột nhiên|động vật|đường phố
em gái|em trai|em ấy
gan dạ|gần đây|gặp lại|gặp mặt|gia đình|giải quyết|giải thích|giáo viên|giả vờ|giấc mơ|giết chết|giọng nói|giúp đỡ|giống như|gì cơ|gì vậy|gì thế|gọi điện|gục ngã
hai người|hạnh phúc|hắn ta|hành động|hãy xem|hẳn là|hậu quả|hết sức|hiểu rồi|hiện tại|hiệp sĩ|hình như|hoàn toàn|hoàng đế|hoàng tử|học sinh|học viện|hôm nay|hôm qua|hồi nãy|hơi thở|hợp tác|hy vọng|hướng dẫn|hứa hẹn|họ hàng
im lặng|ít nhất|ít ra
kẻ địch|kẻ thù|kết thúc|kết quả|khả năng|khác nhau|khắp nơi|khi nào|khó chịu|khó khăn|khoan đã|khoảnh khắc|khỏe mạnh|không ai|không bao giờ|không biết|không có|không còn|không được|không hề|không phải|không sao|không ổn|không thể|khu rừng|khu vực|kia kìa|kiếm sĩ|kiểm tra|kinh khủng|kỳ lạ|kỷ niệm|kỹ năng
la hét|làm ơn|làm gì|làm sao|làm việc|lãnh đạo|lâu đài|lần này|lần nữa|lần đầu|lập tức|lẽ nào|lên đường|lí do|lý do|liên lạc|linh hồn|lo lắng|loài người|lời nói|lớp học|lúc này|lúc nãy|lúc đó|lựa chọn|lừa dối|lưỡi kiếm|lý tưởng
ma thuật|ma pháp|ma vương|mãi mãi|mạnh mẽ|mau lên|mặc dù|mặt trời|mặt trăng|mẹ kiếp|miễn là|mọi chuyện|mọi người|mọi thứ|một chút|một lần|một mình|một ngày|mục tiêu|muốn nói|mơ ước|mấy người|mệt mỏi|mong muốn|mù quáng
nam nhân|này nhé|nãy giờ|năng lực|năng lượng|nặng nề|nằm mơ|nếu như|nếu vậy|nghe này|nghe nói|nghĩ ngợi|nghiêm túc|ngọn lửa|ngôi nhà|ngôi sao|ngu ngốc|nguy hiểm|nguyên nhân|người đó|người ấy|người này|người kia|người ta|người yêu|ngay cả|ngay lập|ngày mai|ngày hôm|ngạc nhiên|ngăn cản|ngoài ra|ngốc nghếch|nhà vua|nhanh chóng|nhanh lên|nhất định|nhiệm vụ|nhiều lắm|như thế|như vậy|nhưng mà|những gì|nhớ lại|nhỏ bé|nói chuyện|nói dối|nói gì|nói rồi|nỗi đau|nơi này|nơi đây|nữ hoàng|nữ thần|nụ cười
ổn chứ|ổn định|ông ấy|ông già|ở đây|ở đó
phải không|phải rồi|phát hiện|phép thuật|phía sau|phía trước|phiền phức|phòng thủ|phụ nữ|phù thủy|phản bội|phản ứng
quá khứ|quái vật|quan trọng|quan tâm|quân đội|quả nhiên|quả thật|quay lại|quên mất|quyết định|quyền lực|quỷ dữ
rắc rối|rất nhiều|rõ ràng|rồi đấy|rời khỏi|ra ngoài|ra đi|rút lui
sai lầm|sao lại|sao vậy|sát thủ|sẵn sàng|sắp xếp|sau đó|sau này|sinh mạng|sinh vật|sống sót|sợ hãi|suy nghĩ|sức khỏe|sức mạnh|sự thật|số phận|sư phụ|sử dụng
tại sao|tại vì|tạm biệt|tạm thời|tất cả|tấn công|tận hưởng|thành công|thành phố|thánh nữ|thay đổi|thất bại|thật ra|thật sự|thật là|thế giới|thế kỷ|thế này|thế nào|thế thì|thế kia|thế là|thiên tài|thiên thần|thoải mái|thôi nào|thời gian|thú vị|thủ lĩnh|thực ra|thực sự|thức dậy|thương lượng|thưa ngài|tiểu thư|tiếp tục|tìm kiếm|tình cảm|tình yêu|tình huống|tỉnh dậy|tỉnh táo|toàn bộ|tôn trọng|tổ chức|trả lời|trái tim|trận đấu|trẻ con|trên đời|triệu hồi|trò chơi|trong khi|trời ơi|trở lại|trở thành|trước đây|trước mặt|trường học|trưởng thành|tuyệt vời|tuyệt đối|tự do|tự nhiên|từ bỏ|từ đâu|từ đó|tương lai|tưởng tượng|tức giận|tử thần
ủa vậy|uống nước
vài người|vấn đề|vâng ạ|vết thương|về nhà|vì sao|vì vậy|việc gì|việc này|vô dụng|vô ích|vô cùng|vô tình|vũ khí|vui lòng|vui vẻ|vương quốc|vừa rồi|vừa nãy|vượt qua|vị trí
xa lạ|xác nhận|xảy ra|xem này|xin chào|xin lỗi|xinh đẹp|xong rồi|xuất hiện|xung quanh
yên bình|yên tâm|yên lặng|yếu đuối|yêu cầu|yêu quý
";

const WEAK_END: &[&str] = &[
    "của", "với", "và", "từ", "để", "vì", "mà", "những", "các", "một", "đang", "sẽ", "đã", "khi",
    "nếu", "cho", "tại", "về", "được", "rất", "là", "cái", "bị", "phải",
];

const JOINED: &[&str] = &[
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
];

fn vi_compounds() -> &'static HashSet<String> {
    static SET: OnceLock<HashSet<String>> = OnceLock::new();
    SET.get_or_init(|| {
        let nfc = ComposingNormalizerBorrowed::new_nfc();
        VI_COMPOUNDS_RAW
            .split(['|', '\n'])
            .map(|word| nfc.normalize(word.trim()).into_owned())
            .filter(|word| word.split(' ').count() == 2)
            .collect()
    })
}

fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'..='\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

fn trim_js(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

fn split_js_words(s: &str) -> Vec<&str> {
    let trimmed = trim_js(s);
    if trimmed.is_empty() {
        return vec![""];
    }
    let mut words = Vec::new();
    let mut start = None;
    for (idx, c) in trimmed.char_indices() {
        if is_js_whitespace(c) {
            if let Some(begin) = start.take() {
                words.push(&trimmed[begin..idx]);
            }
        } else if start.is_none() {
            start = Some(idx);
        }
    }
    if let Some(begin) = start {
        words.push(&trimmed[begin..]);
    }
    words
}

fn is_punct_or_symbol(c: char) -> bool {
    let gc = CodePointMapData::<GeneralCategory>::new().get(c);
    GeneralCategoryGroup::Punctuation.contains(gc) || GeneralCategoryGroup::Symbol.contains(gc)
}

/// Gap indices (between word `i` and `i + 1`) that fall inside a known
/// two-syllable Vietnamese pair.
pub fn compound_gaps(text: &str) -> Vec<usize> {
    let nfc = ComposingNormalizerBorrowed::new_nfc();
    let compounds = vi_compounds();
    let words: Vec<String> = split_js_words(text)
        .into_iter()
        .map(|word| nfc.normalize(&word.to_lowercase()).into_owned())
        .collect();
    let mut gaps = Vec::new();
    for i in 0..words.len().saturating_sub(1) {
        let a = words[i].trim_start_matches(is_punct_or_symbol);
        let b = words[i + 1].trim_end_matches(is_punct_or_symbol);
        if a.chars().last().is_some_and(is_punct_or_symbol)
            || b.chars().next().is_some_and(is_punct_or_symbol)
        {
            continue;
        }
        let pair = format!("{a} {b}");
        if compounds.contains(&pair) {
            gaps.push(i);
        }
    }
    gaps
}

fn break_cost(a: &str, b: &str) -> f64 {
    if b.chars().next().is_some_and(|c| {
        matches!(
            c,
            ',' | '.' | ';' | ':' | '!' | '?' | '…' | '%' | '”' | ')' | ']'
        )
    }) || a
        .chars()
        .last()
        .is_some_and(|c| matches!(c, '(' | '“' | '['))
    {
        return 20.0;
    }
    if a.chars()
        .last()
        .is_some_and(|c| matches!(c, '.' | '!' | '?' | '…' | ',' | ':' | ';'))
    {
        return -0.16;
    }
    let b_clean = b.trim_end_matches([',', '.', ';', ':', '!', '?', '…']);
    let pair = format!("{a} {b_clean}");
    if JOINED.contains(&pair.as_str()) || vi_compounds().contains(&pair) {
        return 1.6;
    }
    if a == "là" && b != "gì" {
        return 0.12;
    }
    if WEAK_END.contains(&a) { 0.65 } else { 0.0 }
}

/// Rebalances line breaks between whole words for automatic Vietnamese manga
/// lettering while keeping the fitted row count and measured width budget.
pub fn balance_manga_vi(
    text: &str,
    lines: &[String],
    mut measure: impl FnMut(&str) -> f64,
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
    let words = split_js_words(text);
    let n = words.len();
    if n <= count || n > 72 || words.join(" ") != lines.join(" ") {
        return lines.to_vec();
    }
    let lower: Vec<String> = words.iter().map(|w| w.to_lowercase()).collect();
    let widths: Vec<f64> = lines.iter().map(|line| measure(line)).collect();
    if let Some(rw) = row_widths
        && (rw.len() != count || rw.iter().any(|&w| !w.is_finite() || w <= 0.0))
    {
        return lines.to_vec();
    }
    let max_limit =
        row_widths
            .unwrap_or(&widths)
            .iter()
            .copied()
            .fold(f64::NEG_INFINITY, |acc, v| {
                if acc.is_nan() || v.is_nan() {
                    f64::NAN
                } else if v > acc {
                    v
                } else {
                    acc
                }
            });
    let cap = if available.is_nan() || max_limit.is_nan() {
        f64::NAN
    } else {
        available.min(max_limit)
    };
    if cap <= 0.0 || cap.is_nan() {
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
                let t = (2 * row + 1) as f64 - count as f64;
                let norm = t / (count - 1) as f64;
                1.0 - 0.38 * norm * norm
            }
        })
        .collect();
    let profile_sum: f64 = profile.iter().sum();
    let scale = mean * count as f64 / profile_sum;

    let mut spans: Vec<Vec<(usize, f64)>> = Vec::with_capacity(n);
    for start in 0..n {
        let mut options = Vec::new();
        let mut phrase = String::new();
        for (end, word) in words.iter().enumerate().skip(start) {
            if !phrase.is_empty() {
                phrase.push(' ');
            }
            phrase.push_str(word);
            let width = measure(&phrase);
            if width > cap + 0.01 {
                break;
            }
            options.push((end + 1, width));
        }
        spans.push(options);
    }

    let mut prev = vec![vec![-1i16; n + 1]; count];
    let mut costs = vec![f64::INFINITY; n + 1];
    costs[0] = 0.0;
    for (row, prev_row) in prev.iter_mut().enumerate() {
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
                    && !words[start].contains(['!', '?', '…'])
                    && !words[start].contains("..")
                {
                    1.25
                } else {
                    0.0
                };
                let diff = (width - target) / cap;
                let score = costs[start] + 3.0 * diff * diff + cut + orphan;
                if score < next[end] {
                    next[end] = score;
                    prev_row[end] = start as i16;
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
    fn compound_gaps_identifies_two_syllable_vietnamese_pairs() {
        assert_eq!(compound_gaps("CẢM GIÁC CÓ GÌ ĐÓ KHÔNG ỔN...!"), vec![0, 5]);
        assert_eq!(compound_gaps("ĐÓ, LÀ \"CẢM GIÁC\""), vec![2]);
        assert_eq!(
            compound_gaps("NẾU CẬU MUỐN CHIẾN ĐẤU THÌ CỨ VIỆC, TÔI KHÔNG NGẠI ĐÂU."),
            vec![3, 6]
        );
    }

    #[test]
    fn balance_keeps_phrases_together_within_the_fitted_row_budget() {
        let input: Vec<String> = ["CÔ ẤY SẴN", "SÀNG TỪ", "BỎ TẤT", "CẢ"]
            .into_iter()
            .map(String::from)
            .collect();
        let output = balance_manga_vi(&input.join(" "), &input, char_width, 10.0, None);
        assert_eq!(output, vec!["CÔ ẤY", "SẴN SÀNG", "TỪ BỎ", "TẤT CẢ"]);
        assert_eq!(output.join(" "), input.join(" "));
        assert!(output.iter().all(|line| char_width(line) <= 10.0));
    }

    #[test]
    fn balance_leaves_explicit_breaks_hyphenation_and_unfit_input_alone() {
        let lines = vec!["TỪ BỎ".to_string(), "TẤT CẢ".to_string()];
        for text in ["TỪ BỎ\nTẤT CẢ", "TỪ BỎ\r\nTẤT CẢ", "TỪ BỎ TẤT-CẢ"] {
            assert_eq!(
                balance_manga_vi(text, &lines, char_width, 14.0, None),
                lines
            );
        }
        assert_eq!(
            balance_manga_vi(&lines.join(" "), &lines, char_width, 2.0, None),
            lines
        );
    }

    #[test]
    fn balance_keeps_a_short_edge_and_respects_narrow_bands() {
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
        let result = balance_manga_vi(&input.join(" "), &input, char_width, 14.0, Some(&bands));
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
                char_width,
                14.0,
                Some(&[9.0, 12.0])
            ),
            input
        );
    }
}

pub mod balloon_role;
pub mod caption;
pub mod entry_fonts;
pub mod lobe;
pub mod render;
