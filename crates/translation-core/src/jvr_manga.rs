use lilyzono_unicode::{is_letter, is_upper_letter, js_is_whitespace, js_trim, js_utf16_len};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

pub const JVR_REPO_URL: &str = "https://github.com/lilyzono-rs/JVR";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct JvrSfxEntry {
    pub ja: &'static str,
    pub vi: &'static str,
    pub nuance: &'static str,
}

// Ported directly from lilyzono-rs/manga-ja-vi/data/sfx_lexicon.json
pub const JVR_ROMAJI_BLACKLIST: &[&str] = &[
    "ko-on",
    "goon",
    "doki",
    "doki-doki",
    "dokidoki",
    "gatan",
    "shiiin",
    "shiin",
    "baki",
    "zaza",
    "zaaa",
    "pachin",
    "gogo",
    "gogogo",
    "kachi",
    "kachiri",
    "chirin",
    "fuwa",
    "saku",
    "pota",
    "kotsu",
    "pasha",
    "shuta",
    "kyu",
    "shupa",
    "gii",
    "gyooo",
    "pishii",
    "pishi",
    "zukyun",
    "bishi",
    "zashu",
    "dosa",
    "ban",
    "pan",
    "piku",
    "niko",
    "niya",
    "kusu",
    "yaba",
    "kuso",
    "nani",
    "chotto",
    "matte",
    "shimatta",
    "uso",
];

const NEAR_REPEAT_CONNECTORS: &[&str] =
    &["của", "và", "là", "ở", "cho", "với", "trong", "đã", "đang"];

const ENGLISH_FUNCTION_WORDS: &[&str] = &[
    "the", "is", "are", "was", "were", "this", "that", "should", "would", "could", "seems",
    "inside", "active", "strong", "with", "from", "have", "has", "been", "will", "your", "they",
    "them", "their", "there", "here", "what", "where", "when", "which", "just", "like", "but",
    "and", "for", "into", "about",
];

const LAUGH_WORDS: &[&str] = &["ha", "hi", "hu", "hê", "hô", "hà", "hì", "khà"];
const LAUGH_OR_INTERJECTION: &[&str] = &[
    "a", "à", "á", "ơ", "ư", "ha", "hi", "hu", "hê", "hô", "hà", "hì", "khà", "không", "khoan",
    "đừng", "đợi", "ầm",
];
const ROMAJI_DIALOGUE_WORDS: &[&str] = &["yaba", "kuso", "shimatta", "chotto", "matte"];

// Ported directly from lilyzono-rs/manga-ja-vi/data/sfx_lexicon.json (105 entries)
pub const JVR_SFX_LEXICON: &[JvrSfxEntry] = &[
    JvrSfxEntry {
        ja: "ドン",
        vi: "RẦM",
        nuance: "Va chạm mạnh, chấn động bất ngờ",
    },
    JvrSfxEntry {
        ja: "ドーン",
        vi: "ẦM!",
        nuance: "Tiếng nổ hoặc cú đánh cực mạnh",
    },
    JvrSfxEntry {
        ja: "バン",
        vi: "ĐÙNG",
        nuance: "Đập bàn, đóng sầm cửa, tiếng súng",
    },
    JvrSfxEntry {
        ja: "バーン",
        vi: "BÙM!",
        nuance: "Nổ lớn, xuất hiện ấn tượng",
    },
    JvrSfxEntry {
        ja: "バキッ",
        vi: "BỐP!",
        nuance: "Đấm trúng mặt hoặc gãy giòn",
    },
    JvrSfxEntry {
        ja: "ボキッ",
        vi: "RẮC!",
        nuance: "Gãy xương, gãy cành cây",
    },
    JvrSfxEntry {
        ja: "ベキッ",
        vi: "RẮC!",
        nuance: "Vỡ, nứt mạnh",
    },
    JvrSfxEntry {
        ja: "ガシャン",
        vi: "XOẢNG!",
        nuance: "Vỡ kính, rơi chén bát",
    },
    JvrSfxEntry {
        ja: "パリーン",
        vi: "CHOANG!",
        nuance: "Kính vỡ tan tành",
    },
    JvrSfxEntry {
        ja: "メキメキ",
        vi: "RĂNG RẮC",
        nuance: "Nứt toác dần, tăng lực",
    },
    JvrSfxEntry {
        ja: "ミシミシ",
        vi: "KẼO KẸT",
        nuance: "Sàn gỗ hoặc cấu trúc sắp gãy",
    },
    JvrSfxEntry {
        ja: "ドサッ",
        vi: "BỊCH!",
        nuance: "Vật nặng rơi xuống đất",
    },
    JvrSfxEntry {
        ja: "ボタッ",
        vi: "BỘP",
        nuance: "Vật nhỏ rơi xuống",
    },
    JvrSfxEntry {
        ja: "ズドン",
        vi: "UỲNH!",
        nuance: "Rơi nặng hoặc pháo nổ",
    },
    JvrSfxEntry {
        ja: "ゴツン",
        vi: "CỐP!",
        nuance: "Cốc đầu, va vào vật cứng",
    },
    JvrSfxEntry {
        ja: "ペシッ",
        vi: "BÉT",
        nuance: "Vỗ nhẹ, tát nhẹ",
    },
    JvrSfxEntry {
        ja: "パシン",
        vi: "CHÁT!",
        nuance: "Cái tát vang dội",
    },
    JvrSfxEntry {
        ja: "ガン",
        vi: "CHOANG",
        nuance: "Đập mạnh vào kim loại hoặc sốc tinh thần",
    },
    JvrSfxEntry {
        ja: "ガツン",
        vi: "BỤP!",
        nuance: "Cú va chạm dứt khoát",
    },
    JvrSfxEntry {
        ja: "ビシッ",
        vi: "PHẠP!",
        nuance: "Đòn đánh sắc gọn, chỉ tay dứt khoát",
    },
    JvrSfxEntry {
        ja: "キンッ",
        vi: "KENG!",
        nuance: "Hai lưỡi kiếm chạm nhau",
    },
    JvrSfxEntry {
        ja: "ギインッ",
        vi: "KENG!!",
        nuance: "Đỡ đòn kim loại nặng",
    },
    JvrSfxEntry {
        ja: "チャリン",
        vi: "LENG KENG",
        nuance: "Tiếng tiền xu rơi",
    },
    JvrSfxEntry {
        ja: "チリン",
        vi: "LENG KENG",
        nuance: "Tiếng chuông gió, chuông nhỏ",
    },
    JvrSfxEntry {
        ja: "チーン",
        vi: "TING!",
        nuance: "Lò nướng xong hoặc cạn lời",
    },
    JvrSfxEntry {
        ja: "ゴーン",
        vi: "BOONG",
        nuance: "Tiếng chuông chùa, chuông lớn ngân vang",
    },
    JvrSfxEntry {
        ja: "カランコロン",
        vi: "LÁCH CÁCH",
        nuance: "Guốc gỗ hoặc chuông cửa kêu",
    },
    JvrSfxEntry {
        ja: "カチッ",
        vi: "TÁCH",
        nuance: "Bật công tắc, đóng chốt",
    },
    JvrSfxEntry {
        ja: "カチリ",
        vi: "TÁCH",
        nuance: "Khớp khóa, kích hoạt bẫy",
    },
    JvrSfxEntry {
        ja: "ガチャ",
        vi: "CẠCH",
        nuance: "Vặn tay nắm cửa",
    },
    JvrSfxEntry {
        ja: "バタン",
        vi: "SẦM!",
        nuance: "Đóng sầm cửa",
    },
    JvrSfxEntry {
        ja: "ギィィ",
        vi: "KÉTTT",
        nuance: "Cánh cửa rỉ sét mở chậm",
    },
    JvrSfxEntry {
        ja: "ピッ",
        vi: "BÍP",
        nuance: "Quẹt thẻ, bấm nút điện tử",
    },
    JvrSfxEntry {
        ja: "プルルル",
        vi: "RENG RENG",
        nuance: "Chuông điện thoại reo",
    },
    JvrSfxEntry {
        ja: "パシャッ",
        vi: "TÁCH",
        nuance: "Tiếng chụp ảnh",
    },
    JvrSfxEntry {
        ja: "ジリリリ",
        vi: "RENG RENG",
        nuance: "Đồng hồ báo thức reo gắt",
    },
    JvrSfxEntry {
        ja: "ガタンゴトン",
        vi: "XÌNH XỊCH",
        nuance: "Tiếng tàu hỏa chạy trên đường ray",
    },
    JvrSfxEntry {
        ja: "ガタン",
        vi: "CỘP",
        nuance: "Tàu xóc hoặc ghế đổ",
    },
    JvrSfxEntry {
        ja: "ゴソゴソ",
        vi: "SOẠT SOẠT",
        nuance: "Lục lọi túi, đồ đạc",
    },
    JvrSfxEntry {
        ja: "ペラッ",
        vi: "SOẠT",
        nuance: "Lật trang sách",
    },
    JvrSfxEntry {
        ja: "シュッ",
        vi: "VÚT",
        nuance: "Vung kiếm hoặc lướt qua nhanh",
    },
    JvrSfxEntry {
        ja: "ブンッ",
        vi: "VỤT!",
        nuance: "Vung tay hoặc kiếm tạo gió mạnh",
    },
    JvrSfxEntry {
        ja: "ザッ",
        vi: "XOẠT",
        nuance: "Bước chân dừng đột ngột, kéo rèm",
    },
    JvrSfxEntry {
        ja: "シュタッ",
        vi: "VỤT",
        nuance: "Tiếp đất nhanh nhẹn",
    },
    JvrSfxEntry {
        ja: "サッ",
        vi: "XOẸT",
        nuance: "Nét vẽ nhanh, tránh né gọn",
    },
    JvrSfxEntry {
        ja: "シュパッ",
        vi: "XOẸT",
        nuance: "Bóng rổ vào lưới, vung kiếm gọn",
    },
    JvrSfxEntry {
        ja: "ビュン",
        vi: "VÚT",
        nuance: "Lao đi tốc độ cao",
    },
    JvrSfxEntry {
        ja: "ヒュー",
        vi: "VÚT",
        nuance: "Gió rít hoặc vật bay vọt",
    },
    JvrSfxEntry {
        ja: "パタパタ",
        vi: "LỘP ĐỘP",
        nuance: "Chạy bước nhỏ vội vã",
    },
    JvrSfxEntry {
        ja: "タタタッ",
        vi: "LỘP CỘP",
        nuance: "Chạy nhanh trên sàn",
    },
    JvrSfxEntry {
        ja: "ダダダッ",
        vi: "RẦM RẬP",
        nuance: "Tiếng chạy dồn dập mạnh",
    },
    JvrSfxEntry {
        ja: "コツコツ",
        vi: "CỘC CỘC",
        nuance: "Tiếng giày gõ nhịp chậm",
    },
    JvrSfxEntry {
        ja: "トコトコ",
        vi: "LỆT XỆT",
        nuance: "Bước đi lon ton",
    },
    JvrSfxEntry {
        ja: "スタスタ",
        vi: "PHĂM PHĂM",
        nuance: "Bước đi dứt khoát",
    },
    JvrSfxEntry {
        ja: "フラフラ",
        vi: "LOẠNG CHOẠNG",
        nuance: "Đi không vững, choáng váng",
    },
    JvrSfxEntry {
        ja: "ヨロヨロ",
        vi: "LẢO ĐẢO",
        nuance: "Sắp ngã vì kiệt sức",
    },
    JvrSfxEntry {
        ja: "キュッ",
        vi: "KÍT",
        nuance: "Giày ma sát trên sàn đấu",
    },
    JvrSfxEntry {
        ja: "ピタッ",
        vi: "KHỰNG",
        nuance: "Dừng lại cái rụp",
    },
    JvrSfxEntry {
        ja: "スッ",
        vi: "NHẸ",
        nuance: "Giơ tay hoặc bước tới êm ru",
    },
    JvrSfxEntry {
        ja: "バッ",
        vi: "PHẮT",
        nuance: "Quay đầu hoặc bật dậy tức thì",
    },
    JvrSfxEntry {
        ja: "ズルッ",
        vi: "TRƯỢT",
        nuance: "Trượt chân ngã",
    },
    JvrSfxEntry {
        ja: "ペコリ",
        vi: "CÚI ĐẦU",
        nuance: "Cúi chào lễ phép",
    },
    JvrSfxEntry {
        ja: "ギロッ",
        vi: "LIẾC SẮC",
        nuance: "Lườm sắc lẹm",
    },
    JvrSfxEntry {
        ja: "クルクル",
        vi: "XOAY TÍT",
        nuance: "Xoay vòng liên tục",
    },
    JvrSfxEntry {
        ja: "バシャッ",
        vi: "TỦM!",
        nuance: "Nước bắn tung tóe",
    },
    JvrSfxEntry {
        ja: "ガキィン",
        vi: "KENG!",
        nuance: "Vũ khí va chạm sắc lạnh",
    },
    JvrSfxEntry {
        ja: "キィン",
        vi: "CHOANG!",
        nuance: "Đỡ đòn kim loại vang dội",
    },
    JvrSfxEntry {
        ja: "カチカチ",
        vi: "LÁCH CÁCH",
        nuance: "Tiếng kim đan hoặc đồng hồ",
    },
    JvrSfxEntry {
        ja: "カチャカチャ",
        vi: "LẠCH CẠCH",
        nuance: "Tiếng sửa chữa kim loại, dụng cụ",
    },
    JvrSfxEntry {
        ja: "コンコン",
        vi: "CỐC CỐC",
        nuance: "Tiếng gõ cửa nhẹ",
    },
    JvrSfxEntry {
        ja: "ゴオオオ",
        vi: "ÙÙÙA!",
        nuance: "Ngọn lửa hoặc gió gào thét dữ dội",
    },
    JvrSfxEntry {
        ja: "スヤァ",
        vi: "KHÒ KHÒ",
        nuance: "Ngủ say êm đềm",
    },
    JvrSfxEntry {
        ja: "チュッ",
        vi: "CHỤT",
        nuance: "Tiếng hôn nhẹ",
    },
    JvrSfxEntry {
        ja: "シーン",
        vi: "IM PHĂNG PHẮC",
        nuance: "Không gian lặng ngắt như tờ",
    },
    JvrSfxEntry {
        ja: "ゴゴゴゴ",
        vi: "ẦM ẦM ẦM",
        nuance: "Áp lực nặng nề, rung chuyển",
    },
    JvrSfxEntry {
        ja: "ザワッ",
        vi: "XÀO XẠC",
        nuance: "Đám đông xôn xao hoặc gió thổi lá",
    },
    JvrSfxEntry {
        ja: "ザワザワ",
        vi: "XÔN XAO",
        nuance: "Tiếng bàn tán rì rầm",
    },
    JvrSfxEntry {
        ja: "キラッ",
        vi: "LÓE SÁNG",
        nuance: "Ánh sáng lóe lên, nụ cười chói",
    },
    JvrSfxEntry {
        ja: "キラキラ",
        vi: "LẤP LÁNH",
        nuance: "Ánh sao, mắt sáng long lanh",
    },
    JvrSfxEntry {
        ja: "ピカッ",
        vi: "LOÉ",
        nuance: "Tia chớp, đèn flash",
    },
    JvrSfxEntry {
        ja: "ポワン",
        vi: "PHỤT SÁNG",
        nuance: "Ánh sáng ma pháp bừng lên dịu nhẹ",
    },
    JvrSfxEntry {
        ja: "ふわっ",
        vi: "PHẬT",
        nuance: "Ánh sáng bừng nhẹ, cảm giác êm dịu",
    },
    JvrSfxEntry {
        ja: "モクモク",
        vi: "NGUN NGÚT",
        nuance: "Khói bốc lên dày đặc",
    },
    JvrSfxEntry {
        ja: "ユラユラ",
        vi: "CHẬP CHỜN",
        nuance: "Ngọn lửa hoặc bóng đổ đung đưa",
    },
    JvrSfxEntry {
        ja: "ドヨーン",
        vi: "U ÁM",
        nuance: "Không khí nặng nề tuyệt vọng",
    },
    JvrSfxEntry {
        ja: "ゾクッ",
        vi: "RÙNG MÌNH",
        nuance: "Sát khí hoặc ớn lạnh sống lưng",
    },
    JvrSfxEntry {
        ja: "ヒヤッ",
        vi: "LẠNH GÁY",
        nuance: "Giật thót vì nguy hiểm",
    },
    JvrSfxEntry {
        ja: "ピリピリ",
        vi: "CĂNG NHƯ DÂY ĐÀN",
        nuance: "Không khí căng thẳng tột độ",
    },
    JvrSfxEntry {
        ja: "ドキッ",
        vi: "THÌNH THỊCH",
        nuance: "Tim đập mạnh vì bất ngờ hoặc rung động",
    },
    JvrSfxEntry {
        ja: "ドキドキ",
        vi: "THÌNH THỊCH",
        nuance: "Hồi hộp, tim đập liên hồi",
    },
    JvrSfxEntry {
        ja: "ズキン",
        vi: "NHÓI",
        nuance: "Đau nhói ở tim hoặc đầu",
    },
    JvrSfxEntry {
        ja: "ビクッ",
        vi: "GIẬT MÌNH",
        nuance: "Hoảng hốt giật thót",
    },
    JvrSfxEntry {
        ja: "ギクッ",
        vi: "CHỘT DẠ",
        nuance: "Bị nói trúng tim đen",
    },
    JvrSfxEntry {
        ja: "ハッ",
        vi: "SỰC NHỚ",
        nuance: "Chợt nhận ra điều gì đó",
    },
    JvrSfxEntry {
        ja: "ガーン",
        vi: "SÉT ĐÁNH",
        nuance: "Sốc nặng, chết lặng",
    },
    JvrSfxEntry {
        ja: "カッ",
        vi: "ĐỎ BỪNG",
        nuance: "Đỏ mặt vì ngượng hoặc nổi giận",
    },
    JvrSfxEntry {
        ja: "イラッ",
        vi: "TỨC ĐỎ MẶT",
        nuance: "Bực mình nổi gân",
    },
    JvrSfxEntry {
        ja: "プルプル",
        vi: "RUN BẦN BẬT",
        nuance: "Run vì sợ hoặc tức",
    },
    JvrSfxEntry {
        ja: "ニコッ",
        vi: "TỦM TỈM",
        nuance: "Mỉm cười tươi",
    },
    JvrSfxEntry {
        ja: "ニヤッ",
        vi: "CƯỜI KHẨY",
        nuance: "Cười nhếch mép đầy ẩn ý",
    },
    JvrSfxEntry {
        ja: "ジトッ",
        vi: "NHÌN CHẰM CHẰM",
        nuance: "Ánh mắt nghi ngờ chán nản",
    },
    JvrSfxEntry {
        ja: "ポカーン",
        vi: "NGÂY NGƯỜI",
        nuance: "Đơ mặt không hiểu gì",
    },
    JvrSfxEntry {
        ja: "ホッ",
        vi: "THỞ PHÀO",
        nuance: "Nhẹ nhõm",
    },
    JvrSfxEntry {
        ja: "ひそひそ",
        vi: "THÌ THẦM",
        nuance: "Nói nhỏ to sau lưng",
    },
    JvrSfxEntry {
        ja: "ボソッ",
        vi: "LẦM BẦM",
        nuance: "Nói khẽ một mình",
    },
    JvrSfxEntry {
        ja: "ブツブツ",
        vi: "LẨM BẨM",
        nuance: "Càm ràm liên tục",
    },
    JvrSfxEntry {
        ja: "クスクス",
        vi: "CƯỜI KHÚC KHÍCH",
        nuance: "Cười thầm",
    },
    JvrSfxEntry {
        ja: "ふっ",
        vi: "Phì.",
        nuance: "Bật cười nhẹ trong mũi",
    },
    JvrSfxEntry {
        ja: "はぁ",
        vi: "Haizz…",
        nuance: "Thở dài",
    },
    JvrSfxEntry {
        ja: "ゴクッ",
        vi: "Ực.",
        nuance: "Nuốt nước bọt khan",
    },
    JvrSfxEntry {
        ja: "ヒソヒソ",
        vi: "XÌ XẦM",
        nuance: "Bàn tán nhỏ",
    },
    JvrSfxEntry {
        ja: "ワーワー",
        vi: "NHÁO NHÀO",
        nuance: "La ó ầm ĩ",
    },
    JvrSfxEntry {
        ja: "ギャーギャー",
        vi: "OAI OÁI",
        nuance: "La hét ầm ĩ",
    },
    JvrSfxEntry {
        ja: "ざああ",
        vi: "RÀO RÀO",
        nuance: "Mưa lớn xối xả",
    },
    JvrSfxEntry {
        ja: "ポタッ",
        vi: "TÍ TÁCH",
        nuance: "Giọt nước hoặc nước mắt rơi",
    },
    JvrSfxEntry {
        ja: "ポツポツ",
        vi: "LỘP ĐỘP",
        nuance: "Mưa bắt đầu rơi thưa",
    },
    JvrSfxEntry {
        ja: "ビュービュー",
        vi: "VI VU",
        nuance: "Gió thổi mạnh",
    },
    JvrSfxEntry {
        ja: "ゴロゴロ",
        vi: "Ì ẦM",
        nuance: "Tiếng sấm rền",
    },
    JvrSfxEntry {
        ja: "パチパチ",
        vi: "TÍ TÁCH",
        nuance: "Lửa trại cháy nổ lép bép",
    },
    JvrSfxEntry {
        ja: "シューッ",
        vi: "XÌII",
        nuance: "Hơi nước xì ra",
    },
    JvrSfxEntry {
        ja: "プシュー",
        vi: "XÌ HƠI",
        nuance: "Cửa tàu đóng mở xả khí",
    },
    JvrSfxEntry {
        ja: "サクッ",
        vi: "RỤM",
        nuance: "Cắn đồ chiên/bánh giòn tan",
    },
    JvrSfxEntry {
        ja: "シャカシャカ",
        vi: "XOÈT XOÈT",
        nuance: "Đánh kem, xào nấu nhanh",
    },
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageEntrySummary {
    #[serde(default)]
    pub ja: String,
    #[serde(default)]
    pub translation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageSummary {
    #[serde(default)]
    pub entries: Vec<PageEntrySummary>,
}

fn collapse_whitespace(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_ws = false;
    for ch in s.chars() {
        if js_is_whitespace(ch) {
            if !in_ws {
                out.push(' ');
                in_ws = true;
            }
        } else {
            out.push(ch);
            in_ws = false;
        }
    }
    out
}

fn replace_punct_runs(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '.' || ch == '!' || ch == '?' {
            let mut count = 1usize;
            while chars.peek() == Some(&ch) {
                chars.next();
                count += 1;
            }
            if count >= 4 {
                match ch {
                    '.' => out.push('…'),
                    '!' => out.push_str("!!"),
                    '?' => out.push_str("??"),
                    _ => unreachable!(),
                }
            } else {
                for _ in 0..count {
                    out.push(ch);
                }
            }
        } else {
            out.push(ch);
        }
    }
    out
}

/// Clean minor formatting/punctuation noise produced by local models.
pub fn clean_jvr_translation_text(text: &str) -> String {
    let mut out = collapse_whitespace(js_trim(text));
    if out.len() >= 2
        && out.starts_with('"')
        && out.ends_with('"')
        && !out[1..out.len() - 1].contains('"')
    {
        out = js_trim(&out[1..out.len() - 1]).to_string();
    }
    let replaced = replace_punct_runs(&out);
    js_trim(&replaced).to_string()
}

fn is_kanji_char(ch: char) -> bool {
    matches!(ch, '\u{4e00}'..='\u{9faf}' | '\u{3400}'..='\u{4dbf}')
}

fn is_kana_sfx_char(ch: char) -> bool {
    matches!(
        ch,
        '\u{3041}'..='\u{3096}'
            | '\u{30a1}'..='\u{30fa}'
            | 'ー'
            | '!'
            | '！'
            | '?'
            | '？'
            | '…'
            | '・'
            | '〜'
            | '~'
    ) || js_is_whitespace(ch)
}

fn is_kana_for_count(ch: char) -> bool {
    matches!(ch, '\u{3041}'..='\u{3096}' | '\u{30a1}'..='\u{30fa}' | 'ー')
}

fn is_short_kana_sfx_source(ja_source: &str) -> bool {
    let trimmed = js_trim(ja_source);
    if trimmed.is_empty()
        || js_utf16_len(trimmed) > 12
        || trimmed.chars().any(is_kanji_char)
        || !trimmed.chars().all(is_kana_sfx_char)
    {
        return false;
    }
    trimmed.chars().filter(|&c| is_kana_for_count(c)).count() >= 2
}

struct TokenSpan<'a> {
    lower: String,
    start: usize,
    end: usize,
    _raw: &'a str,
}

fn extract_letter_spans(s: &str) -> Vec<TokenSpan<'_>> {
    let mut spans = Vec::new();
    let mut start: Option<usize> = None;
    for (idx, ch) in s.char_indices() {
        if is_letter(ch) {
            if start.is_none() {
                start = Some(idx);
            }
        } else if let Some(st) = start.take() {
            let slice = &s[st..idx];
            spans.push(TokenSpan {
                lower: slice.to_lowercase(),
                start: st,
                end: idx,
                _raw: slice,
            });
        }
    }
    if let Some(st) = start {
        let slice = &s[st..];
        spans.push(TokenSpan {
            lower: slice.to_lowercase(),
            start: st,
            end: s.len(),
            _raw: slice,
        });
    }
    spans
}

fn extract_lower_tokens(lower: &str) -> Vec<String> {
    extract_letter_spans(lower)
        .into_iter()
        .map(|s| s.lower)
        .collect()
}

fn is_js_line_terminator(ch: char) -> bool {
    matches!(ch, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn has_ja_triple(ja_trim: &str) -> bool {
    // JS: /(.)\1{2,}|(.{2,3})\2{2,}/u
    let chars: Vec<char> = ja_trim.chars().collect();
    for i in 0..chars.len() {
        if is_js_line_terminator(chars[i]) {
            continue;
        }
        if i + 2 < chars.len() && chars[i] == chars[i + 1] && chars[i] == chars[i + 2] {
            return true;
        }
        for len in [2usize, 3] {
            if i + 3 * len <= chars.len() {
                let pat = &chars[i..i + len];
                if !pat.iter().copied().any(is_js_line_terminator)
                    && pat == &chars[i + len..i + 2 * len]
                    && pat == &chars[i + 2 * len..i + 3 * len]
                {
                    return true;
                }
            }
        }
    }
    false
}

fn has_ja_dup_clause(ja_trim: &str) -> bool {
    // JS: /(.{4,})\1/u
    let chars: Vec<char> = ja_trim.chars().collect();
    for i in 0..chars.len() {
        let max_len = (chars.len() - i) / 2;
        for len in 4..=max_len {
            let pat = &chars[i..i + len];
            if pat.iter().copied().any(is_js_line_terminator) {
                break;
            }
            if pat == &chars[i + len..i + 2 * len] {
                return true;
            }
        }
    }
    false
}

fn has_ja_laugh(ja_trim: &str) -> bool {
    const PATTERNS: &[&str] = &[
        "ハハ", "フフ", "ホホ", "アハ", "クス", "はは", "ふふ", "わは", "あは", "くす", "へへ",
        "笑",
    ];
    PATTERNS.iter().any(|p| ja_trim.contains(p))
}

fn find_six_letter_repeat(s: &str) -> Option<(usize, usize)> {
    // JS: /(\p{L})\1{5,}/iu
    let mut prev_lower: Option<String> = None;
    let mut run_start = 0usize;
    let mut run_count = 0usize;
    for (idx, ch) in s.char_indices() {
        if is_letter(ch) {
            let low = ch.to_lowercase().to_string();
            if prev_lower.as_deref() == Some(low.as_str()) {
                run_count += 1;
            } else {
                if run_count >= 6 {
                    return Some((run_start, idx));
                }
                prev_lower = Some(low);
                run_start = idx;
                run_count = 1;
            }
        } else {
            if run_count >= 6 {
                return Some((run_start, idx));
            }
            prev_lower = None;
            run_count = 0;
        }
    }
    if run_count >= 6 {
        return Some((run_start, s.len()));
    }
    None
}

fn find_syllable_loop_in_token(token: &str) -> Option<(usize, usize, usize)> {
    // JS: /(\p{L}{2,4})\1{3,}/iu (greedy {2,4} at leftmost start)
    let indices: Vec<(usize, char)> = token.char_indices().collect();
    let lowers: Vec<String> = indices
        .iter()
        .map(|&(_, c)| c.to_lowercase().to_string())
        .collect();
    let n = indices.len();
    for start in 0..n {
        for len in (2..=4).rev() {
            if start + len * 4 > n {
                continue;
            }
            let unit = &lowers[start..start + len];
            let mut reps = 1usize;
            while start + (reps + 1) * len <= n
                && &lowers[start + reps * len..start + (reps + 1) * len] == unit
            {
                reps += 1;
            }
            if reps >= 4 {
                let byte_start = indices[start].0;
                let byte_unit_end = indices[start + len].0;
                let end_char = start + reps * len;
                let byte_end = if end_char < n {
                    indices[end_char].0
                } else {
                    token.len()
                };
                return Some((byte_start, byte_unit_end, byte_end));
            }
        }
    }
    None
}

/// Detect degenerate word, phrase, or syllable repetition loops in a Vietnamese line.
pub fn has_jvr_repetition_defect(vi_text: &str, ja_source: &str) -> bool {
    let cleaned = clean_jvr_translation_text(vi_text);
    if cleaned.is_empty() {
        return false;
    }
    let lower = cleaned.to_lowercase();
    if JVR_SFX_LEXICON
        .iter()
        .any(|e| js_trim(e.vi).to_lowercase() == lower)
    {
        return false;
    }

    let ja_trim = js_trim(ja_source);
    let ja_triple = has_ja_triple(ja_trim);
    let ja_dup_clause = has_ja_dup_clause(ja_trim);
    let ja_laugh = has_ja_laugh(ja_trim);

    if find_six_letter_repeat(&cleaned).is_some() {
        return true;
    }
    if !ja_laugh
        && extract_letter_spans(&cleaned)
            .iter()
            .any(|sp| find_syllable_loop_in_token(&cleaned[sp.start..sp.end]).is_some())
    {
        return true;
    }

    let tokens = extract_lower_tokens(&lower);
    if tokens.is_empty() {
        return false;
    }

    let short_sfx = is_short_kana_sfx_source(ja_source) && tokens.len() <= 4;
    let uppercase_sfx = cleaned == cleaned.to_uppercase();
    let mut run = 1usize;
    for i in 1..tokens.len() {
        if tokens[i] == tokens[i - 1] {
            run += 1;
            if run >= 4 {
                return true;
            }
            let tok = tokens[i].as_str();
            let laugh_ok = ja_laugh && LAUGH_WORDS.contains(&tok);
            let sfx_ok = (tok == "ầm" && tokens.len() <= 4 && uppercase_sfx) || short_sfx;
            if run >= 3
                && !(ja_triple && LAUGH_OR_INTERJECTION.contains(&tok))
                && !laugh_ok
                && !sfx_ok
            {
                return true;
            }
        } else {
            run = 1;
        }
    }

    // Repeated 2-word phrases occurring 3+ times consecutively
    if tokens.len() >= 6 {
        for i in 0..=tokens.len() - 6 {
            if tokens[i] == tokens[i + 2]
                && tokens[i + 1] == tokens[i + 3]
                && tokens[i] == tokens[i + 4]
                && tokens[i + 1] == tokens[i + 5]
            {
                return true;
            }
        }
    }

    // Repeated 2-word near-repeats bridged by one connector word
    if tokens.len() >= 5 {
        for i in 0..=tokens.len() - 5 {
            if NEAR_REPEAT_CONNECTORS.contains(&tokens[i + 2].as_str())
                && tokens[i] == tokens[i + 3]
                && tokens[i + 1] == tokens[i + 4]
            {
                return true;
            }
        }
    }

    // Repeated 3-8 word phrases occurring 2+ times consecutively
    if !ja_dup_clause {
        for len in 3..=8 {
            if tokens.len() < 2 * len {
                continue;
            }
            for i in 0..=tokens.len() - 2 * len {
                if tokens[i..i + len] == tokens[i + len..i + 2 * len] {
                    return true;
                }
            }
        }
    }

    if tokens.len() >= 10 {
        let unique: HashSet<&str> = tokens.iter().map(String::as_str).collect();
        let unique_ratio = unique.len() as f64 / tokens.len() as f64;
        if unique_ratio < 0.42 {
            return true;
        }
    }

    false
}

/// Detect English sentences or untranslated ASCII clauses inside Vietnamese output.
pub fn has_jvr_english_leak(vi_text: &str) -> bool {
    let cleaned = clean_jvr_translation_text(vi_text);
    if cleaned.is_empty() {
        return false;
    }
    let words = extract_lower_tokens(&cleaned.to_lowercase());
    if words.len() < 4 {
        return false;
    }
    if cleaned.is_ascii() && cleaned != cleaned.to_uppercase() {
        return true;
    }
    let mut en_hits = 0usize;
    for w in &words {
        if ENGLISH_FUNCTION_WORDS.contains(&w.as_str()) {
            en_hits += 1;
            if en_hits >= 2 {
                return true;
            }
        }
    }
    false
}

/// Detect untranslated Japanese romaji interjections inside Vietnamese dialogue.
pub fn has_jvr_romaji_dialogue_leak(vi_text: &str) -> bool {
    extract_lower_tokens(&vi_text.to_lowercase())
        .iter()
        .any(|t| ROMAJI_DIALOGUE_WORDS.contains(&t.as_str()))
}

/// Collapse accidental decoder word, syllable, or clause loops while keeping valid manga phrasing intact.
pub fn repair_jvr_translation_text(vi_text: &str, ja_source: &str) -> String {
    let mut s = clean_jvr_translation_text(vi_text);
    if s.is_empty() {
        return String::new();
    }

    while let Some((start, end)) = find_six_letter_repeat(&s) {
        let first_three: String = s[start..end].chars().take(3).collect();
        s.replace_range(start..end, &first_three);
    }

    let ja_trim = js_trim(ja_source);
    let ja_triple = has_ja_triple(ja_trim);
    let ja_dup_clause = has_ja_dup_clause(ja_trim);
    let ja_laugh = has_ja_laugh(ja_trim);
    let short_kana = is_short_kana_sfx_source(ja_source);

    if !ja_laugh {
        let mut rebuilt = String::with_capacity(s.len());
        let mut cursor = 0usize;
        for sp in extract_letter_spans(&s) {
            rebuilt.push_str(&s[cursor..sp.start]);
            let mut cur = s[sp.start..sp.end].to_string();
            while let Some((b_start, b_unit_end, b_end)) = find_syllable_loop_in_token(&cur) {
                let replacement = cur[b_start..b_unit_end].to_string();
                cur.replace_range(b_start..b_end, &replacement);
            }
            rebuilt.push_str(&cur);
            cursor = sp.end;
        }
        rebuilt.push_str(&s[cursor..]);
        s = rebuilt;
    }

    if !ja_dup_clause {
        loop {
            let spans = extract_letter_spans(&s);
            let mut replaced = false;
            'outer: for n in (3..=8).rev() {
                if spans.len() < n * 2 {
                    continue;
                }
                for start in 0..=spans.len() - n * 2 {
                    let matches =
                        (0..n).all(|k| spans[start + k].lower == spans[start + n + k].lower);
                    if matches {
                        let cut_start = spans[start + n - 1].end;
                        let cut_end = spans[start + n * 2 - 1].end;
                        s.replace_range(cut_start..cut_end, "");
                        replaced = true;
                        break 'outer;
                    }
                }
            }
            if !replaced {
                break;
            }
        }
    }

    loop {
        let spans = extract_letter_spans(&s);
        let short_sfx = short_kana && spans.len() <= 4;
        let uppercase_sfx = s == s.to_uppercase();
        let mut replaced = false;
        let mut i = 0usize;
        while i < spans.len() {
            let mut j = i + 1;
            while j < spans.len() && spans[j].lower == spans[i].lower {
                j += 1;
            }
            let run = j - i;
            if run >= 3 {
                let word = spans[i].lower.as_str();
                let laugh_tok = LAUGH_WORDS.contains(&word);
                let interjection = LAUGH_OR_INTERJECTION.contains(&word) || laugh_tok;
                let sfx_ok = (word == "ầm" && spans.len() <= 4 && uppercase_sfx) || short_sfx;
                let keep_triple = (ja_triple && interjection) || (ja_laugh && laugh_tok) || sfx_ok;
                let exempt = run < 4 && keep_triple;
                if !exempt {
                    let keep_end = if keep_triple {
                        spans[i + 2].end
                    } else {
                        spans[i].end
                    };
                    s.replace_range(keep_end..spans[j - 1].end, "");
                    replaced = true;
                    break;
                }
            }
            i = j;
        }
        if !replaced {
            break;
        }
    }

    // Collapse bridged 2-word near-repeats ("hôm nay của hôm nay" -> "hôm nay")
    loop {
        let spans = extract_letter_spans(&s);
        let mut replaced = false;
        if spans.len() >= 5 {
            for i in 0..spans.len() - 4 {
                if NEAR_REPEAT_CONNECTORS.contains(&spans[i + 2].lower.as_str())
                    && spans[i].lower == spans[i + 3].lower
                    && spans[i + 1].lower == spans[i + 4].lower
                {
                    s.replace_range(spans[i + 1].end..spans[i + 4].end, "");
                    replaced = true;
                    break;
                }
            }
        }
        if !replaced {
            break;
        }
    }

    clean_jvr_translation_text(&s)
}

/// Check single-line and cross-bubble copy-paste repetition defects across a page.
pub fn has_jvr_page_repetition_defect(
    translations: &[(String, String)],
    source: &[(String, String)],
) -> bool {
    let source_map: HashMap<&str, &str> = source
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    let mut seen_outputs: HashMap<String, HashSet<String>> = HashMap::new();
    for (key, vi) in translations {
        let ja = source_map.get(key.as_str()).copied().unwrap_or("");
        if has_jvr_repetition_defect(vi, ja) {
            return true;
        }
        let norm_vi = clean_jvr_translation_text(vi).to_lowercase();
        let norm_ja = js_trim(ja);
        if js_utf16_len(&norm_vi) >= 6 && !norm_ja.is_empty() {
            let set = seen_outputs.entry(norm_vi).or_default();
            set.insert(norm_ja.to_string());
            if set.len() >= 3 {
                return true;
            }
        }
    }
    false
}

const JA_PRONOUN_CUES: &[(&[&str], &str)] = &[
    (
        &["お姉ちゃん", "姉さん", "姉貴", "お姉様"],
        "Chị ruột (お姉ちゃん/姉さん): xưng nhất quán \"chị – em\" (KHÔNG dùng \"tớ\" hay \"tôi\")",
    ),
    (
        &["お兄ちゃん", "兄さん", "兄ちゃん", "兄貴", "お兄様"],
        "Anh ruột (お兄ちゃん/兄さん): xưng nhất quán \"anh – em\" (KHÔNG dùng \"tớ\" hay \"tôi\")",
    ),
    (
        &["お義兄さん", "お義姉さん"],
        "Anh/chị dâu rể (お義兄さん/お義姉さん): xưng \"em – anh rể / chị dâu\"",
    ),
    (
        &["先輩"],
        "Đàn anh/đàn chị (先輩): gọi tự nhiên \"anh / chị\" (xưng \"em\"), KHÔNG dịch cứng \"Tiền bối\"",
    ),
    (
        &["師匠"],
        "Sư phụ (師匠): PHẢI gọi \"sư phụ\", đệ tử xưng \"con / trò – sư phụ\", KHÔNG đổi thành \"thầy\"",
    ),
    (
        &["先生"],
        "Thầy/cô giáo (先生): xưng \"em / con – thầy / cô\"",
    ),
    (
        &["お母さん", "母さん", "ママ", "お父さん", "父さん", "パパ"],
        "Gia đình: xưng \"con – mẹ / bố\", tránh \"tôi\"",
    ),
    (
        &["おじいちゃん", "おばあちゃん"],
        "Ông bà: xưng \"cháu – ông / bà\", KHÔNG dùng \"tôi\"",
    ),
    (
        &["おじさん", "おばさん"],
        "Cô/dì/chú/bác (おじさん/おばさん): gọi \"dì / cô / chú / bác\", tự xưng \"cháu\", KHÔNG dùng \"tôi\"",
    ),
    (
        &["陛下"],
        "Hoàng đế/Quốc vương (陛下): PHẢI gọi \"bệ hạ\", bề tôi tự xưng \"thần\", đáp lệnh \"Tuân chỉ!\"",
    ),
    (
        &["殿下"],
        "Hoàng tử/Công chúa (殿下): PHẢI gọi \"điện hạ\", tự xưng \"thần\"",
    ),
    (
        &["お嬢様", "若様", "旦那様"],
        "Chủ – tớ/quý tộc (お嬢様/若様/旦那様): \"tiểu thư / thiếu gia / lão gia – tôi / thần\"",
    ),
    (
        &["姫様", "様"],
        "Tôn kính/quý tộc (様): \"tôi / thần – tiểu thư / ngài / công chúa\"",
    ),
    (
        &["お前", "てめえ", "貴様"],
        "Giọng cộc cằn/đối đầu (お前/てめえ/貴様): dùng \"tao – mày\" hoặc \"ta – ngươi\", tránh \"bạn / cậu\"",
    ),
    (
        &["あいつ", "こいつ", "そいつ"],
        "Ngôi 3 thân mật/suồng sã (あいつ/こいつ): dịch theo vai vế người nói (\"cậu ấy / hắn / thằng đó / nhỏ đó\"), tránh dịch cứng \"anh ta / cô ta\"",
    ),
    (
        &["俺"],
        "Ngôi 1 nam thân mật/suồng sã (俺): \"tớ\", \"tao\", \"anh\" hoặc \"tôi\" tùy quan hệ",
    ),
    (
        &["僕"],
        "Ngôi 1 nam nhẹ nhàng/lịch sự (僕): \"tớ\", \"mình\", \"em\" hoặc \"tôi\"",
    ),
    (
        &["わし", "拙者", "余", "朕"],
        "Ngôi 1 cổ phong/trưởng bối (わし/拙者/朕): \"ta\", \"lão phu\", \"tại hạ\", \"trẫm\"",
    ),
    (
        &["そっち", "こっち"],
        "そっち/こっち: đổi sang đại từ người đối diện (\"chị / em / anh / cậu / cháu\"), TUYỆT ĐỐI KHÔNG dịch \"bên đó / bên này\"",
    ),
];

/// Scan current page Japanese lines for relationship/register cues to anchor Vietnamese pronouns.
pub fn detect_jvr_ja_pronoun_cues(source: &[(String, String)]) -> Vec<String> {
    let joined: String = source
        .iter()
        .map(|(_, v)| v.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if js_trim(&joined).is_empty() {
        return Vec::new();
    }
    let mut hits = Vec::new();
    for (patterns, hint) in JA_PRONOUN_CUES {
        if patterns.iter().any(|p| joined.contains(p)) {
            hits.push(format!("- {hint}"));
            if hits.len() >= 8 {
                break;
            }
        }
    }
    hits
}

fn eat_opt_sep(b: &[u8], i: usize) -> usize {
    if i < b.len() && (b[i] == b'-' || b[i] == b' ') {
        i + 1
    } else {
        i
    }
}

fn eat_plus(b: &[u8], mut i: usize, ch: u8) -> Option<usize> {
    if i >= b.len() || b[i] != ch {
        return None;
    }
    while i < b.len() && b[i] == ch {
        i += 1;
    }
    Some(i)
}

fn match_stretched_romaji(s: &str) -> bool {
    let b = s.as_bytes();
    let end = b.len();
    let starts_with = |pos: usize, pat: &[u8]| -> Option<usize> {
        if pos + pat.len() <= end && &b[pos..pos + pat.len()] == pat {
            Some(pos + pat.len())
        } else {
            None
        }
    };
    let tail_char =
        |pos: Option<usize>, ch: u8| -> bool { pos.is_some_and(|p| p + 1 == end && b[p] == ch) };
    let at_end = |pos: Option<usize>| -> bool { pos == Some(end) };

    // ko[- ]?o+n | go[- ]?o+n
    if let Some(p) = starts_with(0, b"ko").or_else(|| starts_with(0, b"go"))
        && tail_char(eat_plus(b, eat_opt_sep(b, p), b'o'), b'n')
    {
        return true;
    }
    // do[- ]?ki(?:[- ]?do[- ]?ki)?
    if let Some(p) = starts_with(0, b"do")
        && let Some(p2) = starts_with(eat_opt_sep(b, p), b"ki")
    {
        if p2 == end {
            return true;
        }
        if let Some(p3) = starts_with(eat_opt_sep(b, p2), b"do")
            && starts_with(eat_opt_sep(b, p3), b"ki") == Some(end)
        {
            return true;
        }
    }
    // ga[- ]?ta+n | su[- ]?ta+n
    if let Some(p) = starts_with(0, b"ga").or_else(|| starts_with(0, b"su"))
        && let Some(p2) = starts_with(eat_opt_sep(b, p), b"t")
        && tail_char(eat_plus(b, p2, b'a'), b'n')
    {
        return true;
    }
    // sh+i+n
    if let Some(p) = starts_with(0, b"s")
        && let Some(p2) = eat_plus(b, p, b'h')
        && tail_char(eat_plus(b, p2, b'i'), b'n')
    {
        return true;
    }
    // ba[- ]?ki+
    if let Some(p) = starts_with(0, b"ba")
        && let Some(p2) = starts_with(eat_opt_sep(b, p), b"k")
        && at_end(eat_plus(b, p2, b'i'))
    {
        return true;
    }
    // za[- ]?za+ | fu[- ]?wa+ | gi[- ]?ra+
    for (head, mid, rep) in [
        (&b"za"[..], b'z', b'a'),
        (b"fu", b'w', b'a'),
        (b"gi", b'r', b'a'),
    ] {
        if let Some(p) = starts_with(0, head) {
            let p2 = eat_opt_sep(b, p);
            if p2 < end && b[p2] == mid && at_end(eat_plus(b, p2 + 1, rep)) {
                return true;
            }
        }
    }
    // bu[- ]?wa+
    if let Some(p) = starts_with(0, b"bu")
        && let Some(p2) = starts_with(eat_opt_sep(b, p), b"w")
        && at_end(eat_plus(b, p2, b'a'))
    {
        return true;
    }
    // pa[- ]?chi+n
    if let Some(p) = starts_with(0, b"pa")
        && let Some(p2) = starts_with(eat_opt_sep(b, p), b"ch")
        && tail_char(eat_plus(b, p2, b'i'), b'n')
    {
        return true;
    }
    // zu[- ]?do+n | do[- ]?go+n | po[- ]?ko+n
    for (head, mid) in [(&b"zu"[..], b'd'), (b"do", b'g'), (b"po", b'k')] {
        if let Some(p) = starts_with(0, head) {
            let p2 = eat_opt_sep(b, p);
            if p2 < end && b[p2] == mid && tail_char(eat_plus(b, p2 + 1, b'o'), b'n') {
                return true;
            }
        }
    }
    // ba[- ]?ba+n | ki[- ]?ra+n | pi[- ]?ka+n
    for (head, mid) in [(&b"ba"[..], b'b'), (b"ki", b'r'), (b"pi", b'k')] {
        if let Some(p) = starts_with(0, head) {
            let p2 = eat_opt_sep(b, p);
            if p2 < end && b[p2] == mid && tail_char(eat_plus(b, p2 + 1, b'a'), b'n') {
                return true;
            }
        }
    }
    // go[- ]?go+
    if let Some(p) = starts_with(0, b"go")
        && let Some(p2) = starts_with(eat_opt_sep(b, p), b"g")
        && at_end(eat_plus(b, p2, b'o'))
    {
        return true;
    }
    // gyo+
    if let Some(p) = starts_with(0, b"gy")
        && at_end(eat_plus(b, p, b'o'))
    {
        return true;
    }
    false
}

pub fn is_jvr_romaji_sfx_leak(text: &str) -> bool {
    let lower = js_trim(text).to_lowercase();
    let is_edge = |c: char| matches!(c, '!' | '?' | '…' | '~' | '.') || js_is_whitespace(c);
    let stripped = lower.trim_matches(is_edge);
    let collapsed = collapse_whitespace(stripped);
    let mut normalized = String::with_capacity(collapsed.len());
    let mut prev_dash = false;
    for ch in collapsed.chars() {
        if ch == '-' {
            if !prev_dash {
                normalized.push('-');
                prev_dash = true;
            }
        } else {
            normalized.push(ch);
            prev_dash = false;
        }
    }
    if normalized.is_empty() {
        return false;
    }
    JVR_ROMAJI_BLACKLIST.contains(&normalized.as_str()) || match_stretched_romaji(&normalized)
}

fn strip_sfx_edges(s: &str) -> &str {
    s.trim_matches(|c: char| {
        matches!(
            c,
            '!' | '！' | '?' | '？' | '…' | '・' | '〜' | '~' | '。' | '、'
        ) || js_is_whitespace(c)
    })
}

pub fn lookup_jvr_sfx_hints(source: &[(String, String)], sfx_keys: &[String]) -> Vec<String> {
    let sfx_set: HashSet<&str> = sfx_keys.iter().map(String::as_str).collect();
    let mut exact_map: HashMap<&str, &JvrSfxEntry> = HashMap::with_capacity(JVR_SFX_LEXICON.len());
    let mut stripped_map: HashMap<String, &JvrSfxEntry> =
        HashMap::with_capacity(JVR_SFX_LEXICON.len());
    for entry in JVR_SFX_LEXICON {
        exact_map.insert(entry.ja, entry);
        let key = strip_sfx_edges(entry.ja).trim_end_matches('ッ').to_string();
        stripped_map.entry(key).or_insert(entry);
    }

    let mut hints = Vec::new();
    let mut seen = HashSet::new();
    for (key, raw_ja) in source {
        let ja = js_trim(raw_ja);
        if ja.is_empty() {
            continue;
        }
        let is_short_kana = js_utf16_len(ja) <= 10
            && !ja.chars().any(is_kanji_char)
            && ja.chars().all(is_kana_sfx_char);
        if !sfx_set.contains(key.as_str()) && !is_short_kana {
            continue;
        }
        let stripped = strip_sfx_edges(ja);
        let stripped_no_stop = stripped.trim_end_matches('ッ');
        let entry = exact_map
            .get(ja)
            .copied()
            .or_else(|| exact_map.get(stripped).copied())
            .or_else(|| stripped_map.get(stripped_no_stop).copied());
        let Some(entry) = entry else {
            continue;
        };
        let hint_key = format!("{key}:{}", entry.ja);
        if !seen.insert(hint_key) {
            continue;
        }
        hints.push(format!("- {key} ({ja}) → {} ({})", entry.vi, entry.nuance));
        if hints.len() >= 12 {
            break;
        }
    }
    hints
}

#[derive(Debug, Clone, Copy)]
struct PronounRegisterDef {
    id: &'static str,
    label: &'static str,
    strong_lockable: bool,
    intimate_or_kinship: bool,
    self_terms: &'static [&'static str],
    other_terms: &'static [&'static str],
}

// Ported 15-register taxonomy from lilyzono-rs/manga-ja-vi/src/pronouns.rs
const VIETNAMESE_PRONOUN_REGISTERS: &[PronounRegisterDef] = &[
    PronounRegisterDef {
        id: "than-be-ha",
        label: "thần / trẫm – bệ hạ / điện hạ",
        strong_lockable: true,
        intimate_or_kinship: true,
        self_terms: &["thần", "trẫm", "hạ thần", "vi thần", "thần thiếp"],
        other_terms: &[
            "bệ hạ",
            "điện hạ",
            "hoàng thượng",
            "vương gia",
            "công chúa",
            "khanh",
        ],
    },
    PronounRegisterDef {
        id: "tai-ha-cac-ha",
        label: "tại hạ / sư đệ / sư muội – các hạ / sư huynh / sư tỷ / sư phụ",
        strong_lockable: true,
        intimate_or_kinship: true,
        self_terms: &["tại hạ", "lão phu", "sư đệ", "sư muội", "đồ nhi"],
        other_terms: &[
            "các hạ",
            "sư huynh",
            "sư tỷ",
            "sư phụ",
            "tiền bối",
            "tiểu tử",
        ],
    },
    PronounRegisterDef {
        id: "tao-may",
        label: "tao – mày",
        strong_lockable: true,
        intimate_or_kinship: true,
        self_terms: &["tao", "tụi tao", "bọn tao", "bố mày"],
        other_terms: &["mày", "tụi mày", "bọn mày"],
    },
    PronounRegisterDef {
        id: "ta-nguoi",
        label: "ta – ngươi / mi",
        strong_lockable: true,
        intimate_or_kinship: true,
        self_terms: &["ta"],
        other_terms: &["ngươi", "mi", "nhà ngươi"],
    },
    PronounRegisterDef {
        id: "to-cau",
        label: "tớ / mình – cậu",
        strong_lockable: true,
        intimate_or_kinship: true,
        self_terms: &["tớ", "mình", "bọn tớ", "bọn mình"],
        other_terms: &["cậu", "các cậu", "bồ"],
    },
    PronounRegisterDef {
        id: "toi-cau",
        label: "tôi – cậu",
        strong_lockable: true,
        intimate_or_kinship: false,
        self_terms: &["tôi"],
        other_terms: &["cậu"],
    },
    PronounRegisterDef {
        id: "thay-co-tro",
        label: "em / trò – thầy / cô",
        strong_lockable: true,
        intimate_or_kinship: true,
        self_terms: &["em", "trò", "con"],
        other_terms: &["thầy", "cô giáo", "thầy giáo", "sư phụ"],
    },
    PronounRegisterDef {
        id: "chau-ong-ba",
        label: "cháu – ông / bà",
        strong_lockable: true,
        intimate_or_kinship: true,
        self_terms: &["cháu"],
        other_terms: &["ông", "bà", "ông ơi", "bà ơi"],
    },
    PronounRegisterDef {
        id: "chau-chu-bac-co",
        label: "cháu – chú / bác / cô / dì",
        strong_lockable: true,
        intimate_or_kinship: true,
        self_terms: &["cháu"],
        other_terms: &["chú", "bác", "cô", "dì"],
    },
    PronounRegisterDef {
        id: "con-bo-me",
        label: "con – bố / mẹ",
        strong_lockable: true,
        intimate_or_kinship: true,
        self_terms: &["con"],
        other_terms: &["bố", "mẹ", "ba", "má", "cha", "mẹ ơi", "bố ơi"],
    },
    PronounRegisterDef {
        id: "chi-em",
        label: "chị – em",
        strong_lockable: true,
        intimate_or_kinship: true,
        self_terms: &["chị", "chị ơi"],
        other_terms: &["em", "em ơi"],
    },
    PronounRegisterDef {
        id: "anh-em",
        label: "anh – em",
        strong_lockable: true,
        intimate_or_kinship: true,
        self_terms: &["anh", "anh ơi"],
        other_terms: &["em", "em ơi"],
    },
    PronounRegisterDef {
        id: "toi-anh-chi",
        label: "tôi – anh / chị / cô / ông / ngài / bạn",
        strong_lockable: true,
        intimate_or_kinship: false,
        self_terms: &["tôi"],
        other_terms: &["anh", "chị", "cô", "ông", "ngài", "bạn"],
    },
];

fn collect_vi_term_counts(lines: &[String]) -> HashMap<String, usize> {
    let mut counts: HashMap<String, usize> = HashMap::new();
    for raw in lines {
        let text = js_trim(raw).to_lowercase();
        if text.is_empty() {
            continue;
        }
        let tokens = extract_lower_tokens(&text);
        if tokens.is_empty() {
            continue;
        }
        for i in 0..tokens.len() {
            let tok = &tokens[i];
            // Exclude plural "chúng ta" from counting as archaic singular "ta".
            if tok == "ta" && i > 0 && tokens[i - 1] == "chúng" {
                continue;
            }
            *counts.entry(tok.clone()).or_insert(0) += 1;
            if i + 1 < tokens.len() {
                let bg = format!("{tok} {}", tokens[i + 1]);
                *counts.entry(bg).or_insert(0) += 1;
            }
        }
    }
    counts
}

fn classify_lines_registers(lines: &[String]) -> Vec<(PronounRegisterDef, usize)> {
    let counts = collect_vi_term_counts(lines);
    let get = |k: &str| counts.get(k).copied().unwrap_or(0);
    let mut hits = Vec::new();
    let has_toi = get("tôi") > 0;
    let has_tao = get("tao") > 0;
    let mut single_anchor_hits: HashSet<&'static str> = HashSet::new();

    if get("bệ hạ") > 0 || get("điện hạ") > 0 || get("trẫm") > 0 {
        single_anchor_hits.insert("than-be-ha");
    }
    if get("sư phụ") > 0 || get("thầy ơi") > 0 || get("cô giáo") > 0 {
        single_anchor_hits.insert("thay-co-tro");
    }
    if get("ông ơi") > 0 || get("bà ơi") > 0 {
        single_anchor_hits.insert("chau-ong-ba");
    }
    if get("cô ơi") > 0 || get("chú ơi") > 0 || get("dì ơi") > 0 || get("bác ơi") > 0 {
        single_anchor_hits.insert("chau-chu-bac-co");
    }
    if get("mẹ ơi") > 0 || get("bố ơi") > 0 || get("cha ơi") > 0 {
        single_anchor_hits.insert("con-bo-me");
    }
    if get("chị ơi") > 0 || (get("chị") > 0 && !has_toi && get("anh") == 0) {
        single_anchor_hits.insert("chi-em");
    }
    if get("anh ơi") > 0 && !has_toi {
        single_anchor_hits.insert("anh-em");
    }

    for &def in VIETNAMESE_PRONOUN_REGISTERS {
        if def.id == "to-cau" && (has_toi || has_tao) {
            continue;
        }
        if (def.id == "chi-em" || def.id == "anh-em") && has_toi {
            continue;
        }
        let self_count: usize = def.self_terms.iter().map(|w| get(w)).sum();
        let other_count: usize = def.other_terms.iter().map(|w| get(w)).sum();
        if self_count > 0 && other_count > 0 {
            hits.push((def, self_count + other_count));
        } else if single_anchor_hits.contains(def.id) {
            hits.push((def, 1));
        }
    }
    hits
}

const SELF_NAME_PREFIX_GUARD: &[&str] = &["cậu", "cô", "em", "đứa", "thằng", "con", "nhỏ"];
const SELF_NAME_VERBS: &[&str] = &[
    "được", "muốn", "thích", "không", "cũng", "sẽ", "đã", "biết", "vẽ", "ngoan", "đi", "làm", "ăn",
    "hứa", "xin",
];

fn has_jvr_self_name(lines: &[String]) -> bool {
    for raw in lines {
        let spans = extract_letter_spans(raw);
        for i in 0..spans.len() {
            if spans[i].lower != "bé" {
                continue;
            }
            let prev = if i > 0 {
                spans[i - 1].lower.as_str()
            } else {
                ""
            };
            if SELF_NAME_PREFIX_GUARD.contains(&prev) {
                continue;
            }
            let Some(next) = spans.get(i + 1) else {
                continue;
            };
            let next_raw = &raw[next.start..next.end];
            if SELF_NAME_VERBS.contains(&next.lower.as_str())
                || next_raw.chars().next().is_some_and(is_upper_letter)
            {
                return true;
            }
        }
    }
    false
}

pub fn classify_jvr_pronoun_registers(lines: &[String]) -> Vec<String> {
    let mut ids: Vec<String> = classify_lines_registers(lines)
        .into_iter()
        .map(|(def, _)| def.id.to_string())
        .collect();
    if has_jvr_self_name(lines) && !ids.iter().any(|id| id == "self-name") {
        ids.push("self-name".to_string());
    }
    if ids.is_empty() {
        vec!["neutral".to_string()]
    } else {
        ids
    }
}

fn rank_chapter_registers(pages: &[PageSummary]) -> Vec<(PronounRegisterDef, usize)> {
    let recent = if pages.len() > 6 {
        &pages[pages.len() - 6..]
    } else {
        pages
    };
    // Preserve insertion order of Map in JS so stable sort tie-breaking matches JS exactly.
    let mut ordered: Vec<(PronounRegisterDef, usize)> = Vec::new();
    let mut index_by_id: HashMap<&'static str, usize> = HashMap::new();

    for (i, page) in recent.iter().enumerate() {
        let weight = if i + 2 >= recent.len() { 2 } else { 1 };
        let lines: Vec<String> = page
            .entries
            .iter()
            .filter(|e| !e.translation.is_empty())
            .map(|e| e.translation.clone())
            .collect();
        for (def, score) in classify_lines_registers(&lines) {
            let added = score * weight;
            if let Some(&idx) = index_by_id.get(def.id) {
                ordered[idx].1 += added;
            } else {
                index_by_id.insert(def.id, ordered.len());
                ordered.push((def, added));
            }
        }
    }

    ordered.sort_by(|(a_def, a_score), (b_def, b_score)| {
        b_score.cmp(a_score).then_with(|| {
            let a_non_toi = u8::from(a_def.id != "toi-anh-chi");
            let b_non_toi = u8::from(b_def.id != "toi-anh-chi");
            b_non_toi.cmp(&a_non_toi)
        })
    });
    ordered
}

pub fn summarize_jvr_pronoun_lock(pages: &[PageSummary]) -> Vec<String> {
    rank_chapter_registers(pages)
        .into_iter()
        .filter(|(def, _)| def.strong_lockable)
        .take(4)
        .map(|(def, _)| def.label.to_string())
        .collect()
}

fn contains_pair_dash(s: &str, left: &str, rights: &[&str]) -> bool {
    let mut pos = 0usize;
    while let Some(rel) = s[pos..].find(left) {
        let mut cur = pos + rel + left.len();
        while cur < s.len() && js_is_whitespace(s[cur..].chars().next().unwrap()) {
            cur += s[cur..].chars().next().unwrap().len_utf8();
        }
        if let Some(dash) = s[cur..].chars().next()
            && (dash == '–' || dash == '-')
        {
            cur += dash.len_utf8();
            while cur < s.len() && js_is_whitespace(s[cur..].chars().next().unwrap()) {
                cur += s[cur..].chars().next().unwrap().len_utf8();
            }
            if rights.iter().any(|r| s[cur..].starts_with(r)) {
                return true;
            }
        }
        pos += rel + left.len();
    }
    false
}

fn infer_register_from_guide(guide: Option<&str>) -> Option<PronounRegisterDef> {
    let g = js_trim(guide?).to_lowercase();
    if g.is_empty() {
        return None;
    }
    let find_reg = |id: &str| {
        VIETNAMESE_PRONOUN_REGISTERS
            .iter()
            .copied()
            .find(|r| r.id == id)
    };
    if contains_pair_dash(&g, "tao", &["mày"]) || contains_pair_dash(&g, "mày", &["tao"]) {
        return find_reg("tao-may");
    }
    if ["bệ hạ", "điện hạ", "trẫm"].iter().any(|k| g.contains(k)) {
        return find_reg("than-be-ha");
    }
    if ["tại hạ", "các hạ", "lão phu", "thiếu gia", "tiểu tử"]
        .iter()
        .any(|k| g.contains(k))
    {
        return find_reg("tai-ha-cac-ha");
    }
    if g.contains("sư phụ")
        || contains_pair_dash(&g, "thầy", &["em", "trò", "con"])
        || contains_pair_dash(&g, "cô", &["em", "trò"])
    {
        return find_reg("thay-co-tro");
    }
    if contains_pair_dash(&g, "cháu", &["dì", "cô", "chú", "bác"])
        || ["dì", "cô", "chú", "bác"]
            .iter()
            .any(|k| contains_pair_dash(&g, k, &["cháu"]))
    {
        return find_reg("chau-chu-bac-co");
    }
    if contains_pair_dash(&g, "cháu", &["ông", "bà"])
        || ["ông", "bà"]
            .iter()
            .any(|k| contains_pair_dash(&g, k, &["cháu"]))
    {
        return find_reg("chau-ong-ba");
    }
    if contains_pair_dash(&g, "con", &["mẹ", "bố", "cha", "ba", "má"])
        || ["mẹ", "bố", "cha"]
            .iter()
            .any(|k| contains_pair_dash(&g, k, &["con"]))
    {
        return find_reg("con-bo-me");
    }
    if contains_pair_dash(&g, "chị", &["em"]) || contains_pair_dash(&g, "em", &["chị"]) {
        return find_reg("chi-em");
    }
    if contains_pair_dash(&g, "anh", &["em"]) || contains_pair_dash(&g, "em", &["anh"]) {
        return find_reg("anh-em");
    }
    if contains_pair_dash(&g, "tớ", &["cậu"])
        || contains_pair_dash(&g, "mình", &["cậu"])
        || contains_pair_dash(&g, "cậu", &["tớ"])
    {
        return find_reg("to-cau");
    }
    if contains_pair_dash(&g, "ta", &["ngươi"]) || contains_pair_dash(&g, "ngươi", &["ta"]) {
        return find_reg("ta-nguoi");
    }
    None
}

fn contains_bounded_phrase(haystack: &str, phrase: &str) -> bool {
    let mut start = 0usize;
    while let Some(rel) = haystack[start..].find(phrase) {
        let idx = start + rel;
        let end = idx + phrase.len();
        let left_ok = haystack[..idx]
            .chars()
            .next_back()
            .is_none_or(|c| !is_letter(c));
        let right_ok = haystack[end..].chars().next().is_none_or(|c| !is_letter(c));
        if left_ok && right_ok {
            return true;
        }
        start = idx + phrase.chars().next().map_or(1, char::len_utf8);
    }
    false
}

fn strip_bounded_phrases(haystack: &str, phrases: &[&str]) -> String {
    let mut out = String::with_capacity(haystack.len());
    let mut i = 0usize;
    while i < haystack.len() {
        let left_ok = haystack[..i]
            .chars()
            .next_back()
            .is_none_or(|c| !is_letter(c));
        if left_ok
            && let Some(matched) = phrases.iter().find(|&&p| {
                haystack[i..].starts_with(p)
                    && haystack[i + p.len()..]
                        .chars()
                        .next()
                        .is_none_or(|c| !is_letter(c))
            })
        {
            i += matched.len();
            continue;
        }
        let ch = haystack[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn count_xung_ho_labels(guide: &str) -> usize {
    let lower = guide.to_lowercase();
    let mut count = 0usize;
    let mut i = 0usize;
    while let Some(rel) = lower[i..].find("xưng hô") {
        let mut cur = i + rel + "xưng hô".len();
        while let Some(ch) = lower[cur..].chars().next() {
            if js_is_whitespace(ch) {
                cur += ch.len_utf8();
            } else {
                break;
            }
        }
        if lower[cur..].starts_with(':') {
            count += 1;
            i = cur + 1;
        } else {
            i += rel + "xưng hô".len();
        }
    }
    count
}

const KINSHIP_OR_PEER_JA: &[&str] = &[
    "お姉ちゃん",
    "お兄ちゃん",
    "姉さん",
    "兄さん",
    "おばさん",
    "おじさん",
    "おばあちゃん",
    "おじいちゃん",
    "先輩",
    "お母さん",
    "お父さん",
    "俺",
    "僕",
];

const COLD_SHIFT_JA: &[&str] = &["結構です", "君には", "もういい", "他人行儀"];

const NON_TOI_REGISTERS: &[&str] = &[
    "chi-em",
    "anh-em",
    "con-bo-me",
    "chau-ong-ba",
    "chau-chu-bac-co",
    "thay-co-tro",
    "tao-may",
    "than-be-ha",
    "tai-ha-cac-ha",
];

/// Detect pronoun drift or robotic literal wording compared against established chapter registers.
pub fn detect_jvr_pronoun_drift(
    pages: &[PageSummary],
    translations: &[(String, String)],
    source: &[(String, String)],
    guide: Option<&str>,
) -> Option<String> {
    let ranked = if pages.is_empty() {
        Vec::new()
    } else {
        rank_chapter_registers(pages)
    };
    let dominant = ranked
        .first()
        .map(|(d, _)| *d)
        .or_else(|| infer_register_from_guide(guide));
    let curr_vi: Vec<String> = translations.iter().map(|(_, v)| v.clone()).collect();
    let curr_ja: Vec<&str> = source.iter().map(|(_, v)| v.as_str()).collect();
    let joined_vi_lower = curr_vi.join("\n").to_lowercase();
    let joined_curr_ja = curr_ja.join("\n");
    let guide_lower = guide.unwrap_or("").to_lowercase();

    if joined_curr_ja.contains("陛下")
        && !contains_bounded_phrase(&joined_vi_lower, "bệ hạ")
        && !contains_bounded_phrase(&joined_vi_lower, "hoàng thượng")
    {
        return Some(
            "Thoại có \"陛下\": PHẢI gọi \"bệ hạ\" và bề tôi tự xưng \"thần\".".to_string(),
        );
    }
    if joined_curr_ja.contains("殿下") && !contains_bounded_phrase(&joined_vi_lower, "điện hạ")
    {
        return Some("Thoại có \"殿下\": PHẢI gọi \"điện hạ\" và tự xưng \"thần\".".to_string());
    }
    if joined_curr_ja.contains("師匠") && !contains_bounded_phrase(&joined_vi_lower, "sư phụ")
    {
        return Some("Thoại có \"師匠\": PHẢI gọi \"sư phụ\" (xưng \"con / trò\"), KHÔNG đổi thành \"thầy\".".to_string());
    }
    if joined_curr_ja.contains("先輩")
        && !guide_lower.contains("tiền bối")
        && contains_bounded_phrase(&joined_vi_lower, "tiền bối")
    {
        return Some(
            "Không dịch cứng \"Tiền bối\" cho 先輩; hãy gọi tự nhiên \"anh / chị\" (xưng \"em\")."
                .to_string(),
        );
    }
    if ["お姉ちゃん", "お兄ちゃん", "姉さん", "兄さん"]
        .iter()
        .any(|p| joined_curr_ja.contains(p))
        && !guide_lower.contains("tớ")
        && (contains_bounded_phrase(&joined_vi_lower, "chị")
            || contains_bounded_phrase(&joined_vi_lower, "anh"))
        && contains_bounded_phrase(&joined_vi_lower, "tớ")
    {
        return Some("Đang nói chuyện anh/chị – em ruột: dùng nhất quán \"em – anh/chị\", KHÔNG dùng \"tớ\".".to_string());
    }

    let has_kinship_or_peer_ja = KINSHIP_OR_PEER_JA
        .iter()
        .any(|p| joined_curr_ja.contains(p))
        || pages.iter().any(|p| {
            p.entries
                .iter()
                .any(|e| KINSHIP_OR_PEER_JA.iter().any(|k| e.ja.contains(k)))
        });
    let curr_hits: Vec<&'static str> = classify_lines_registers(&curr_vi)
        .into_iter()
        .map(|(d, _)| d.id)
        .collect();

    if curr_ja
        .iter()
        .any(|ja| ja.contains("そっち") || ja.contains("こっち"))
        && curr_vi.iter().any(|vi| {
            let low = vi.to_lowercase();
            contains_bounded_phrase(&low, "bên đó") || contains_bounded_phrase(&low, "bên này")
        })
        && (dominant.is_some_and(|d| d.intimate_or_kinship) || has_kinship_or_peer_ja)
        && dominant.is_none_or(|d| !curr_hits.contains(&d.id))
    {
        let label = dominant.map_or("nhân vật", |d| d.label);
        return Some(format!(
            "Chứa từ dịch cứng \"bên đó/bên này\" cho そっち/こっち thay vì xưng hô \"{label}\" đang dùng."
        ));
    }

    let has_multi_pair_guide = guide.is_some_and(|g| count_xung_ho_labels(g) >= 2);
    let dominant = dominant?;
    if has_multi_pair_guide {
        return None;
    }

    let has_robotic_ban = curr_vi.iter().any(|vi| {
        let stripped = strip_bounded_phrases(
            &vi.to_lowercase(),
            &[
                "bạn bè",
                "bạn học",
                "bạn thân",
                "bạn cùng",
                "kết bạn",
                "người bạn",
            ],
        );
        contains_bounded_phrase(&stripped, "bạn")
    });
    if dominant.intimate_or_kinship && has_robotic_ban && !curr_hits.contains(&dominant.id) {
        return Some(format!(
            "Tránh đại từ \"bạn\" gượng gạo khi cặp nhân vật đang xưng hô \"{}\".",
            dominant.label
        ));
    }

    if NON_TOI_REGISTERS.contains(&dominant.id)
        && !contains_bounded_phrase(&guide_lower, "tôi")
        && !COLD_SHIFT_JA.iter().any(|k| joined_curr_ja.contains(k))
        && !curr_hits.contains(&dominant.id)
        && contains_bounded_phrase(&joined_vi_lower, "tôi")
    {
        return Some(format!(
            "Tránh dùng \"tôi\" xa cách khi ngữ cảnh đang xưng hô \"{}\".",
            dominant.label
        ));
    }

    let has_polite_shift_cue = curr_ja.iter().any(|ja| {
        ["です", "ます", "あなた", "君には"]
            .iter()
            .any(|k| ja.contains(k))
    });
    if !pages.is_empty()
        && dominant.intimate_or_kinship
        && dominant.id != "to-cau"
        && !has_polite_shift_cue
        && !curr_hits.contains(&dominant.id)
        && curr_hits.contains(&"toi-anh-chi")
    {
        return Some(format!(
            "Bị trôi từ \"{}\" sang \"tôi – anh/chị/bạn\" xa cách dù không có chuyển ngữ cảnh.",
            dominant.label
        ));
    }

    None
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JvrPromptOptions {
    pub panels: String,
    pub sfx_keys: Vec<String>,
    pub sfx_hints: Vec<String>,
    pub pronoun_lock: Vec<String>,
    #[serde(default)]
    pub ja_cues: Vec<String>,
    pub chapter_glossary: Vec<String>,
    #[serde(default)]
    pub guide: Option<String>,
    #[serde(default)]
    pub correction: Option<String>,
}

pub fn build_jvr_system_prompt(opts: &JvrPromptOptions) -> String {
    let mut lines = vec![
        "Bạn là dịch giả manga Nhật → Việt (Vietnamese). Chỉ dịch đúng phần thoại/từ tượng thanh tiếng Nhật trong JSON hiện tại sang tiếng Việt tự nhiên, giữ nguyên khóa JSON.".to_string(),
        "TUYỆT ĐỐI không viết tiếng Anh, không chép hướng dẫn/tên mục vào lời thoại, không gắn đuôi -san/-kun/-chan/-sama vào bản dịch, và không phiên âm romaji như Yaba, Kuso, Doki, Ko-on, Shiin (dịch やばっ thành \"Nguy rồi\" / \"Chết rồi\").".to_string(),
        "Giữ xưng hô nhất quán theo ngữ cảnh và khung truyện (anh/chị/em, tớ/cậu, tao/mày, con/bố/mẹ, cháu/ông/bà, cháu/chú/bác/cô/dì, em/con – thầy/cô/sư phụ, thần – bệ hạ/điện hạ, tại hạ – các hạ, ta – ngươi); KHÔNG dùng \"bạn\" gượng gạo với người thân/bạn bè, đổi そっち/こっち thành ngôi nhân vật thay cho \"bên đó\".".to_string(),
        "Dịch ngắn gọn đúng bóng thoại; KHÔNG lặp từ, lặp âm hoặc lặp câu; dịch từ tượng thanh sang tiếng Việt (ĐOÀNG, RẦM, CẠCH, KÉT, THÌNH THỊCH, RÀO RÀO, XOẸT, VÚT, BỐP, LỘP CỘP, XÀO XẠC).".to_string(),
    ];
    if !opts.panels.is_empty() {
        lines.push(opts.panels.clone());
    }
    if !opts.sfx_keys.is_empty() {
        lines.push(format!(
            "Khóa hiệu ứng âm thanh / chữ nền (SFX): {}. Dịch thành tiếng động/chữ nền tiếng Việt ngắn gọn.",
            opts.sfx_keys.join(", ")
        ));
    }
    if !opts.sfx_hints.is_empty() {
        lines.push(format!(
            "[JVR SFX Lexicon Hints]\n{}",
            opts.sfx_hints.join("\n")
        ));
    }
    lines.push("Chỉ trả về DUY NHẤT một JSON object hợp lệ khớp đúng tất cả khóa đầu vào, không lời giải thích hay markdown.".to_string());
    if !opts.pronoun_lock.is_empty() {
        let formatted: Vec<String> = opts.pronoun_lock.iter().map(|p| format!("- {p}")).collect();
        lines.push(format!(
            "[Active Pronoun Lock]\nGiữ đúng cặp xưng hô từ các trang trước:\n{}",
            formatted.join("\n")
        ));
    }
    if !opts.ja_cues.is_empty() {
        lines.push(format!(
            "[Japanese Pronoun & Address Cues]\n{}",
            opts.ja_cues.join("\n")
        ));
    }
    if !opts.chapter_glossary.is_empty() {
        lines.push(format!(
            "[Chapter recurring terms]\n{}",
            opts.chapter_glossary.join("\n")
        ));
    }
    if let Some(guide) = opts.guide.as_deref().filter(|g| !g.is_empty()) {
        lines.push(format!("[Ràng buộc xưng hô & thuật ngữ]:\n{guide}"));
    }
    if let Some(correction) = opts.correction.as_deref().filter(|c| !c.is_empty()) {
        lines.push(format!(
            "[Correction]\nLần dịch trước bị lỗi cần sửa ngay: {correction}"
        ));
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn romaji_sfx_and_lexicon_hints() {
        assert!(is_jvr_romaji_sfx_leak("Doki"));
        assert!(is_jvr_romaji_sfx_leak("Shiiin!!"));
        assert!(!is_jvr_romaji_sfx_leak("THÌNH THỊCH"));
        let source = vec![
            ("B001".into(), "おはよう".into()),
            ("B002".into(), "ドキッ".into()),
        ];
        let hints = lookup_jvr_sfx_hints(&source, &["B002".into()]);
        assert_eq!(hints.len(), 1);
        assert!(hints[0].contains("THÌNH THỊCH"));
    }

    #[test]
    fn repetition_english_romaji_and_repair() {
        assert!(has_jvr_repetition_defect("Tôi tôi tôi không biết", ""));
        assert!(has_jvr_repetition_defect("Không, không, không thể nào", ""));
        assert!(has_jvr_repetition_defect("Anh ơi anh ơi anh ơi", ""));
        assert!(has_jvr_repetition_defect(
            "Tôi không biết tôi không biết",
            ""
        ));
        assert!(has_jvr_repetition_defect("Ààààààà!", ""));
        assert!(has_jvr_repetition_defect("tôitôitôitôi", ""));
        assert!(has_jvr_repetition_defect(
            "Cái gì cái gì cái gì cái gì cái gì cái gì",
            ""
        ));
        assert!(!has_jvr_repetition_defect("Từ từ thôi!", ""));
        assert!(!has_jvr_repetition_defect("RÀO RÀO", ""));
        assert!(!has_jvr_repetition_defect("ẦM ẦM ẦM", ""));
        assert!(!has_jvr_repetition_defect("Đi đi!", ""));
        assert!(has_jvr_repetition_defect("đ-đ-đ-đợi đã!", ""));
        assert!(has_jvr_repetition_defect("k-k-k-không phải!", ""));
        assert!(!has_jvr_repetition_defect("Đ-Đâu phải!", ""));
        assert!(!has_jvr_repetition_defect("Ha ha ha!", "わはは！"));
        assert!(has_jvr_repetition_defect(
            "Thầy ơi, kiểu kiếm hôm nay của hôm nay thế nào vậy!",
            ""
        ));

        assert_eq!(
            clean_jvr_translation_text("  \"Xin chào......\"  "),
            "Xin chào…"
        );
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
        assert_eq!(
            repair_jvr_translation_text("Thầy ơi, kiểu kiếm hôm nay của hôm nay thế nào vậy!", ""),
            "Thầy ơi, kiểu kiếm hôm nay thế nào vậy!"
        );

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

        assert!(has_jvr_page_repetition_defect(
            &[
                ("B001".into(), "Tôi không hiểu đâu".into()),
                ("B002".into(), "Tôi không hiểu đâu".into()),
                ("B003".into(), "Tôi không hiểu đâu".into()),
            ],
            &[
                ("B001".into(), "あ".into()),
                ("B002".into(), "い".into()),
                ("B003".into(), "う".into())
            ],
        ));
    }

    #[test]
    fn pronoun_cues_registers_and_drift() {
        let cues = detect_jvr_ja_pronoun_cues(&[
            ("B001".into(), "お姉ちゃん、そっちは大丈夫？".into()),
            ("B002".into(), "お前も先輩に挨拶しろ".into()),
            ("B003".into(), "陛下のお通りだ".into()),
        ]);
        assert!(cues.iter().any(|c| c.contains("chị – em")));
        assert!(cues.iter().any(|c| c.contains("そっち/こっち")));
        assert!(cues.iter().any(|c| c.contains("お前")));
        assert!(cues.iter().any(|c| c.contains("陛下")));

        assert!(
            classify_jvr_pronoun_registers(&["Mẹ ơi, hôm nay bé Hana được giải nhất!".into()])
                .contains(&"self-name".to_string())
        );
        assert!(
            !classify_jvr_pronoun_registers(&[
                "Cậu bé chạy nhanh quá!".into(),
                "Cô bé đó giỏi lắm!".into()
            ])
            .contains(&"self-name".to_string())
        );

        let prev = page(&[("姉さん", "Chị ơi đợi em với!")]);
        assert!(
            detect_jvr_pronoun_drift(
                &[prev],
                &[("B001".into(), "Bạn sao thế?".into())],
                &[("B001".into(), "どうした？".into())],
                None,
            )
            .is_some()
        );
        assert!(
            detect_jvr_pronoun_drift(
                &[page(&[("お姉ちゃん", "Chị ơi, ở đây nhé.")])],
                &[("B001".into(), "Cảm thấy đau à, có lẽ là bên đó chứ?".into())],
                &[("B001".into(), "痛かったの、もしかしてそっち？".into())],
                None,
            )
            .is_some()
        );
        assert!(
            detect_jvr_pronoun_drift(
                &[page(&[("兄ちゃん", "Em xin lỗi anh nhé.")])],
                &[("B001".into(), "Tôi không sao đâu.".into())],
                &[("B001".into(), "大丈夫だから。".into())],
                None,
            )
            .is_some()
        );
        assert!(
            detect_jvr_pronoun_drift(
                &[],
                &[("B001".into(), "Ngài ơi, sứ giả đến rồi.".into())],
                &[("B001".into(), "陛下、使者が参りました。".into())],
                None,
            )
            .is_some()
        );
        assert!(
            detect_jvr_pronoun_drift(
                &[],
                &[("B001".into(), "Thầy ơi, con tập xong rồi.".into())],
                &[("B001".into(), "師匠、終わりました！".into())],
                None,
            )
            .is_some()
        );
        assert!(
            detect_jvr_pronoun_drift(
                &[],
                &[
                    ("B001".into(), "Chị ơi đợi nhé!".into()),
                    ("B002".into(), "Ừ, tớ sẽ đợi ở đây.".into()),
                ],
                &[
                    ("B001".into(), "お姉ちゃん待って！".into()),
                    ("B002".into(), "うん、ここで待ってるよ。".into()),
                ],
                None,
            )
            .is_some()
        );
    }
}
