//! Two-syllable Vietnamese compound word pairs that read badly when split across lines.

use regex::Regex;
use std::collections::HashSet;
use std::sync::LazyLock;

const WORDS: &str = "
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

const VI_ROWS: &[(char, [char; 6])] = &[
    ('a', ['a', 'à', 'á', 'ả', 'ã', 'ạ']),
    ('â', ['â', 'ầ', 'ấ', 'ẩ', 'ẫ', 'ậ']),
    ('ă', ['ă', 'ằ', 'ắ', 'ẳ', 'ẵ', 'ặ']),
    ('e', ['e', 'è', 'é', 'ẻ', 'ẽ', 'ẹ']),
    ('ê', ['ê', 'ề', 'ế', 'ể', 'ễ', 'ệ']),
    ('i', ['i', 'ì', 'í', 'ỉ', 'ĩ', 'ị']),
    ('o', ['o', 'ò', 'ó', 'ỏ', 'õ', 'ọ']),
    ('ô', ['ô', 'ồ', 'ố', 'ổ', 'ỗ', 'ộ']),
    ('ơ', ['ơ', 'ờ', 'ớ', 'ở', 'ỡ', 'ợ']),
    ('u', ['u', 'ù', 'ú', 'ủ', 'ũ', 'ụ']),
    ('ư', ['ư', 'ừ', 'ứ', 'ử', 'ữ', 'ự']),
    ('y', ['y', 'ỳ', 'ý', 'ỷ', 'ỹ', 'ỵ']),
    ('A', ['A', 'À', 'Á', 'Ả', 'Ã', 'Ạ']),
    ('Â', ['Â', 'Ầ', 'Ấ', 'Ẩ', 'Ẫ', 'Ậ']),
    ('Ă', ['Ă', 'Ằ', 'Ắ', 'Ẳ', 'Ẵ', 'Ặ']),
    ('E', ['E', 'È', 'É', 'Ẻ', 'Ẽ', 'Ẹ']),
    ('Ê', ['Ê', 'Ề', 'Ế', 'Ể', 'Ễ', 'Ệ']),
    ('I', ['I', 'Ì', 'Í', 'Ỉ', 'Ĩ', 'Ị']),
    ('O', ['O', 'Ò', 'Ó', 'Ỏ', 'Õ', 'Ọ']),
    ('Ô', ['Ô', 'Ồ', 'Ố', 'Ổ', 'Ỗ', 'Ộ']),
    ('Ơ', ['Ơ', 'Ờ', 'Ớ', 'Ở', 'Ỡ', 'Ợ']),
    ('U', ['U', 'Ù', 'Ú', 'Ủ', 'Ũ', 'Ụ']),
    ('Ư', ['Ư', 'Ừ', 'Ứ', 'Ử', 'Ữ', 'Ự']),
    ('Y', ['Y', 'Ỳ', 'Ý', 'Ỷ', 'Ỹ', 'Ỵ']),
];

fn decompose_vi(ch: char) -> Option<(char, u8, u8)> {
    for &(base, row) in VI_ROWS {
        for (tone, &c) in row.iter().enumerate() {
            if c == ch {
                let (plain, diac) = match base {
                    'â' => ('a', 1),
                    'ă' => ('a', 2),
                    'ê' => ('e', 1),
                    'ô' => ('o', 1),
                    'ơ' => ('o', 3),
                    'ư' => ('u', 3),
                    'Â' => ('A', 1),
                    'Ă' => ('A', 2),
                    'Ê' => ('E', 1),
                    'Ô' => ('O', 1),
                    'Ơ' => ('O', 3),
                    'Ư' => ('U', 3),
                    other => (other, 0),
                };
                return Some((plain, diac, tone as u8));
            }
        }
    }
    None
}

fn compose_vi(plain: char, diac: u8, tone: u8) -> Option<char> {
    let base = match (plain, diac) {
        (c, 0) => c,
        ('a', 1) => 'â',
        ('a', 2) => 'ă',
        ('e', 1) => 'ê',
        ('o', 1) => 'ô',
        ('o', 3) => 'ơ',
        ('u', 3) => 'ư',
        ('A', 1) => 'Â',
        ('A', 2) => 'Ă',
        ('E', 1) => 'Ê',
        ('O', 1) => 'Ô',
        ('O', 3) => 'Ơ',
        ('U', 3) => 'Ư',
        _ => return None,
    };
    VI_ROWS
        .iter()
        .find(|&&(b, _)| b == base)
        .map(|&(_, row)| row[tone as usize])
}

/// Normalize Vietnamese Latin text (including NFD and mixed sequences like `ơ + \u{0323}`) to NFC.
pub fn normalize_vi_nfc(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if matches!(ch, 'B' | 'b') && chars.get(i + 1) == Some(&'\u{0323}') {
            out.push(if ch == 'B' { 'Ḅ' } else { 'ḅ' });
            i += 2;
            continue;
        }
        if let Some((plain, mut diac, mut tone)) = decompose_vi(ch) {
            let mut j = i + 1;
            while j < chars.len() {
                match chars[j] {
                    '\u{0302}'
                        if diac == 0 && matches!(plain, 'a' | 'e' | 'o' | 'A' | 'E' | 'O') =>
                    {
                        diac = 1;
                    }
                    '\u{0306}' if diac == 0 && matches!(plain, 'a' | 'A') => diac = 2,
                    '\u{031b}' if diac == 0 && matches!(plain, 'o' | 'u' | 'O' | 'U') => {
                        diac = 3;
                    }
                    '\u{0300}' if tone == 0 => tone = 1,
                    '\u{0301}' if tone == 0 => tone = 2,
                    '\u{0309}' if tone == 0 => tone = 3,
                    '\u{0303}' if tone == 0 => tone = 4,
                    '\u{0323}' if tone == 0 => tone = 5,
                    _ => break,
                }
                j += 1;
            }
            if let Some(composed) = compose_vi(plain, diac, tone) {
                out.push(composed);
                i = j;
                continue;
            }
        }
        out.push(ch);
        i += 1;
    }
    out
}

static VI_COMPOUNDS: LazyLock<HashSet<&'static str>> = LazyLock::new(|| {
    WORDS
        .split(['|', '\n'])
        .map(str::trim)
        .filter(|word| word.split(' ').count() == 2)
        .collect()
});

static LEADING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[\p{P}\p{S}]+").unwrap());
static TRAILING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{P}\p{S}]+$").unwrap());

pub fn is_vi_compound(pair: &str) -> bool {
    VI_COMPOUNDS.contains(pair)
}

/// Gap indices (between word `i` and `i + 1`) that fall inside a known pair.
pub fn compound_gaps(text: &str) -> Vec<usize> {
    let words: Vec<String> = text
        .split_whitespace()
        .map(|word| normalize_vi_nfc(&word.to_lowercase()))
        .collect();
    let mut gaps = Vec::new();
    for i in 0..words.len().saturating_sub(1) {
        let a = LEADING.replace(&words[i], "");
        let b = TRAILING.replace(&words[i + 1], "");
        if TRAILING.is_match(&a) || LEADING.is_match(&b) {
            continue;
        }
        let pair = format!("{a} {b}");
        if VI_COMPOUNDS.contains(pair.as_str()) {
            gaps.push(i);
        }
    }
    gaps
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_compound_gaps_with_punctuation_and_nfd() {
        assert_eq!(compound_gaps("CẢM GIÁC CÓ GÌ ĐÓ KHÔNG ỔN...!"), vec![0, 5]);
        assert_eq!(compound_gaps(r#"ĐÓ, LÀ "CẢM GIÁC""#), vec![2]);
        assert_eq!(
            compound_gaps("NẾU CẬU MUỐN CHIẾN ĐẤU THÌ CỨ VIỆC, TÔI KHÔNG NGẠI ĐÂU."),
            vec![3, 6]
        );
        assert_eq!(
            compound_gaps("Đo\u{031b}\u{0323}i đie\u{0302}\u{0300}u đo\u{0301}"),
            vec![1]
        );
        assert_eq!(normalize_vi_nfc("Đơ\u{0323}i"), "Đợi");
        assert_eq!(normalize_vi_nfc("a\u{0323}\u{0302}"), "ậ");
    }
}
