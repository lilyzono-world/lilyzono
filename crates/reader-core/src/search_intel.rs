//! Vietnamese/English manga alias lexicon, typo correction, and relaxed query terms
//! (`official-search-intel.ts`).

use crate::text_norm::{fold_vi_lowercase, is_js_whitespace};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TitleSuggestion {
    pub query: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    pub reason: &'static str,
    pub score: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSuggestionsResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exact_alias: Option<TitleSuggestion>,
    pub has_prefix_match: bool,
    pub suggestions: Vec<TitleSuggestion>,
}

pub struct MangaAliasEntry {
    pub canonical: &'static str,
    pub display: &'static str,
    pub native: &'static str,
    pub aliases: &'static [&'static str],
}

pub const POPULAR_MANGA_LEXICON: &[MangaAliasEntry] = &[
    MangaAliasEntry {
        canonical: "Sousou no Frieren",
        display: "Frieren: Beyond Journey’s End",
        native: "葬送のフリーレン",
        aliases: &[
            "frieren",
            "phap su tien tang",
            "tien tang frieren",
            "frieren phap su",
            "sousou no frieren",
        ],
    },
    MangaAliasEntry {
        canonical: "One Piece",
        display: "One Piece",
        native: "ONE PIECE",
        aliases: &["op", "dao hai tac", "vua hai tac", "one piece"],
    },
    MangaAliasEntry {
        canonical: "Jujutsu Kaisen",
        display: "Jujutsu Kaisen",
        native: "呪術廻戦",
        aliases: &[
            "jjk",
            "chu thuat hoi chien",
            "hoi chien chu thuat",
            "chu thuat",
            "jujutsu kaisen",
        ],
    },
    MangaAliasEntry {
        canonical: "Kimetsu no Yaiba",
        display: "Demon Slayer: Kimetsu no Yaiba",
        native: "鬼滅の刃",
        aliases: &[
            "kny",
            "thanh guom diet quy",
            "luoi guom diet quy",
            "demon slayer",
            "kimetsu no yaiba",
        ],
    },
    MangaAliasEntry {
        canonical: "Chainsaw Man",
        display: "Chainsaw Man",
        native: "チェンソーマン",
        aliases: &[
            "csm",
            "nguoi cua",
            "tho san quy cua",
            "chenso man",
            "chainsaw man",
        ],
    },
    MangaAliasEntry {
        canonical: "Dandadan",
        display: "Dandadan",
        native: "ダンダダン",
        aliases: &["ddd", "dan da dan", "dandadan"],
    },
    MangaAliasEntry {
        canonical: "Bocchi the Rock!",
        display: "Bocchi the Rock!",
        native: "ぼっち・ざ・ろっく！",
        aliases: &["btr", "bocchi", "co nang huong noi", "bocchi the rock"],
    },
    MangaAliasEntry {
        canonical: "Spy x Family",
        display: "SPY×FAMILY",
        native: "SPY×FAMILY",
        aliases: &["sxf", "gia dinh diep vien", "spy family", "spy x family"],
    },
    MangaAliasEntry {
        canonical: "Kusuriya no Hitorigoto",
        display: "The Apothecary Diaries",
        native: "薬屋のひとりごと",
        aliases: &[
            "duoc su tu su",
            "nhat ky duoc su",
            "maomao",
            "apothecary diaries",
            "kusuriya no hitorigoto",
        ],
    },
    MangaAliasEntry {
        canonical: "[Oshi no Ko]",
        display: "Oshi no Ko",
        native: "【推しの子】",
        aliases: &["onK", "dua con cua than tuong", "than tuong", "oshi no ko"],
    },
    MangaAliasEntry {
        canonical: "Kaijuu 8-gou",
        display: "Kaiju No. 8",
        native: "怪獣８号",
        aliases: &[
            "kn8",
            "kaiju 8",
            "kaiju no 8",
            "quai vat so 8",
            "kaijuu 8 gou",
        ],
    },
    MangaAliasEntry {
        canonical: "Shingeki no Kyojin",
        display: "Attack on Titan",
        native: "進撃の巨人",
        aliases: &[
            "aot",
            "snk",
            "attack on titan",
            "dai chien titan",
            "tien cong nguoi khong lo",
            "nguoi khong lo",
        ],
    },
    MangaAliasEntry {
        canonical: "Boku no Hero Academia",
        display: "My Hero Academia",
        native: "僕のヒーローアカデミア",
        aliases: &[
            "mha",
            "bnha",
            "hoc vien anh hung",
            "hoc vien sieu anh hung",
            "my hero academia",
            "boku no hero",
        ],
    },
    MangaAliasEntry {
        canonical: "Meitantei Conan",
        display: "Case Closed (Detective Conan)",
        native: "名探偵コナン",
        aliases: &[
            "conan",
            "tham tu lung danh conan",
            "tham tu conan",
            "detective conan",
            "meitantei conan",
        ],
    },
    MangaAliasEntry {
        canonical: "Dragon Ball",
        display: "Dragon Ball",
        native: "ドラゴンボール",
        aliases: &[
            "dbz",
            "dbs",
            "7 vien ngoc rong",
            "bay vien ngoc rong",
            "ngoc rong",
            "dragon ball",
            "dragon ball super",
        ],
    },
    MangaAliasEntry {
        canonical: "Naruto",
        display: "Naruto",
        native: "NARUTO -ナルト-",
        aliases: &["cuu vi ho ly", "naruto shippuden", "naruto"],
    },
    MangaAliasEntry {
        canonical: "Bleach",
        display: "Bleach",
        native: "BLEACH",
        aliases: &["su mang than chet", "tu than bleach", "bleach"],
    },
    MangaAliasEntry {
        canonical: "Hunter x Hunter",
        display: "Hunter × Hunter",
        native: "HUNTER×HUNTER",
        aliases: &["hxh", "tho san", "tho san x tho san", "hunter x hunter"],
    },
    MangaAliasEntry {
        canonical: "Hagane no Renkinjutsushi",
        display: "Fullmetal Alchemist",
        native: "鋼の錬金術師",
        aliases: &[
            "fma",
            "fmab",
            "gia kim thuat su",
            "cang kim thuat su",
            "fullmetal alchemist",
        ],
    },
    MangaAliasEntry {
        canonical: "Death Note",
        display: "Death Note",
        native: "DEATH NOTE",
        aliases: &["dn", "quyen so thien menh", "so tu than", "death note"],
    },
    MangaAliasEntry {
        canonical: "One-Punch Man",
        display: "One-Punch Man",
        native: "ワンパンマン",
        aliases: &[
            "opm",
            "dam phat chet luon",
            "thanh saitama",
            "saitama",
            "one punch man",
        ],
    },
    MangaAliasEntry {
        canonical: "Berserk",
        display: "Berserk",
        native: "ベルセルク",
        aliases: &["chien binh den", "ki si den", "berserk"],
    },
    MangaAliasEntry {
        canonical: "Vagabond",
        display: "Vagabond",
        native: "バガボンド",
        aliases: &["lang khach", "miyamoto musashi", "vagabond"],
    },
    MangaAliasEntry {
        canonical: "Vinland Saga",
        display: "Vinland Saga",
        native: "ヴィンランド・サガ",
        aliases: &[
            "ban anh hung ca vinland",
            "vung dat vinland",
            "vinland saga",
        ],
    },
    MangaAliasEntry {
        canonical: "Monster",
        display: "Monster",
        native: "MONSTER",
        aliases: &["quai vat monster", "monster"],
    },
    MangaAliasEntry {
        canonical: "Kingdom",
        display: "Kingdom",
        native: "キングダム",
        aliases: &["vuong gia thien ha", "kingdom"],
    },
    MangaAliasEntry {
        canonical: "Slam Dunk",
        display: "Slam Dunk",
        native: "SLAM DUNK",
        aliases: &["cao thu bong ro", "sakuragi", "slam dunk"],
    },
    MangaAliasEntry {
        canonical: "Haikyuu!!",
        display: "Haikyu!!",
        native: "ハイキュー!!",
        aliases: &[
            "hq",
            "vua bong chuyen",
            "chang lun bong chuyen",
            "haikyu",
            "haikyuu",
        ],
    },
    MangaAliasEntry {
        canonical: "Blue Lock",
        display: "Blue Lock",
        native: "ブルーロック",
        aliases: &["bl", "tien dao so 1", "khoa xanh", "blue lock"],
    },
    MangaAliasEntry {
        canonical: "Ao no Hako",
        display: "Blue Box",
        native: "アオのハコ",
        aliases: &["hop xanh", "blue box", "ao no hako"],
    },
    MangaAliasEntry {
        canonical: "SAKAMOTO DAYS",
        display: "Sakamoto Days",
        native: "SAKAMOTO DAYS",
        aliases: &[
            "ngay cua sakamoto",
            "sat thu ve huu",
            "sakamoto days",
            "sakamoto",
        ],
    },
    MangaAliasEntry {
        canonical: "Kagurabachi",
        display: "Kagurabachi",
        native: "カグラバチ",
        aliases: &["kagura bachi", "than kiem ca vang", "kagurabachi"],
    },
    MangaAliasEntry {
        canonical: "Gachiakuta",
        display: "Gachiakuta",
        native: "ガチアクタ",
        aliases: &["vuc tham rac", "gachiakuta"],
    },
    MangaAliasEntry {
        canonical: "Tongari Boushi no Atelier",
        display: "Witch Hat Atelier",
        native: "とんがり帽子のアトリエ",
        aliases: &[
            "xuong mu phu thuy",
            "tiem mu phu thuy",
            "witch hat atelier",
            "tongari boushi",
        ],
    },
    MangaAliasEntry {
        canonical: "Dungeon Meshi",
        display: "Delicious in Dungeon",
        native: "ダンジョン飯",
        aliases: &[
            "my vi ham nguc",
            "bua an ham nguc",
            "delicious in dungeon",
            "dungeon meshi",
        ],
    },
    MangaAliasEntry {
        canonical: "Kaguya-sama wa Kokurasetai",
        display: "Kaguya-sama: Love is War",
        native: "かぐや様は告らせたい",
        aliases: &["cuoc chien to tinh", "kaguya sama", "love is war", "kaguya"],
    },
    MangaAliasEntry {
        canonical: "Horimiya",
        display: "Horimiya",
        native: "ホリミヤ",
        aliases: &["hori san to miyamura kun", "horimiya"],
    },
    MangaAliasEntry {
        canonical: "Sono Bisque Doll wa Koi wo Suru",
        display: "My Dress-Up Darling",
        native: "その着せ替え人形は恋をする",
        aliases: &[
            "co nang thich cosplay",
            "bup be thay do biet yeu",
            "my dress up darling",
            "bisque doll",
            "marin",
        ],
    },
    MangaAliasEntry {
        canonical: "Komi-san wa, Komyushou desu.",
        display: "Komi Can’t Communicate",
        native: "古見さんは、コミュ症です。",
        aliases: &[
            "co nang komi khong the giao tiep",
            "komi san",
            "komi cant communicate",
        ],
    },
    MangaAliasEntry {
        canonical: "Grand Blue",
        display: "Grand Blue Dreaming",
        native: "ぐらんぶる",
        aliases: &["bien xanh tham", "grand blue"],
    },
    MangaAliasEntry {
        canonical: "Mob Psycho 100",
        display: "Mob Psycho 100",
        native: "モブサイコ100",
        aliases: &["cau be sieu nang luc", "mob psycho", "mob psycho 100"],
    },
    MangaAliasEntry {
        canonical: "Dr. STONE",
        display: "Dr. STONE",
        native: "Dr.STONE",
        aliases: &["tien si da", "dr stone"],
    },
    MangaAliasEntry {
        canonical: "Black Clover",
        display: "Black Clover",
        native: "ブラッククローバー",
        aliases: &["bc", "the gioi phep thuat", "co ba la den", "black clover"],
    },
    MangaAliasEntry {
        canonical: "Tokyo Ghoul",
        display: "Tokyo Ghoul",
        native: "東京喰種トーキョーグール",
        aliases: &["tg", "nga quy vung tokyo", "tokyo ghoul"],
    },
    MangaAliasEntry {
        canonical: "Tokyo卍Revengers",
        display: "Tokyo Revengers",
        native: "東京卍リベンジャーズ",
        aliases: &["tr", "bat luong tokyo", "tokyo revengers"],
    },
    MangaAliasEntry {
        canonical: "Gintama",
        display: "Gintama",
        native: "銀魂",
        aliases: &["linh hon bac", "gintama"],
    },
    MangaAliasEntry {
        canonical: "JoJo no Kimyou na Bouken",
        display: "JoJo’s Bizarre Adventure",
        native: "ジョジョの奇妙な冒険",
        aliases: &[
            "jjba",
            "jojo",
            "cuoc phieu luu bi an cua jojo",
            "steel ball run",
        ],
    },
    MangaAliasEntry {
        canonical: "Na Honjaman Level Up",
        display: "Solo Leveling",
        native: "나 혼자만 레벨업",
        aliases: &[
            "sl",
            "toi thang cap mot minh",
            "thang cap mot minh",
            "solo leveling",
        ],
    },
    MangaAliasEntry {
        canonical: "Jeonjijeok Dokja Sijeom",
        display: "Omniscient Reader",
        native: "전지적 독자 시점",
        aliases: &[
            "orv",
            "toan tri doc gia",
            "doc gia toan tri",
            "omniscient reader",
            "omniscient readers viewpoint",
        ],
    },
    MangaAliasEntry {
        canonical: "Sinui Tap",
        display: "Tower of God",
        native: "신의 탑",
        aliases: &["tog", "toa thap cua chua", "thap than", "tower of god"],
    },
    MangaAliasEntry {
        canonical: "Doraemon",
        display: "Doraemon",
        native: "ドラえもん",
        aliases: &[
            "chu meo may den tu tuong lai",
            "do re mon",
            "doremon",
            "doraemon",
        ],
    },
    MangaAliasEntry {
        canonical: "Crayon Shin-chan",
        display: "Crayon Shin-chan",
        native: "クレヨンしんちゃん",
        aliases: &["shin cau be but chi", "cau be but chi", "crayon shin chan"],
    },
    MangaAliasEntry {
        canonical: "InuYasha",
        display: "Inuyasha",
        native: "犬夜叉",
        aliases: &["khuyen da xoa", "inuyasha"],
    },
    MangaAliasEntry {
        canonical: "Fairy Tail",
        display: "Fairy Tail",
        native: "FAIRY TAIL",
        aliases: &["ft", "hoi phap su", "duoi tien", "fairy tail"],
    },
    MangaAliasEntry {
        canonical: "Rurouni Kenshin: Meiji Kenkaku Romantan",
        display: "Rurouni Kenshin",
        native: "るろうに剣心―明治剣客浪漫譚―",
        aliases: &["lang khach kenshin", "kenshin", "rurouni kenshin"],
    },
    MangaAliasEntry {
        canonical: "Yu☆Gi☆Oh!",
        display: "Yu-Gi-Oh!",
        native: "遊☆戯☆王",
        aliases: &["yugioh", "vua tro choi", "yu gi oh"],
    },
    MangaAliasEntry {
        canonical: "Yotsuba to!",
        display: "Yotsuba&!",
        native: "よつばと！",
        aliases: &["co be co 4 la", "yotsuba", "yotsuba to"],
    },
    MangaAliasEntry {
        canonical: "Made in Abyss",
        display: "Made in Abyss",
        native: "メイドインアビス",
        aliases: &["mia", "vuc tham bi an", "made in abyss"],
    },
    MangaAliasEntry {
        canonical: "Oyasumi Punpun",
        display: "Goodnight Punpun",
        native: "おやすみプンプン",
        aliases: &[
            "chuc ngu ngon punpun",
            "punpun",
            "goodnight punpun",
            "oyasumi punpun",
        ],
    },
    MangaAliasEntry {
        canonical: "20th Century Boys",
        display: "20th Century Boys",
        native: "20世紀少年",
        aliases: &["nhung chang trai the ky 20", "20th century boys"],
    },
    MangaAliasEntry {
        canonical: "PLUTO",
        display: "PLUTO",
        native: "PLUTO",
        aliases: &["pluto"],
    },
    MangaAliasEntry {
        canonical: "AKIRA",
        display: "AKIRA",
        native: "AKIRA",
        aliases: &["akira"],
    },
    MangaAliasEntry {
        canonical: "NANA",
        display: "NANA",
        native: "NANA",
        aliases: &["nana"],
    },
    MangaAliasEntry {
        canonical: "Fruits Basket",
        display: "Fruits Basket",
        native: "フルーツバスケット",
        aliases: &["gio trai cay", "hoa qua trang ram", "fruits basket"],
    },
    MangaAliasEntry {
        canonical: "WIND BREAKER",
        display: "WIND BREAKER",
        native: "WIND BREAKER",
        aliases: &["ke pha gio", "wind breaker", "windbreaker"],
    },
    MangaAliasEntry {
        canonical: "Ruridragon",
        display: "RuriDragon",
        native: "ルリドラゴン",
        aliases: &["ruri dragon", "ruri rong", "ruridragon"],
    },
    MangaAliasEntry {
        canonical: "Shuumatsu no Valkyrie",
        display: "Record of Ragnarok",
        native: "終末のワルキューレ",
        aliases: &[
            "ror",
            "dai chien nhan than",
            "record of ragnarok",
            "shuumatsu no valkyrie",
        ],
    },
    MangaAliasEntry {
        canonical: "Ansatsu Kyoushitsu",
        display: "Assassination Classroom",
        native: "暗殺教室",
        aliases: &[
            "lop hoc am sat",
            "thay giao koro",
            "assassination classroom",
            "ansatsu kyoushitsu",
        ],
    },
    MangaAliasEntry {
        canonical: "Yakusoku no Neverland",
        display: "The Promised Neverland",
        native: "約束のネバーランド",
        aliases: &[
            "tpn",
            "mien dat hua",
            "promised neverland",
            "yakusoku no neverland",
        ],
    },
    MangaAliasEntry {
        canonical: "Mushoku Tensei: Isekai Ittara Honki Dasu",
        display: "Mushoku Tensei: Jobless Reincarnation",
        native: "無職転生 ～異世界行ったら本気だす～",
        aliases: &[
            "that nghiep chuyen sinh",
            "mushoku tensei",
            "jobless reincarnation",
        ],
    },
    MangaAliasEntry {
        canonical: "Tensei shitara Slime Datta Ken",
        display: "That Time I Got Reincarnated as a Slime",
        native: "転生したらスライムだった件",
        aliases: &[
            "tensura",
            "chuyen sinh thanh slime",
            "rimuru",
            "tensei shitara slime",
        ],
    },
    MangaAliasEntry {
        canonical: "Ao Ashi",
        display: "Aoashi",
        native: "アオアシ",
        aliases: &["ao ashi", "aoashi"],
    },
    MangaAliasEntry {
        canonical: "Kaoru Hana wa Rin to Saku",
        display: "The Fragrant Flower Blooms With Dignity",
        native: "薫る花は凛と咲く",
        aliases: &[
            "hoa thom kieu hanh",
            "kaoru hana",
            "fragrant flower blooms with dignity",
        ],
    },
    MangaAliasEntry {
        canonical: "Akane-banashi",
        display: "Akane-banashi",
        native: "あかね噺",
        aliases: &["akane banashi", "chuyen ke akane"],
    },
    MangaAliasEntry {
        canonical: "Mairimashita! Iruma-kun",
        display: "Welcome to Demon School! Iruma-kun",
        native: "魔入りました！入間くん",
        aliases: &["iruma gia nhap ma gioi", "iruma kun", "mairimashita iruma"],
    },
    MangaAliasEntry {
        canonical: "Shangri-La Frontier",
        display: "Shangri-La Frontier",
        native: "シャングリラ・フロンティア",
        aliases: &[
            "slfr",
            "thu thach game rac",
            "shangri la frontier",
            "shangrila frontier",
        ],
    },
    MangaAliasEntry {
        canonical: "Kimi ni Todoke",
        display: "Kimi ni Todoke: From Me to You",
        native: "君に届け",
        aliases: &["gui toi ban", "kimi ni todoke"],
    },
    MangaAliasEntry {
        canonical: "Chi.: Chikyuu no Undou ni Tsuite",
        display: "Orb: On the Movements of the Earth",
        native: "チ。―地球の運動について―",
        aliases: &[
            "dia cau chuyen dong",
            "orb on the movements of the earth",
            "chikyuu no undou",
        ],
    },
    MangaAliasEntry {
        canonical: "Look Back",
        display: "Look Back",
        native: "ルックバック",
        aliases: &["ngoi lai phia sau", "look back"],
    },
    MangaAliasEntry {
        canonical: "Goodbye, Eri",
        display: "Goodbye, Eri",
        native: "さよなら絵梨",
        aliases: &["tam biet eri", "sayonara eri", "goodbye eri"],
    },
];

/// Strips Vietnamese diacritics, đ/Đ, punctuation, and extra whitespace.
pub fn normalize_search_text(input: &str) -> String {
    let folded = fold_vi_lowercase(input);
    let mut cleaned = String::with_capacity(folded.len());
    let mut prev_space = true;
    for ch in folded.chars() {
        let is_punct = matches!(
            ch,
            '-' | '_'
                | ':'
                | '·'
                | '/'
                | '\''
                | '"'
                | '’'
                | '!'
                | '?'
                | '.'
                | ','
                | '('
                | ')'
                | '['
                | ']'
                | '+'
                | '~'
                | '*'
                | '&'
        );
        if is_punct || is_js_whitespace(ch) {
            if !prev_space {
                cleaned.push(' ');
                prev_space = true;
            }
        } else {
            cleaned.push(ch);
            prev_space = false;
        }
    }
    while cleaned.ends_with(' ') {
        cleaned.pop();
    }
    cleaned
}

/// Optimal string alignment (restricted Damerau-Levenshtein) over UTF-16 code units to match JS indexing.
pub fn damerau_levenshtein(a: &str, b: &str) -> usize {
    let ua: Vec<u16> = a.encode_utf16().collect();
    let ub: Vec<u16> = b.encode_utf16().collect();
    let len_a = ua.len();
    let len_b = ub.len();
    if len_a == 0 {
        return len_b;
    }
    if len_b == 0 {
        return len_a;
    }
    let mut dp = vec![vec![0usize; len_b + 1]; len_a + 1];
    for (i, row) in dp.iter_mut().enumerate() {
        row[0] = i;
    }
    for (j, slot) in dp[0].iter_mut().enumerate() {
        *slot = j;
    }
    for i in 1..=len_a {
        for j in 1..=len_b {
            let cost = usize::from(ua[i - 1] != ub[j - 1]);
            let mut best = (dp[i - 1][j] + 1)
                .min(dp[i][j - 1] + 1)
                .min(dp[i - 1][j - 1] + cost);
            if i > 1 && j > 1 && ua[i - 1] == ub[j - 2] && ua[i - 2] == ub[j - 1] {
                best = best.min(dp[i - 2][j - 2] + 1);
            }
            dp[i][j] = best;
        }
    }
    dp[len_a][len_b]
}

fn max_typo_distance(length: usize) -> usize {
    if length <= 3 {
        0
    } else if length <= 5 {
        1
    } else if length <= 10 {
        2
    } else {
        3
    }
}

fn similarity_score(query: &str, candidate: &str) -> f64 {
    if query.is_empty() || candidate.is_empty() {
        return 0.0;
    }
    let q_len = query.encode_utf16().count();
    let c_len = candidate.encode_utf16().count();
    let max_len = q_len.max(c_len);
    let distance = damerau_levenshtein(query, candidate);
    if distance == 0 {
        return 1.0;
    }
    if distance > max_typo_distance(max_len) {
        return 0.0;
    }
    let sim = 1.0 - (distance as f64) / (max_len as f64);
    if sim >= 0.62 { sim } else { 0.0 }
}

fn build_entry_search_keys(entry: &MangaAliasEntry) -> Vec<(String, bool)> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut push = |raw: &str, is_alias: bool| {
        let norm = normalize_search_text(raw);
        if norm.is_empty() || !seen.insert(norm.clone()) {
            return;
        }
        out.push((norm, is_alias));
    };
    push(entry.canonical, false);
    push(entry.display, false);
    for &alias in entry.aliases {
        push(alias, true);
    }
    out
}

pub fn resolve_local_title_suggestions(raw_query: &str, limit: usize) -> LocalSuggestionsResponse {
    let q = normalize_search_text(raw_query);
    let q_utf16_len = q.encode_utf16().count();
    if q_utf16_len < 2 {
        return LocalSuggestionsResponse {
            exact_alias: None,
            has_prefix_match: false,
            suggestions: Vec::new(),
        };
    }

    let mut exact_alias: Option<TitleSuggestion> = None;
    let mut has_prefix_match = false;
    let mut by_canonical: Vec<(&'static str, TitleSuggestion)> = Vec::new();
    let q_tokens: Vec<&str> = q.split(' ').filter(|s| !s.is_empty()).collect();

    for entry in POPULAR_MANGA_LEXICON {
        let canonical_norm = normalize_search_text(entry.canonical);
        let display_norm = normalize_search_text(entry.display);
        let keys = build_entry_search_keys(entry);
        let mut best_reason: Option<&'static str> = None;
        let mut best_score = 0.0f64;

        for (key_norm, is_alias) in &keys {
            if key_norm == &q {
                best_reason = Some(
                    if canonical_norm.contains(&q) || display_norm.contains(&q) {
                        "prefix"
                    } else {
                        "alias"
                    },
                );
                best_score = 1.0;
                has_prefix_match = true;
                if !canonical_norm.contains(&q) && !display_norm.contains(&q) {
                    exact_alias = Some(TitleSuggestion {
                        query: entry.canonical.to_string(),
                        label: entry.display.to_string(),
                        subtitle: Some(entry.native.to_string()),
                        reason: "alias",
                        score: 1.0,
                    });
                }
                break;
            }
            if key_norm.starts_with(&q) || (q_utf16_len >= 4 && key_norm.contains(&q)) {
                has_prefix_match = true;
                let prefix_score = if key_norm.starts_with(&q) { 0.94 } else { 0.86 };
                let candidate_reason = if *is_alias { "alias" } else { "prefix" };
                if prefix_score > best_score {
                    best_score = prefix_score;
                    best_reason = Some(candidate_reason);
                }
            } else {
                let sim = similarity_score(&q, key_norm);
                if sim > best_score {
                    best_score = sim;
                    best_reason = Some(if *is_alias { "alias" } else { "typo" });
                }
                if q_tokens.len() == 1 && q_utf16_len >= 4 {
                    for token in key_norm.split(' ') {
                        if token.encode_utf16().count() < 4 {
                            continue;
                        }
                        let tok_sim = similarity_score(&q, token);
                        if tok_sim > best_score {
                            best_score = tok_sim;
                            best_reason = Some("typo");
                        }
                    }
                }
            }
        }

        if let Some(reason) = best_reason
            && best_score >= 0.62
        {
            let suggestion = TitleSuggestion {
                query: entry.canonical.to_string(),
                label: entry.display.to_string(),
                subtitle: Some(entry.native.to_string()),
                reason,
                score: best_score,
            };
            if let Some((_, existing)) =
                by_canonical.iter_mut().find(|(c, _)| *c == entry.canonical)
            {
                if best_score > existing.score {
                    *existing = suggestion;
                }
            } else {
                by_canonical.push((entry.canonical, suggestion));
            }
        }
    }

    let mut suggestions: Vec<TitleSuggestion> = by_canonical.into_iter().map(|(_, s)| s).collect();
    suggestions.sort_by(|a, b| b.score.total_cmp(&a.score));
    suggestions.truncate(limit);

    LocalSuggestionsResponse {
        exact_alias,
        has_prefix_match,
        suggestions,
    }
}

pub fn suggest_corrected_query(raw_query: &str) -> Option<TitleSuggestion> {
    let q = normalize_search_text(raw_query);
    if q.encode_utf16().count() < 2 {
        return None;
    }
    let res = resolve_local_title_suggestions(raw_query, 4);
    if let Some(exact) = res.exact_alias
        && normalize_search_text(&exact.query) != q
    {
        return Some(exact);
    }
    if res.has_prefix_match {
        return None;
    }
    let top = res.suggestions.into_iter().next()?;
    if top.score >= 0.72 && normalize_search_text(&top.query) != q {
        return Some(top);
    }
    None
}

pub fn build_relaxed_search_terms(raw_query: &str) -> Vec<String> {
    let clean = normalize_search_text(raw_query);
    if clean.is_empty() {
        return Vec::new();
    }
    let mut terms = Vec::new();
    let tokens: Vec<&str> = clean
        .split(' ')
        .filter(|t| t.encode_utf16().count() >= 3)
        .collect();
    if tokens.len() >= 2 {
        terms.push(tokens[..2].join(" "));
    }
    let mut by_len = tokens.clone();
    by_len.sort_by_key(|b| std::cmp::Reverse(b.encode_utf16().count()));
    if let Some(longest) = by_len.first() {
        let len = longest.chars().count();
        if len >= 5 {
            terms.push(longest.chars().take(len - 1).collect());
            if len >= 6 {
                terms.push(longest.chars().take((len - 2).max(4)).collect());
            }
        }
    }
    let mut seen = HashSet::new();
    terms
        .into_iter()
        .filter(|t| t != &clean && seen.insert(t.clone()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_vietnamese_aliases_acronyms_and_typos() {
        assert_eq!(
            normalize_search_text("Pháp Sư Tiễn Táng!"),
            "phap su tien tang"
        );
        assert_eq!(damerau_levenshtein("frieren", "freren"), 1);
        assert_eq!(damerau_levenshtein("piece", "peice"), 1);

        assert_eq!(
            resolve_local_title_suggestions("Pháp sư tiễn táng", 6)
                .exact_alias
                .unwrap()
                .query,
            "Sousou no Frieren"
        );
        assert_eq!(
            resolve_local_title_suggestions("JJK", 6)
                .exact_alias
                .unwrap()
                .query,
            "Jujutsu Kaisen"
        );
        assert_eq!(
            suggest_corrected_query("Freren").unwrap().query,
            "Sousou no Frieren"
        );
        assert_eq!(
            suggest_corrected_query("One Peice").unwrap().query,
            "One Piece"
        );
    }
}
