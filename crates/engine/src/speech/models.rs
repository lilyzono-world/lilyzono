//! The TinyASR models and the languages they recognize.
//!
//! Those for Vietnamese and English come with the app. Any other is downloaded once, when the user
//! picks its language.

use crate::files::Pinned;

/// A recognizer. Most understand several languages, but each recording in the one it is told.
pub struct Model {
    pub file: Pinned,
    /// The languages Studio offers it for, and what the model calls them. A language that another
    /// model recognizes better is left out.
    pub languages: &'static [(&'static str, &'static str)],
}

macro_rules! model {
    ($name:literal, $sha256:literal, $bytes:literal, [$($language:expr),+]) => {
        Model {
            file: Pinned {
                name: concat!($name, ".tzf.gz"),
                url: concat!(
                    "https://huggingface.co/TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models/",
                    $name,
                    ".tzf.gz"
                ),
                sha256: $sha256,
                bytes: $bytes,
            },
            languages: &[$($language),+],
        }
    };
}

/// Of the two with good English this one gets fewer words wrong: 8.7% against 10.7% of 2,532.
pub static MODELS: [Model; 37] = [
    model!(
        "vi",
        "57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe",
        36_794_068,
        [("vi", "vi")]
    ),
    model!(
        "en-ru-uk",
        "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53",
        33_400_935,
        [("en", "en"), ("ru", "ru"), ("uk", "uk")]
    ),
    model!(
        "am",
        "51a75b6df8bdc1b1d220015c5a9849499dfe63b8e1c59b7e9d4fa5777f6bb827",
        36_730_123,
        [("am", "am")]
    ),
    model!(
        "ar",
        "ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3",
        31_288_180,
        [("ar", "ar")]
    ),
    model!(
        "be",
        "550c75a2e67f7d9a8f9a294a30d174ea3d4e6823035ce7905581f034c406f744",
        36_771_925,
        [("be", "be")]
    ),
    model!(
        "bg-sr-hr-bs-sl-mk",
        "5a0818f88129b4ca15a6e5684901329a056661d9b8b8025d69ac8bb242d9d189",
        36_792_910,
        [
            ("bg", "bg"),
            ("sr", "sr"),
            ("sr-Latn", "sr_latn"),
            ("hr", "hr"),
            ("bs", "bs"),
            ("sl", "sl"),
            ("mk", "mk")
        ]
    ),
    model!(
        "bn",
        "acf676cdf33b97072f83224a5af7af105f1a4d86d7e448b6a4afc5d387cba791",
        35_834_382,
        [("bn", "bn")]
    ),
    model!(
        "el",
        "d3f8672c1908d2bcc34c92ee33b32ea89deea0c0e94559b923d5b4a7f3cc2361",
        35_845_004,
        [("el", "el")]
    ),
    model!(
        "en-es-it-pt",
        "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20",
        32_201_841,
        [("es", "es"), ("it", "it"), ("pt", "pt")]
    ),
    model!(
        "en-km",
        "3c967ecf85208ef859f8610084df306b844f01a82f072aeda1413f960774d590",
        30_127_841,
        [("km", "km")]
    ),
    model!(
        "fa",
        "88dce8f9af55e337f325834222808017fe5764a35e5a8ac52375b4779808e71f",
        35_815_690,
        [("fa", "fa")]
    ),
    model!(
        "fr-de",
        "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226",
        32_274_593,
        [("fr", "fr"), ("de", "de")]
    ),
    model!(
        "gu-bn-pa-si-or-as",
        "5199fb8981ed019731d7baa1b078043607814b9c10ee76f0ef741a4583d9c83d",
        38_290_793,
        [
            ("gu", "gu"),
            ("pa", "pa"),
            ("si", "si"),
            ("or", "or"),
            ("as", "as")
        ]
    ),
    model!(
        "he",
        "dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365",
        37_799_563,
        [("he", "he")]
    ),
    model!(
        "hi-mr-ur",
        "e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed",
        31_845_582,
        [("hi", "hi"), ("mr", "mr"), ("ur", "ur")]
    ),
    model!(
        "hu-fi-et",
        "1a9748a89206e1dd0d34111d36e9c26e6ce81118da9258287601adcaaebca353",
        37_774_766,
        [("hu", "hu"), ("fi", "fi"), ("et", "et")]
    ),
    model!(
        "id-ms",
        "5f4dc3a9a59b4ffbac3dfcef3cbd487c1859cb3967f38c1400e7a85230ae7eac",
        31_307_736,
        [("id", "id"), ("ms", "ms")]
    ),
    model!(
        "ja",
        "a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7",
        38_764_152,
        [("ja", "ja")]
    ),
    model!(
        "ka-hy",
        "28977ea8f4dae34968e1bc8f717dc8c34773fdbad97e5991c4fa369e22e5d73b",
        36_813_389,
        [("ka", "ka"), ("hy", "hy")]
    ),
    model!(
        "kk-ky",
        "9af0bc3bb49824d7c5e02a9f81118b19d5d8984af75479a8ab18e8e0ccc7bd12",
        37_766_858,
        [("kk", "kk"), ("ky", "ky")]
    ),
    model!(
        "ko",
        "90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0",
        37_771_646,
        [("ko", "ko")]
    ),
    model!(
        "ku",
        "142e1985f19571e75761fecd7d40d27d67f6c21090e4245cdebbb28205b08ae8",
        36_787_158,
        [("ku", "ku-Kurmanji"), ("ckb", "ku-Sorani")]
    ),
    model!(
        "lt-lv",
        "908d833e27a77289c20ff114b9567e45836d33eb7b79af037df649906b7d6991",
        36_807_639,
        [("lt", "lt"), ("lv", "lv")]
    ),
    model!(
        "mn",
        "4ad0c074a4996f2e7de27a96504b5967fb53dc218b1c701c7c7b34d87f50f295",
        36_715_471,
        [("mn", "mn")]
    ),
    model!(
        "my",
        "d0deec7b8c745e5f66424c3b98e745d300b0c5f881372a040216dfcbdffda7ce",
        35_838_550,
        [("my", "my")]
    ),
    model!(
        "nl-sv-no-da-is-af",
        "f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234",
        38_278_216,
        [
            ("nl", "nl"),
            ("sv", "sv"),
            ("nb", "no-Bokmål"),
            ("nn", "no-Nynorsk"),
            ("da", "da"),
            ("is", "is"),
            ("af", "af")
        ]
    ),
    model!(
        "pl-cs-sk",
        "66ecf9a7b787e9dc77e8b1eb56357e38f309101ea8c531825b34961f8da891fd",
        31_813_763,
        [("pl", "pl"), ("cs", "cs"), ("sk", "sk")]
    ),
    model!(
        "ro-sq",
        "3ded1e7a2330cf38ebabbf1521d90f91ab6f3c32fbf01be009910fc190546d91",
        36_809_390,
        [("ro", "ro"), ("sq", "sq")]
    ),
    model!(
        "ta-te-kn-ml",
        "650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853",
        38_749_394,
        [("ta", "ta"), ("te", "te"), ("kn", "kn"), ("ml", "ml")]
    ),
    model!(
        "tg",
        "362f72d70df36b7c7dfeb78b440165d2c3035468dcb39eed0997aa371ebe2f69",
        36_742_394,
        [("tg", "tg")]
    ),
    model!(
        "th-lo",
        "0293cfe94a3a344c308365e348570427d6436f7bcc737da961d69eedc4c2b7d8",
        36_804_870,
        [("th", "th"), ("lo", "lo")]
    ),
    model!(
        "tk",
        "17c8a03f92f6a80f3d20536fea81b685b8fe801f7b2226c767cf0f27fb27c967",
        36_778_359,
        [("tk", "tk")]
    ),
    model!(
        "tr-az",
        "8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78",
        31_313_496,
        [("tr", "tr"), ("az", "az")]
    ),
    model!(
        "tt-ba",
        "3417ec872ce7cd9fff0935534a01d788d05b66d5c3e1b6c84f2b46d020442052",
        37_754_681,
        [("tt", "tt"), ("ba", "ba")]
    ),
    model!(
        "uz",
        "28593eb4d94907077162a508c3953913e25ee1ae7e1c49888812e86e4a955546",
        34_192_838,
        [("uz-Latn", "uz-Latn"), ("uz-Cyrl", "uz-Cyrl")]
    ),
    model!(
        "yue",
        "8e7cce5aed5c546930259bb7f0eb5073b72194c2a403775b5b30e00c32fec29e",
        39_728_127,
        [("yue", "yue")]
    ),
    model!(
        "zh",
        "533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59",
        37_248_428,
        [("zh-Hans", "zh-Hans"), ("zh-Hant", "zh-Hant")]
    ),
];

/// The model for a language of Studio's list, and what it calls the language.
pub fn find(code: &str) -> Option<(&'static Model, &'static str)> {
    MODELS.iter().find_map(|model| {
        let (_, tag) = model.languages.iter().find(|(own, _)| *own == code)?;
        Some((model, *tag))
    })
}
