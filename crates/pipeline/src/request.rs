//! What a request to LilyDive means, when it only names things that are in Studio.
//!
//! "Dịch trang 5 rồi so sánh" needs no language model: every word of it is the
//! name of a control, a page, or a word that changes nothing. A request counts
//! as understood only when all of its words are accounted for like that. One
//! word more ("không", "trừ trang bìa", "nếu") and it is left for the model.
//!
//! What a control may do without the user's own click is not decided here.

use std::cell::OnceCell;
use std::collections::HashSet;

use icu_normalizer::{ComposingNormalizerBorrowed, DecomposingNormalizerBorrowed};
use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};

/// A longer request says more than names. The name of a control has 80 letters at most.
const MAX_LETTERS: usize = 300;

/// Something in Studio that can be pressed or chosen from.
#[derive(Clone, Debug, Default)]
pub struct Control<'a> {
    /// What it is, whatever language its name is in. A button and the menu item that presses it
    /// have the same one, and no others.
    pub key: &'a str,
    pub name: &'a str,
    /// For what can be on or off.
    pub on: Option<bool>,
    /// For a list: its options, and the one chosen.
    pub options: Vec<&'a str>,
    pub chosen: Option<usize>,
    /// On screen, or in a menu or tab that can be opened from there. What is not may still come
    /// up: the export buttons do once a page is typeset.
    pub near: bool,
}

/// One thing to do: press a control, or choose an option of a list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Act {
    pub control: usize,
    pub option: Option<usize>,
    /// What a control that is on or off is to be. Pressing it again would undo that.
    pub on: Option<bool>,
    /// The user has not named this step, which only brings up the pages for the work after it.
    pub aside: bool,
}

/// The phrases of the tables below.
fn phrases(all: &str) -> impl Iterator<Item = &str> {
    all.split(" | ")
}

/// Words that act at once when they are all the user said. DeskDive does the same for "stop". No
/// word allows a step: anyone in the room, or a video, could say it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Command {
    Stop,
    Pause,
    Resume,
    Refuse,
    Allow,
    /// Turn the microphone off.
    Mute,
    /// Close LilyDive.
    Close,
    /// Open the Companion or the Agent tab. LilyDive itself can do nothing in them.
    Companion,
    Agent,
}

impl Command {
    pub fn name(self) -> &'static str {
        match self {
            Command::Stop => "stop",
            Command::Pause => "pause",
            Command::Resume => "resume",
            Command::Refuse => "refuse",
            Command::Allow => "allow",
            Command::Mute => "mute",
            Command::Close => "close",
            Command::Companion => "companion",
            Command::Agent => "agent",
        }
    }
}

const COMMANDS: [(Command, &str); 9] = [
    (
        Command::Stop,
        "dừng | dừng lại | dừng ngay | thôi | hủy | stop | cancel",
    ),
    (
        Command::Pause,
        "tạm dừng | đợi đã | đợi chút | chờ chút | khoan | khoan đã | pause | wait | hold on",
    ),
    (
        Command::Resume,
        "tiếp tục | tiếp đi | làm tiếp | làm tiếp đi | continue | go on | resume",
    ),
    (Command::Refuse, "không | không được | đừng | no | don't"),
    (
        Command::Allow,
        "có | được | đồng ý | cho phép | ok | okay | yes | allow",
    ),
    (
        Command::Mute,
        "tắt micro | tắt mic | tắt micrô | tắt mi cờ rô | tắt micro đi | đừng nghe nữa | \
         turn off the microphone | turn the microphone off | microphone off | mute | \
         stop listening",
    ),
    (
        Command::Close,
        "tắt lilydive | đóng lilydive | thoát lilydive | tắt lily dive | đóng lily dive | \
         thoát lily dive | close lilydive | turn off lilydive | exit lilydive | \
         close lily dive | turn off lily dive | exit lily dive",
    ),
    (
        Command::Companion,
        "đồng hành | mở đồng hành | bật đồng hành | chuyển sang đồng hành | companion | \
         open companion | open the companion | start companion",
    ),
    (
        Command::Agent,
        "agent | mở agent | mở tab agent | mở thẻ agent | open agent | open the agent | \
         open the agent tab",
    ),
];

pub fn command(text: &str) -> Option<Command> {
    let said = words(text).join(" ");
    let (command, _) = COMMANDS
        .iter()
        .find(|(_, all)| phrases(all).any(|phrase| phrase == said))?;
    Some(*command)
}

/// Between two parts of a request. Punctuation reads as `BREAK`.
const BETWEEN: &str = "; | rồi | và | xong | thì | sau | đó | then | and";
const BREAK: &str = ";";
/// Words before and after a name that change nothing about the request.
const BEFORE: &str = "mở | mở ra | bấm | bấm vào | nhấn | nhấn vào | ấn | ấn vào | chọn | vào | xem | \
     chuyển | chuyển sang | chuyển qua | chuyển đến | đổi | đổi sang | sang | qua | đến | \
     tới | về | trở về | trở lại | quay về | quay lại | nhảy đến | nhảy tới | lấy | chế độ | bảng | \
     hãy | bạn | lily | lily ơi | lilydive | ê | ơi | làm ơn | vui lòng | giờ | \
     bây giờ | dùng | sử dụng | bảo | nhờ | kêu | tôi muốn | mình muốn | giúp | giúp tôi | giúp mình | cho | cho tôi | \
     cho mình | cho tôi xem | cho em | giúp em | nút | tab | thẻ | mục | phần | menu | open | open up | click | \
     click on | press | select | choose | use | go | go to | go back to | jump to | switch | switch to | change | \
     change to | set | show | show me | view | please | can you | could you | i want to | \
     let me see | now | the | a | ask | have";
const AFTER: &str = "đi | nhé | nha | nào | với | luôn | ngay | lại | lên | ra | giúp | giúp tôi | \
     giúp mình | giúp em | giùm | giùm tôi | giùm mình | giùm em | hộ | hộ tôi | hộ mình | \
     hộ em | cho tôi | cho mình | cho em | nó | được không | được chứ | please | for me | \
     now | it | this | again | button | tab | menu | panel | mode";
const ON: &str = "bật | hiện | hiển thị | turn on | enable | switch on";
const OFF: &str = "tắt | ẩn | đóng | thoát | thoát khỏi | turn off | disable | hide | close | \
     exit | leave";

const THIS_PAGE: &str = "trang này | trên trang này | ở trang này | của trang này | trong trang này | \
     trang hiện tại | trang đang mở | trang đang xem | this page | on this page | \
     in this page | from this page | the current page";
const ALL_PAGES: &str = "tất cả | tất cả trang | tất cả các trang | trên tất cả các trang | toàn bộ | \
     toàn bộ trang | toàn bộ các trang | mọi trang | hết | hết các trang | cả chương | all | \
     all pages | all the pages | on all pages | every page | everything | the whole chapter";

/// The page after or before the open one, as a name of it and as the place of work.
const NEXT: &str = "trang sau | trang tiếp | trang tiếp theo | trang kế | trang kế tiếp | \
     next page | the next page";
const PREVIOUS: &str = "trang trước | trang trước đó | previous page | the previous page";

const PAGE_NEXT: &str = "page:next";
const PAGE_PREVIOUS: &str = "page:previous";

const TRANSLATE: &str = "translate-submit-btn";
/// Work on the pages chosen by the switch between this page and all pages.
const WORK: [&str; 4] = [
    "detect-submit-btn",
    "clean-submit-btn",
    TRANSLATE,
    "submit-btn",
];
const ONE: &str = "scope:page";
const EVERY: &str = "scope:all";

/// What people say for a control besides its name on screen, which is in one language only.
const ALSO: &[(&str, &str)] = &[
    (
        "detect-submit-btn",
        "quét | quét thoại | quét lời thoại | quét chữ | tìm chữ | tìm thoại | \
         tìm lời thoại | nhận dạng chữ | nhận diện chữ | đọc chữ | ocr | scan | scan text | \
         scan dialogue | detect text | detect the text | detect dialogue | find text | \
         find the text | find dialogue",
    ),
    (
        "clean-submit-btn",
        "xóa chữ | xóa thoại | xóa chữ gốc | xóa lời thoại | tẩy chữ | làm sạch | clean | \
         clean text | remove text | remove the text | erase text | erase the text",
    ),
    (
        TRANSLATE,
        "dịch | dịch truyện | dịch và dàn chữ | translate | retranslate | translate and typeset",
    ),
    (
        "submit-btn",
        "dàn chữ | chèn chữ | điền chữ | ghép chữ | typeset | letter | insert text | \
         insert the text",
    ),
    (
        PAGE_NEXT,
        "sang trang | qua trang | lật trang | next | turn the page",
    ),
    (PAGE_NEXT, NEXT),
    (PAGE_PREVIOUS, "lùi một trang | back a page"),
    (PAGE_PREVIOUS, PREVIOUS),
    (
        "canvas-zoom-in",
        "phóng to | phóng to hơn | to hơn | zoom in | bigger",
    ),
    ("canvas-zoom-out", "thu nhỏ | nhỏ hơn | zoom out | smaller"),
    (
        "canvas-zoom-reset",
        "vừa khung | vừa màn hình | fit | fit to window | fit to screen | fit the page",
    ),
    (
        "view:rendered",
        "bản dịch | bản đã dịch | thành phẩm | kết quả | rendered | the result | result | \
         the translation",
    ),
    (
        "view:clean",
        "bản sạch | trang sạch | bản đã xóa chữ | cleaned | clean page | cleaned page",
    ),
    (
        "view:original",
        "bản gốc | ảnh gốc | trang gốc | original | original page",
    ),
    ("view:mask", "lớp mask | mask | mặt nạ | mask layer"),
    (
        "view:split",
        "so sánh | so sánh với bản gốc | so sánh bản gốc | compare | \
         compare with the original",
    ),
    (
        "mode-read-tab",
        "đọc | đọc truyện | read | read mode | reading | reading mode",
    ),
    (
        "mode-edit-tab",
        "sửa | chỉnh sửa | chuyển sang chỉnh sửa | chuyển qua chỉnh sửa | edit | edit mode | \
         editing | editing mode",
    ),
    ("tool:brush", "cọ | cọ vẽ | bút vẽ | brush"),
    ("tool:erase", "tẩy | cục tẩy | eraser"),
    (
        "tool:clone",
        "clone stamp | đóng dấu | đóng dấu sao chép | clone",
    ),
    ("tool:mask-add", "cọ mask | cọ tô mask | mask brush"),
    ("tool:mask-erase", "tẩy mask | tẩy nét mask | mask eraser"),
    (
        "add-pages",
        "thêm ảnh | thêm trang | mở ảnh | mở file | mở tệp | nhập ảnh | add images | \
         add pages | open images | open files | open a file",
    ),
    (
        "open-project",
        "mở dự án | mở lzp | dự án | open project | project",
    ),
    (
        "model-picker-toggle",
        "bộ dịch | model dịch | model | translator | translation model",
    ),
    (
        "canvas-toggle-boxes",
        "khung thoại | khung chữ | speech boxes | text boxes | boxes",
    ),
    (
        "canvas-fullscreen",
        "toàn màn hình | full màn hình | fullscreen | full screen",
    ),
    (
        "toggle-page-dock",
        "dải trang | danh sách trang | page strip | page list",
    ),
    ("dock-layers", "lớp | các lớp | layers"),
    (
        "dock-edit",
        "lời thoại | sửa thoại | sửa lời thoại | dialogue",
    ),
    (
        "dock-settings",
        "cấu hình | cài đặt | thiết lập | tùy chọn | config | configuration | settings | \
         options",
    ),
    (
        "open-guide",
        "hướng dẫn | hướng dẫn sử dụng | quick guide | guide",
    ),
    (
        "open-shortcuts",
        "phím tắt | shortcuts | keyboard shortcuts",
    ),
    (
        "studio-find-open",
        "tìm và thay | tìm và thay thế | find and replace",
    ),
    (
        "studio-names-open",
        "tên và thuật ngữ | thuật ngữ | names and terms | glossary",
    ),
    (
        "studio-quality-open",
        "chất lượng | kiểm tra chất lượng | kiểm tra bản dịch | kiểm tra lại bản dịch | \
         project quality | quality check | check the translation",
    ),
    (
        "studio-memory-open",
        "câu đã dịch | past lines | translation memory",
    ),
    (
        "studio-batch-open",
        "hàng loạt | dịch hàng loạt | xử lý hàng loạt | batch",
    ),
    ("theme-toggle", "đổi nền | đổi giao diện | theme"),
    (
        "translator:free",
        "google | google dịch | dịch google | google translate",
    ),
    (
        "translator:chatgpt",
        "chatgpt | chat gpt | chát gpt | chat g p t | gpt",
    ),
    ("translator:jvr-9-quality", "jvr 9 | jvr9 | jvr 9 quality"),
    ("translator:jvr-lite", "jvr lite | jvr 7 lite"),
    (
        "export:lzp",
        "lưu | lưu dự án | lưu dự án lzp | save | save project | save the project",
    ),
];

/// What people say before the format of an export, and the formats by the key of the control.
const EXPORT: &str = "xuất | xuất ra | xuất thành | xuất sang | xuất file | xuất tệp | \
     xuất ra file | lưu | lưu thành | tải | tải về | export | export a | export as | \
     export as a | export to | export it as | export it to | export the page as | save | \
     save a | save as | save it as | download";
const FORMATS: &[(&str, &str)] = &[
    ("export:pdf", "pdf"),
    (
        "export:png",
        "png | png folder | thư mục png | ảnh | images | pictures",
    ),
    ("export:psd", "psd | psd folder | thư mục psd"),
    ("export:lzp", "lzp"),
];

/// The same for one side of something that is on or off.
const SIDES: &[(&str, bool, &str)] = &[
    (
        "theme-toggle",
        true,
        "giao diện tối | chế độ tối | nền tối | nền đen | dark | dark mode | dark theme",
    ),
    (
        "theme-toggle",
        false,
        "giao diện sáng | chế độ sáng | nền sáng | nền trắng | light | light mode | \
         light theme",
    ),
];

/// The list of languages to translate into. Every translator that offers any has its own.
const TARGET: &str = "target";
const SOURCE: &str = "source-lang";
/// What goes before an option of these lists.
const LISTS: &[(&[&str], &str)] = &[
    (
        &[TARGET],
        "dịch sang | dịch ra | dịch thành | dịch qua | ngôn ngữ đích | translate to | \
         translate into | target language",
    ),
    (
        &[SOURCE],
        "dịch từ | dịch truyện | ngôn ngữ gốc | truyện gốc | truyện | truyện này | \
         translate from | source language | comic is in | comic is",
    ),
    (
        &["ui-language"],
        "giao diện | ngôn ngữ giao diện | ngôn ngữ | interface | interface language | \
         language",
    ),
];
/// What people say for an option of a list, by its names in both languages of Studio.
const CHOICES: &[(&str, &str, &str)] = &[
    (
        "sfx-mode",
        "giữ sfx | keep sfx",
        "giữ sfx | giữ hiệu ứng | giữ hiệu ứng âm thanh | giữ chữ hiệu ứng | keep sfx | \
         keep sound effects | keep the sound effects",
    ),
    (
        "sfx-mode",
        "xóa sfx | remove sfx",
        "xóa sfx | xóa hiệu ứng | xóa hiệu ứng âm thanh | xóa chữ hiệu ứng | remove sfx | \
         remove sound effects | remove the sound effects",
    ),
    (
        "reading-order",
        "phải trái | right left",
        "phải sang trái | từ phải sang trái | đọc từ phải sang trái | \
         hướng đọc phải sang trái | hướng đọc từ phải sang trái | right to left | \
         read right to left | read from right to left",
    ),
    (
        "reading-order",
        "trái phải | left right",
        "trái sang phải | từ trái sang phải | đọc từ trái sang phải | \
         hướng đọc trái sang phải | hướng đọc từ trái sang phải | left to right | \
         read left to right | read from left to right",
    ),
];
/// Between the name of a list and an option, and between work and a language.
const INTO: &str = "sang | thành | là | qua | ra | to | into | as";
const IN_LANGUAGE: &str = "sang | ra | thành | to | into";
/// Between work and who does it, and the other way round, where there may also be nothing.
const BY: &str = "bằng | với | with | using | by";
const DOES: &str = "để | to";
/// What the keys of the translators begin with.
const TRANSLATOR: &str = "translator:";
/// Before the number of a page: a name of the page, or where the work is.
const PAGE: &str = "trang số | trang thứ | trang | page";
const ON_PAGE: &str = "trang số | ở trang | trang | on page | page";
/// The same for the first of several pages, and what is between it and the last.
const FROM_PAGE: &str = "từ trang | trang | các trang | from page | from pages | page | pages";
const TO_PAGE: &str = "đến trang | tới trang | đến | tới | to page | through page | to | through";
/// More pages than this are for the model, which may find a better way than one after the other.
const MAX_PAGES: usize = 10;
const FIRST: &str = "trang đầu | trang đầu tiên | first page";
const LAST: &str = "trang cuối | trang cuối cùng | last page";

/// The names of a language in both languages of Studio.
const LANGUAGES: &[&str] = &[
    "tiếng việt | việt | vietnamese",
    "tiếng anh | anh | english",
    "tiếng nhật | nhật | japanese",
    "tiếng hàn | tiếng hàn quốc | hàn | korean",
    "tiếng trung | tiếng trung quốc | tiếng hoa | trung | chinese",
    "tiếng tây ban nha | tây ban nha | spanish",
    "tiếng bồ đào nha | tiếng bồ đào nha brazil | bồ đào nha | portuguese | portuguese brazil",
    "tiếng indonesia | indonesia | indonesian",
    "tiếng pháp | pháp | french",
    "tiếng đức | đức | german",
    "tiếng ý | ý | italian",
];

/// The words alone, in lower case and one spelling: also of "xoá" and "xóa".
fn words(text: &str) -> Vec<String> {
    let nfd = DecomposingNormalizerBorrowed::new_nfd();
    let mut letters: Vec<char> = nfd.normalize(&text.to_lowercase()).chars().collect();
    // The mark of a tone goes to the first of these two vowels.
    for i in 0..letters.len().saturating_sub(2) {
        let tone = matches!(
            letters[i + 2],
            '\u{300}' | '\u{301}' | '\u{303}' | '\u{309}' | '\u{323}'
        );
        if tone && matches!(letters[i], 'o' | 'u') && matches!(letters[i + 1], 'a' | 'e' | 'y') {
            letters.swap(i + 1, i + 2);
        }
    }
    let text: String = letters.into_iter().collect();
    let text = ComposingNormalizerBorrowed::new_nfc().normalize(&text);
    let groups = CodePointMapData::<GeneralCategory>::new();
    let word = |ch: char| {
        ch == '\''
            || GeneralCategoryGroup::Letter.contains(groups.get(ch))
            || GeneralCategoryGroup::Number.contains(groups.get(ch))
    };
    text.replace('’', "'")
        .split(|ch| !word(ch))
        .filter(|word| !word.is_empty())
        .map(str::to_string)
        .collect()
}

/// The same for a request, with `BREAK` where it has punctuation between two words.
fn sentence(text: &str) -> Vec<String> {
    let mut all = Vec::new();
    for part in text.split([',', ';', '.', '\n', '、', '。']) {
        let words = words(part);
        if words.is_empty() {
            continue;
        }
        if !all.is_empty() {
            all.push(BREAK.to_string());
        }
        all.extend(words);
    }
    all
}

/// Without tones and other marks, which speech recognition often gets wrong.
fn bare(text: &str) -> String {
    let groups = CodePointMapData::<GeneralCategory>::new();
    DecomposingNormalizerBorrowed::new_nfd()
        .normalize(text)
        .chars()
        .filter(|ch| !GeneralCategoryGroup::Mark.contains(groups.get(*ch)))
        .map(|ch| if ch == 'đ' { 'd' } else { ch })
        .collect()
}

/// A page number in digits or words, up to 99, also without tones.
fn number(text: &str) -> Option<usize> {
    if let Ok(number) = text.parse() {
        return Some(number);
    }
    const EN: [&str; 21] = [
        "zero",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
        "eleven",
        "twelve",
        "thirteen",
        "fourteen",
        "fifteen",
        "sixteen",
        "seventeen",
        "eighteen",
        "nineteen",
        "twenty",
    ];
    if let Some(number) = EN.iter().position(|word| *word == text) {
        return Some(number);
    }
    let digit = |word: &str| {
        Some(match word {
            "mot" => 1,
            "hai" => 2,
            "ba" => 3,
            "bon" | "tu" => 4,
            "nam" | "lam" => 5,
            "sau" => 6,
            "bay" => 7,
            "tam" => 8,
            "chin" => 9,
            _ => return None,
        })
    };
    // "Trang sau" is the next page, not the sixth.
    if text == "sau" {
        return None;
    }
    match bare(text).split(' ').collect::<Vec<_>>()[..] {
        ["muoi"] => Some(10),
        [one] => digit(one),
        ["muoi", one] => Some(10 + digit(one)?),
        [ten, "muoi"] => Some(10 * digit(ten)?),
        [ten, "muoi", one] => Some(10 * digit(ten)? + digit(one)?),
        _ => None,
    }
}

/// Which pages a part of the request is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Pages {
    /// Not said.
    Any,
    This,
    All,
    Next,
    Previous,
    /// The first and the last of them.
    From(usize, usize),
}

/// Words left of a part of the request after taking away what changes nothing.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct Reading {
    words: String,
    pages: Pages,
    /// It is to be turned on or off.
    side: Option<bool>,
}

/// The words that a control goes by.
struct Called {
    /// What else it is called, with the side of a switch that is meant by it, and its name.
    names: Vec<(String, Option<bool>)>,
    /// What may go before an option.
    lists: Vec<String>,
    /// With whether the name of the list is part of it, as in "Xóa SFX". It is then enough.
    options: Vec<(String, bool)>,
    /// What else is enough for an option.
    choices: Vec<(String, usize)>,
}

/// The tables above and the names on the screen, all with or all without tones.
struct Book {
    write: fn(&str) -> String,
    called: Vec<Called>,
    before: Vec<String>,
    after: Vec<String>,
    sides: Vec<(String, bool)>,
    pages: Vec<(String, Pages)>,
    on_page: Vec<String>,
    page: Vec<String>,
    from_page: Vec<String>,
    to_page: Vec<String>,
    first: Vec<String>,
    last: Vec<String>,
    into: Vec<String>,
    in_language: Vec<String>,
    by: Vec<String>,
    does: Vec<String>,
    languages: Vec<Vec<String>>,
}

impl Book {
    fn new(controls: &[Control], write: fn(&str) -> String) -> Self {
        let all = |all: &str| phrases(all).map(write).collect::<Vec<_>>();
        let with = |names: &str, side: bool| {
            phrases(names)
                .map(write)
                .map(move |n| (n, side))
                .collect::<Vec<_>>()
        };
        let mut before = all(BEFORE);
        let mut sides = [with(ON, true), with(OFF, false)].concat();
        // Without tones "ấn", press, is the same as "ẩn", hide.
        let press = before.clone();
        before.retain(|word| sides.iter().all(|(side, _)| side != word));
        sides.retain(|(side, _)| !press.contains(side));
        // And "dùng", use, is the same as "đừng", do not.
        before.retain(|word| word != "dung");
        let pages = [
            (THIS_PAGE, Pages::This),
            (ALL_PAGES, Pages::All),
            (NEXT, Pages::Next),
            (PREVIOUS, Pages::Previous),
        ];
        Self {
            write,
            called: controls.iter().map(|c| Called::new(c, write)).collect(),
            before,
            after: all(AFTER),
            sides,
            pages: pages
                .iter()
                .flat_map(|(names, pages)| phrases(names).map(|n| (write(n), *pages)))
                .collect(),
            on_page: all(ON_PAGE),
            page: all(PAGE),
            from_page: all(FROM_PAGE),
            to_page: all(TO_PAGE),
            first: all(FIRST),
            last: all(LAST),
            into: all(INTO),
            in_language: all(IN_LANGUAGE),
            by: all(BY),
            does: all(DOES),
            languages: LANGUAGES.iter().map(|names| all(names)).collect(),
        }
    }

    /// The same words, or the same language in Studio's other language.
    fn same_option(&self, option: &str, said: &str) -> bool {
        let has = |names: &[String], name: &str| names.iter().any(|n| n == name);
        option == said
            || self
                .languages
                .iter()
                .any(|names| has(names, option) && has(names, said))
    }

    /// The page of which `said` is the name.
    fn page_number(&self, said: &str) -> Option<usize> {
        let mut names = self.page.iter();
        names.find_map(|name| without_start(said, name).and_then(number))
    }

    /// Takes "từ trang 2 đến trang 4" away from the end of `words`.
    fn without_pages<'a>(&self, words: &'a str) -> Option<(&'a str, Pages)> {
        self.to_page.iter().find_map(|to| {
            let (words, last) = words.rsplit_once(&format!(" {to} "))?;
            let last = number(last)?;
            self.from_page.iter().find_map(|from| {
                let (rest, first) = words.rsplit_once(&format!(" {from} "))?;
                let first = number(first)?;
                (first < last).then_some((rest, Pages::From(first, last)))
            })
        })
    }

    /// The option of control `i` that is meant, with the name of the list before it.
    fn option(&self, i: usize, said: &str) -> Option<usize> {
        let Called {
            lists,
            options,
            choices,
            ..
        } = &self.called[i];
        if let Some((_, option)) = choices.iter().find(|(choice, _)| choice == said) {
            return Some(*option);
        }
        let find = |said: &str| {
            options
                .iter()
                .position(|(option, _)| self.same_option(option, said))
        };
        for list in lists {
            let Some(rest) = without_start(said, list) else {
                continue;
            };
            let after = self.into.iter().find_map(|word| without_start(rest, word));
            if let Some(option) = find(rest).or_else(|| find(after?)) {
                return Some(option);
            }
        }
        options
            .iter()
            .position(|(option, enough)| *enough && option == said)
    }

    /// All ways to read a part of the request, the one with the most words first.
    fn readings(&self, text: &str) -> Vec<Reading> {
        let first = Reading {
            words: (self.write)(text),
            pages: Pages::Any,
            side: None,
        };
        let mut seen = HashSet::from([first.clone()]);
        let mut all = vec![first];
        let mut at = 0;
        while let Some(reading) = all.get(at).cloned() {
            at += 1;
            let mut add = |words: &str, pages: Pages, side: Option<bool>| {
                let words = words.to_string();
                let next = Reading { words, pages, side };
                if seen.insert(next.clone()) {
                    all.push(next);
                }
            };
            let Reading { words, pages, side } = &reading;
            for start in &self.before {
                if let Some(rest) = without_start(words, start) {
                    add(rest, *pages, *side);
                }
            }
            for end in &self.after {
                if let Some(rest) = without_end(words, end) {
                    add(rest, *pages, *side);
                }
            }
            if side.is_none() {
                for (start, side) in &self.sides {
                    if let Some(rest) = without_start(words, start) {
                        add(rest, *pages, Some(*side));
                    }
                }
            }
            if *pages == Pages::Any {
                for (end, pages) in &self.pages {
                    if let Some(rest) = without_end(words, end) {
                        add(rest, *pages, *side);
                    }
                }
                for name in &self.on_page {
                    if let Some((rest, page)) = words.rsplit_once(&format!(" {name} "))
                        && let Some(page) = number(page)
                    {
                        add(rest, Pages::From(page, page), *side);
                    }
                }
                if let Some((rest, pages)) = self.without_pages(words) {
                    add(rest, pages, *side);
                }
            }
        }
        all.sort_by_key(|reading| std::cmp::Reverse(reading.words.split(' ').count()));
        all
    }
}

impl Called {
    fn new(control: &Control, write: fn(&str) -> String) -> Self {
        let name = words(control.name).join(" ");
        let sides = SIDES.iter().filter(|(key, ..)| *key == control.key);
        let sides =
            sides.flat_map(|(_, side, names)| phrases(names).map(|n| (write(n), Some(*side))));
        let also = ALSO.iter().filter(|(key, _)| *key == control.key);
        let also = also.flat_map(|(_, names)| phrases(names).map(|n| (write(n), None)));
        let formats = FORMATS.iter().filter(|(key, _)| *key == control.key);
        let exports = formats.flat_map(|(_, names)| phrases(names)).flat_map(|n| {
            phrases(EXPORT).map(move |export| (write(&format!("{export} {n}")), None))
        });
        let mut called = Self {
            names: sides
                .chain(also)
                .chain(exports)
                .chain([(write(&name), None)])
                .collect(),
            lists: Vec::new(),
            options: Vec::new(),
            choices: Vec::new(),
        };
        if !control.options.is_empty() {
            let lists = LISTS.iter().filter(|(keys, _)| keys.contains(&control.key));
            called.lists = lists
                .flat_map(|(_, names)| phrases(names).map(write))
                .collect();
            if !name.is_empty() {
                called.lists.push(write(&name));
            }
            let options = control.options.iter().map(|option| words(option).join(" "));
            let options: Vec<String> = options.collect();
            for (key, names, said) in CHOICES {
                let named = |option: &String| phrases(names).any(|name| name == option);
                if *key == control.key
                    && let Some(option) = options.iter().position(named)
                {
                    called
                        .choices
                        .extend(phrases(said).map(|said| (write(said), option)));
                }
            }
            called.options = options
                .into_iter()
                .map(|option| {
                    let enough =
                        !name.is_empty() && format!(" {option} ").contains(&format!(" {name} "));
                    (write(&option), enough)
                })
                .collect();
        }
        called
    }
}

struct Screen<'a> {
    controls: &'a [Control<'a>],
    book: Book,
    /// Without tones, once that is needed.
    bare: OnceCell<Book>,
}

/// What a part of the request comes to.
#[derive(Clone)]
struct Part {
    acts: Vec<Act>,
    /// The pages of a part that works on pages.
    pages: Option<Pages>,
}

/// A control that is called what was said.
#[derive(Clone, Copy)]
struct Found {
    control: usize,
    option: Option<usize>,
    /// The side of a switch that is meant.
    side: Option<bool>,
    /// It is called that on the screen, too.
    exactly: bool,
}

/// What to do for `request`, in order, if all of it names controls, or nothing.
pub fn understand(request: &str, controls: &[Control]) -> Option<Vec<Act>> {
    if request.chars().count() > MAX_LETTERS {
        return None;
    }
    let screen = Screen {
        controls,
        book: Book::new(controls, str::to_string),
        bare: OnceCell::new(),
    };
    let parts = screen.parts(&sentence(request), None)?;
    // "Quét thoại rồi xóa chữ trang 2" is about page 2 all along, and "xóa chữ trang 2 rồi dàn
    // chữ" stays there. The first of them is for the model.
    let mut pages = parts.iter().filter_map(|part| part.pages);
    if pages.next() == Some(Pages::Any) && pages.any(|pages| pages != Pages::Any) {
        return None;
    }
    Some(parts.into_iter().flat_map(|part| part.acts).collect())
}

/// Takes `end` away from the end of `text`, if that leaves something.
fn without_end<'a>(text: &'a str, end: &str) -> Option<&'a str> {
    text.strip_suffix(end)?.strip_suffix(' ')
}

/// The number of the page that a button of the list opens.
fn page_of(key: &str) -> Option<usize> {
    key.strip_prefix("page:")?.parse().ok()
}

fn without_start<'a>(text: &'a str, start: &str) -> Option<&'a str> {
    text.strip_prefix(start)?.strip_prefix(' ')
}

impl Screen<'_> {
    /// Reads the whole as one part, or as several one after the other. `last` is the part before them.
    fn parts(&self, words: &[String], last: Option<&Part>) -> Option<Vec<Part>> {
        let between = |word: &String| phrases(BETWEEN).any(|w| w == word || bare(w) == *word);
        let start = words.iter().position(|word| !between(word))?;
        let end = words.iter().rposition(|word| !between(word))? + 1;
        let part = |words: &[String]| {
            let more = last.and_then(|last| self.more_pages(last, words));
            more.or_else(|| self.part(words, last.is_some()))
        };
        // "Trang sau" ends in a word that may also stand between two parts.
        if let Some(part) = part(&words[start..end]).or_else(|| part(&words[start..])) {
            return Some(vec![part]);
        }
        let words = &words[start..];
        (1..words.len())
            .filter(|&i| between(&words[i]))
            .find_map(|i| {
                let first = part(&words[..i])?;
                let rest = self.parts(&words[i..], Some(&first))?;
                Some([vec![first], rest].concat())
            })
    }

    /// "Dịch trang 2 và trang 3", "dịch trang 2, 3 và 5": the same work again. "Rồi mở trang 3" only
    /// opens that page.
    fn more_pages(&self, last: &Part, words: &[String]) -> Option<Part> {
        let Some(Pages::From(..)) = last.pages else {
            return None;
        };
        let words = words.join(" ");
        let page = number(&words).or_else(|| self.book.page_number(&words))?;
        let work = last.acts.last()?;
        Some(Part {
            acts: vec![self.page(page)?, *work],
            pages: last.pages,
        })
    }

    fn part(&self, words: &[String], later: bool) -> Option<Part> {
        let words: Vec<&str> = words
            .iter()
            .map(String::as_str)
            .filter(|word| *word != BREAK)
            .collect();
        let words = words.join(" ");
        let bare = || self.bare.get_or_init(|| Book::new(self.controls, bare));
        // "Google Dịch" is a name first, and only then Google and what it is to do.
        let by_translator = |book: &Book| {
            let readings = book.readings(&words);
            let mut parts = readings
                .iter()
                .filter_map(|reading| self.work_by_translator(book, reading, later));
            parts.next().map(Ok)
        };
        // Only when nothing is called exactly that, tones may be wrong.
        self.find(&self.book, &words, later)
            .or_else(|| self.find(bare(), &words, later))
            .or_else(|| by_translator(&self.book))
            .or_else(|| by_translator(bare()))
            .and_then(|found| found.ok())
    }

    /// The part in the first reading that is the name of anything; `Err` if it is that of several.
    /// What can be reached goes before the rest, whatever the reading.
    fn find(&self, book: &Book, words: &str, later: bool) -> Option<Result<Part, ()>> {
        let readings = book.readings(words);
        let named: Vec<_> = readings.iter().map(|r| self.named(book, r)).collect();
        let near = |found: &Found| self.controls[found.control].near;
        let reachable = readings.iter().zip(&named).find_map(|(reading, named)| {
            let found: Vec<_> = named.iter().copied().filter(near).collect();
            if !found.is_empty() {
                return Some(self.one(&found, reading.pages).ok_or(()));
            }
            let mine = named.is_empty();
            mine.then(|| self.work_in_language(book, reading, later).map(Ok))?
        });
        reachable.or_else(|| {
            readings.iter().zip(&named).find_map(|(reading, named)| {
                if named.is_empty() {
                    return None;
                }
                // It may come up by then, or it is the language of another translator. Studio says
                // that the one in use does not have that.
                let target = |found: &Found| self.controls[found.control].key == TARGET;
                let found = named.iter().copied();
                let found: Vec<_> = found.filter(|found| later || target(found)).collect();
                Some(self.one(&found, reading.pages).ok_or(()))
            })
        })
    }

    /// Every control that goes by the words of `reading`.
    fn named(&self, book: &Book, reading: &Reading) -> Vec<Found> {
        let said = &reading.words;
        let mut found = Vec::new();
        for (i, (control, called)) in self.controls.iter().zip(&book.called).enumerate() {
            // Only work is done on pages.
            if reading.pages != Pages::Any && !WORK.contains(&control.key) {
                continue;
            }
            let mut found_as = |control, option, side, exactly| {
                found.push(Found {
                    control,
                    option,
                    side,
                    exactly,
                })
            };
            if !control.options.is_empty() {
                if let Some(option) = book.option(i, said) {
                    found_as(i, Some(option), None, false);
                }
                continue;
            }
            let named = called.names.iter().find(|(name, _)| name == said);
            if named.is_none() && !self.is_page(book, control.key, said) {
                continue;
            }
            let side = named.and_then(|(_, side)| *side).or(reading.side);
            // The list of pages does what these buttons do, also while none of them can be reached.
            let step = match control.key {
                PAGE_NEXT => Some(Pages::Next),
                PAGE_PREVIOUS => Some(Pages::Previous),
                _ => None,
            };
            let page = step
                .filter(|_| self.near(control.key).is_none())
                .and_then(|step| self.near(&format!("page:{}", self.page_beside(step)?)));
            let exactly = called.names.last().is_some_and(|(name, _)| name == said);
            found_as(page.unwrap_or(i), None, side, exactly);
        }
        found
    }

    /// The number of the page after or before the open one, or of that one where the pages end.
    fn page_beside(&self, step: Pages) -> Option<usize> {
        let mut pages = self.controls.iter().filter(|c| c.on == Some(true));
        let open = pages.find_map(|c| page_of(c.key))?;
        let beside = match step {
            Pages::Next => open + 1,
            _ => open - 1,
        };
        let there = self.controls.iter().any(|c| page_of(c.key) == Some(beside));
        Some(if there { beside } else { open })
    }

    /// The page buttons are called "Trang 01" with more after it.
    fn is_page(&self, book: &Book, key: &str, said: &String) -> bool {
        let Some(page_here) = page_of(key) else {
            return false;
        };
        let last = || self.controls.iter().filter_map(|c| page_of(c.key)).max();
        if book.first.contains(said) {
            page_here == 1
        } else if book.last.contains(said) {
            Some(page_here) == last()
        } else {
            book.page_number(said) == Some(page_here)
        }
    }

    /// Opens a page for the work after it.
    fn page(&self, page: usize) -> Option<Act> {
        self.aside(&format!("page:{page}"))
    }

    fn aside(&self, key: &str) -> Option<Act> {
        let act = self.act(self.near(key)?, None, None)?;
        Some(Act { aside: true, ..act })
    }

    /// The one that is meant when several do the same, with the pages to do it on.
    fn one(&self, found: &[Found], pages: Pages) -> Option<Part> {
        let what = |found: &Found| (self.controls[found.control].key, found.option);
        let same = |found: &[Found]| found.iter().all(|other| what(other) == what(&found[0]));
        // Its name on the screen counts for more than what else people say for a control.
        let exactly: Vec<_> = found
            .iter()
            .copied()
            .filter(|found| found.exactly)
            .collect();
        let meant = if same(found) || exactly.is_empty() {
            found
        } else {
            &exactly
        };
        let first = meant.first()?;
        if !same(meant) {
            return None;
        }
        let act = self.act(first.control, first.option, first.side)?;
        if !WORK.contains(&self.controls[first.control].key) {
            return Some(Part {
                acts: vec![act],
                pages: None,
            });
        }
        let (from, to) = match pages {
            Pages::Any => (0, 0),
            Pages::This | Pages::All => {
                let scope = if pages == Pages::All { EVERY } else { ONE };
                let acts = vec![self.aside(scope)?, act];
                let pages = Some(pages);
                return Some(Part { acts, pages });
            }
            Pages::Next | Pages::Previous => {
                let page = self.page_beside(pages)?;
                (page, page)
            }
            Pages::From(first, last) => (first, last),
        };
        if from == 0 {
            let pages = Some(pages);
            return Some(Part {
                acts: vec![act],
                pages,
            });
        }
        if to - from >= MAX_PAGES {
            return None;
        }
        let mut acts = vec![self.page(from)?, self.aside(ONE)?, act];
        for page in from + 1..=to {
            acts.extend([self.page(page)?, act]);
        }
        Some(Part {
            acts,
            pages: Some(Pages::From(from, to)),
        })
    }

    fn near(&self, key: &str) -> Option<usize> {
        self.controls.iter().position(|c| c.near && c.key == key)
    }

    fn act(&self, i: usize, option: Option<usize>, side: Option<bool>) -> Option<Act> {
        // Another page can be opened, but none be turned off.
        if side == Some(false) && page_of(self.controls[i].key).is_some() {
            return None;
        }
        let on = match (option, self.controls[i].on, side) {
            (None, Some(_), side) => Some(side.unwrap_or(true)),
            // It can be pressed, but not turned off.
            (None, None, Some(false)) => return None,
            _ => None,
        };
        Some(Act {
            control: i,
            option,
            on,
            aside: false,
        })
    }

    /// "Dịch trang này bằng ChatGPT" and "Dùng ChatGPT dịch trang này": first the translator.
    fn work_by_translator(&self, book: &Book, reading: &Reading, later: bool) -> Option<Part> {
        let words = &reading.words;
        let translators = self.controls.iter().zip(&book.called).enumerate();
        let named = translators.filter(|(_, (control, _))| control.key.starts_with(TRANSLATOR));
        let work = named.flat_map(|(i, (_, called))| {
            called.names.iter().filter_map(move |(name, _)| {
                let after = book.by.iter().find_map(|by| {
                    let rest = without_end(words, name)?;
                    without_end(rest, by)
                });
                let work = after.or_else(|| {
                    let rest = without_start(words, name)?;
                    let mut does = book.does.iter();
                    Some(
                        does.find_map(|word| without_start(rest, word))
                            .unwrap_or(rest),
                    )
                })?;
                Some((i, work))
            })
        });
        let mut found: Option<(usize, Part)> = None;
        for (i, work) in work {
            // The pages may have been said after the translator.
            let pages = match reading.pages {
                Pages::Any => String::new(),
                Pages::This => " trang này".to_string(),
                Pages::All => " tất cả trang".to_string(),
                Pages::Next => " trang sau".to_string(),
                Pages::Previous => " trang trước".to_string(),
                Pages::From(first, last) if first == last => format!(" trang {first}"),
                Pages::From(first, last) => format!(" từ trang {first} đến trang {last}"),
            };
            let work = format!("{work}{pages}");
            let work: Vec<String> = work.split(' ').map(str::to_string).collect();
            let Some(part) = self.part(&work, later) else {
                continue;
            };
            if self.controls[part.acts.last()?.control].key != TRANSLATE {
                continue;
            }
            match &found {
                None => found = Some((i, part)),
                Some((other, _)) if self.controls[*other].key == self.controls[i].key => {}
                Some(_) => return None,
            }
        }
        let (translator, mut part) = found?;
        let choose = self.act(translator, None, None)?;
        part.acts.insert(
            0,
            Act {
                aside: true,
                ..choose
            },
        );
        Some(part)
    }

    /// "Dịch trang này sang tiếng Anh": first the language, then the pages.
    fn work_in_language(&self, book: &Book, reading: &Reading, later: bool) -> Option<Part> {
        let mut words = book.in_language.iter();
        let (rest, language) = words.find_map(|w| reading.words.split_once(&format!(" {w} ")))?;
        let targets = |near| {
            let all = self.controls.iter().enumerate();
            all.filter(move |(_, c)| c.near == near && c.key == TARGET)
        };
        let (i, option) = targets(true).chain(targets(false)).find_map(|(i, _)| {
            let mut options = book.called[i].options.iter();
            Some((i, options.position(|(o, _)| book.same_option(o, language))?))
        })?;
        let words: Vec<String> = rest.split(' ').map(str::to_string).collect();
        let mut part = self.part(&words, later)?;
        let choose = self.act(i, Some(option), None)?;
        let last = self.controls[part.acts.last()?.control].key;
        // "Dịch từ tiếng Hàn sang tiếng Việt" chooses both languages, as each of them alone does.
        if last == SOURCE && part.acts.len() == 1 {
            part.acts.push(choose);
            return Some(part);
        }
        if last != TRANSLATE {
            return None;
        }
        // Every translator has a list of its own.
        let translator = |act: &Act| self.controls[act.control].key.starts_with(TRANSLATOR);
        let at = part.acts.iter().take_while(|act| translator(act)).count();
        part.acts.insert(
            at,
            Act {
                aside: true,
                ..choose
            },
        );
        Some(part)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn button<'a>(key: &'a str, name: &'a str) -> Control<'a> {
        Control {
            key,
            name,
            near: true,
            ..Control::default()
        }
    }

    fn toggle<'a>(key: &'a str, name: &'a str, on: bool) -> Control<'a> {
        Control {
            on: Some(on),
            ..button(key, name)
        }
    }

    fn list<'a>(key: &'a str, name: &'a str, options: &[&'a str]) -> Control<'a> {
        Control {
            options: options.to_vec(),
            chosen: Some(0),
            ..button(key, name)
        }
    }

    fn studio() -> Vec<Control<'static>> {
        vec![
            button("translate-submit-btn", "Dịch trang 01"),
            button("detect-submit-btn", "Quét thoại"),
            button("clean-submit-btn", "Xóa chữ"),
            button("submit-btn", "Dàn chữ"),
            toggle(ONE, "Trang này", true),
            toggle(EVERY, "Tất cả trang", false),
            toggle("page:1", "Trang 01 1411 × 2000", true),
            toggle("page:2", "Trang 02 1411 × 2000", false),
            toggle("page:12", "Trang 12 1411 × 2000", false),
            Control {
                near: false,
                ..button("page:next", "Trang sau")
            },
            Control {
                near: false,
                ..button("page:previous", "Trang trước")
            },
            toggle("dock-settings", "Cấu hình", true),
            toggle("dock-layers", "Lớp", false),
            toggle("view:split", "So sánh", false),
            toggle("view:split", "So sánh", false),
            toggle("canvas-toggle-boxes", "Khung thoại", true),
            toggle("theme-toggle", "Đổi nền sáng / tối", false),
            button("studio-find-open", "Tìm và thay"),
            toggle("translator:free", "Google Dịch", false),
            toggle("translator:jvr-9-quality", "JVR 9 Quality", true),
            toggle("translator:chatgpt", "GPT Listed", false),
            button("export:pdf", "Xuất PDF"),
            Control {
                near: false,
                ..button("export:psd", "Xuất PSD")
            },
            button("", "+ Thêm ảnh"),
            button("", "×"),
            toggle("tool:erase", "Tẩy nét vẽ", false),
            button("model-picker-toggle", "Đổi model dịch"),
            button("add-pages", "Thêm trang"),
            toggle("mode-edit-tab", "Chỉnh sửa", true),
            // As in the header of the app, where the list of the menu comes first.
            Control {
                near: false,
                ..button("view:original", "Xem ảnh gốc")
            },
            toggle("view:original", "Bản gốc", false),
            list("sfx-mode", "SFX", &["Giữ SFX", "Xóa SFX"]),
            list(
                "reading-order",
                "Hướng đọc",
                &["Phải → Trái", "Trái → Phải"],
            ),
            list("source-lang", "Từ", &["Tiếng Nhật", "Tiếng Hàn", "Tự động"]),
            list(TARGET, "Dịch sang", &["Tiếng Việt", "Tiếng Anh"]),
            Control {
                near: false,
                ..list(TARGET, "Dịch sang", &["Tiếng Việt", "Tiếng Anh"])
            },
            list(
                "ui-language",
                "Ngôn ngữ giao diện",
                &["Tiếng Việt", "English"],
            ),
        ]
    }

    /// The acts as text: the key of what is pressed or `key=option`, in brackets if it is already so,
    /// and left out if the user has not named it either.
    fn read(request: &str) -> Option<String> {
        let controls = studio();
        let acts = understand(request, &controls)?;
        let text = |act: &Act| {
            let control = &controls[act.control];
            let key = if control.key.is_empty() {
                control.name
            } else {
                control.key
            };
            let text = match act.option {
                Some(option) => format!("{key}={}", control.options[option]),
                None => key.to_string(),
            };
            let already = match act.option {
                Some(option) => control.chosen == Some(option),
                None => act.on.is_some() && act.on == control.on,
            };
            match already {
                true if act.aside => None,
                true => Some(format!("({text})")),
                false => Some(text),
            }
        };
        Some(acts.iter().filter_map(text).collect::<Vec<_>>().join(", "))
    }

    #[track_caller]
    fn all(cases: &[(&str, &str)]) {
        for (request, acts) in cases {
            assert_eq!(read(request).as_deref(), Some(*acts), "{request}");
        }
    }

    #[test]
    fn the_name_of_a_control_is_enough() {
        all(&[
            ("Quét thoại", "detect-submit-btn"),
            ("xoá chữ nhé", "clean-submit-btn"),
            ("Mở tab lớp", "dock-layers"),
            ("Giúp tôi bấm nút xóa chữ", "clean-submit-btn"),
            ("Lily ơi, mở tìm và thay giúp mình với", "studio-find-open"),
            ("Please open the layers tab.", "dock-layers"),
            ("Thêm ảnh", "+ Thêm ảnh"),
            ("Export a PDF", "export:pdf"),
            ("Dịch", "translate-submit-btn"),
        ]);
        // Decomposed, as some input methods write it.
        let nfd = DecomposingNormalizerBorrowed::new_nfd();
        assert_eq!(
            read(&nfd.normalize("MỞ LỚP")).as_deref(),
            Some("dock-layers")
        );
    }

    #[test]
    fn people_say_it_in_many_ways() {
        all(&[
            ("Dịch hết đi", "scope:all, translate-submit-btn"),
            ("Bạn dịch trang này được không?", "translate-submit-btn"),
            ("Dịch lại trang này", "translate-submit-btn"),
            ("Translate it", "translate-submit-btn"),
            ("Clean this page", "clean-submit-btn"),
            ("Xem ảnh gốc", "view:original"),
            ("Tắt khung thoại hộ mình", "canvas-toggle-boxes"),
            ("Dùng tẩy", "tool:erase"),
            ("Đổi bộ dịch", "model-picker-toggle"),
            ("Dùng JVR 9", "(translator:jvr-9-quality)"),
            ("Mở file", "add-pages"),
            ("Chuyển sang chỉnh sửa", "(mode-edit-tab)"),
            ("Xuất ra file PDF", "export:pdf"),
            ("Export it as PDF", "export:pdf"),
            ("Giữ hiệu ứng âm thanh", "(sfx-mode=Giữ SFX)"),
            ("Remove the sound effects", "sfx-mode=Xóa SFX"),
            ("Đọc từ trái sang phải", "reading-order=Trái → Phải"),
            ("Read right to left", "(reading-order=Phải → Trái)"),
            ("Truyện tiếng Hàn", "source-lang=Tiếng Hàn"),
            (
                "Dịch từ tiếng Hàn sang tiếng Anh",
                "source-lang=Tiếng Hàn, target=Tiếng Anh",
            ),
        ]);
    }

    #[test]
    fn the_page_beside_is_found_in_the_list() {
        all(&[
            ("Trang sau", "page:2"),
            ("Next page", "page:2"),
            ("Dịch trang sau", "page:2, translate-submit-btn"),
            ("Translate the next page", "page:2, translate-submit-btn"),
            // Where the pages end, the open one stays.
            ("Trang trước", "(page:1)"),
            ("Dịch trang trước", "translate-submit-btn"),
        ]);
    }

    #[test]
    fn work_is_repeated_on_each_page_named() {
        let twice = "translate-submit-btn, page:2, translate-submit-btn";
        all(&[
            ("Dịch trang 1 và trang 2", twice),
            ("Dịch trang 1, 2", twice),
            ("Dịch từ trang 1 đến trang 2", twice),
            ("Translate pages 1 to 2", twice),
            (
                "Dịch trang 1 rồi mở trang 2",
                "translate-submit-btn, page:2",
            ),
            (
                "Dịch trang 1 và trang 2 rồi xuất PDF",
                "translate-submit-btn, page:2, translate-submit-btn, export:pdf",
            ),
        ]);
        // Page 3 is not there, and that many pages are for the model.
        assert_eq!(read("Dịch từ trang 1 đến trang 3"), None);
        assert_eq!(read("Dịch từ trang 1 đến trang 12"), None);
        assert_eq!(read("Dịch từ trang 2 đến trang 1"), None);
    }

    #[test]
    fn tones_may_be_wrong() {
        all(&[
            ("Quét thoải", "detect-submit-btn"),
            ("xoa chu nhé", "clean-submit-btn"),
            ("Dich trang 2", "page:2, translate-submit-btn"),
            ("Dich sang tieng Anh", "target=Tiếng Anh"),
            ("doi giao dien thanh English", "ui-language=English"),
            (
                "mo lop roi chuyen sang giao dien toi",
                "dock-layers, theme-toggle",
            ),
            (
                "dich trang muoi hai sang tieng anh",
                "target=Tiếng Anh, page:12, translate-submit-btn",
            ),
            ("tat khung thoai", "canvas-toggle-boxes"),
            ("trang cuoi", "page:12"),
        ]);
        assert_eq!(read("Quất thoại đó"), None);
        // Hide or press?
        assert_eq!(
            read("Ẩn khung thoại").as_deref(),
            Some("canvas-toggle-boxes")
        );
        assert_eq!(read("an khung thoai"), None);
    }

    #[test]
    fn whatever_else_is_said_is_for_the_model() {
        for request in [
            "",
            "Mở",
            "Đi",
            "×",
            "Không xóa chữ",
            "Đừng quét thoại",
            "Đừng Google Dịch",
            "dung google dich",
            "Quét thoại không",
            "Quét thoại trừ trang bìa",
            "Nếu xong thì quét thoại",
            "Quét thoại là gì",
            "Xóa chữ trang 9",
            "Mở trang 0",
            "Lớp trang này",
            "Tiếng Anh",
            "Tự động",
            "SFX",
            "Tắt trang sau",
            "Xuất PSD",
            "Quét thoại rồi làm cho đẹp",
            "Quét thoại rồi xóa chữ trang 2",
            "Làm cho đẹp rồi quét thoại",
        ] {
            assert_eq!(read(request), None, "{request}");
        }
        assert_eq!(read(&format!("{}lớp", "mở ".repeat(100))), None);
    }

    #[test]
    fn two_controls_of_one_name_are_told_apart_or_left_for_the_model() {
        // The button in the toolbar and the view do the same, so they have one key.
        all(&[
            ("So sánh", "view:split"),
            ("So sánh với bản gốc", "view:split"),
            ("Tắt so sánh", "(view:split)"),
            (
                "Dịch trang 2 rồi so sánh",
                "page:2, translate-submit-btn, view:split",
            ),
        ]);
        let twice = [button("a", "Đóng"), button("b", "Đóng")];
        assert_eq!(understand("Đóng", &twice), None);
        // The same button on screen and in a menu, or one of them out of reach.
        let same = [button("a", "Đóng"), button("a", "Đóng")];
        assert_eq!(understand("Đóng", &same).unwrap()[0].control, 0);
        let far = [
            Control {
                near: false,
                ..button("a", "Đóng")
            },
            button("b", "Đóng"),
        ];
        assert_eq!(understand("Đóng", &far).unwrap()[0].control, 1);
        assert_eq!(understand("Đóng", &far[..1]), None);
    }

    #[test]
    fn work_on_pages_goes_to_the_pages_named() {
        all(&[
            ("Quét thoại trang này đi", "detect-submit-btn"),
            ("Dịch tất cả các trang", "scope:all, translate-submit-btn"),
            ("Translate all pages", "scope:all, translate-submit-btn"),
            ("Dịch trang 2", "page:2, translate-submit-btn"),
            ("Dịch trang 1", "translate-submit-btn"),
            ("Xóa chữ ở trang mười hai", "page:12, clean-submit-btn"),
            ("Clean page two", "page:2, clean-submit-btn"),
            ("Trang 2", "page:2"),
            ("Mở trang số 12", "page:12"),
            ("Trang cuối", "page:12"),
            ("Trang đầu tiên", "(page:1)"),
            ("Sang trang sau", "page:2"),
            ("Trang này", "(scope:page)"),
        ]);
    }

    #[test]
    fn what_is_on_or_chosen_already_stays() {
        all(&[
            ("Mở cấu hình", "(dock-settings)"),
            ("Hiện khung thoại", "(canvas-toggle-boxes)"),
            ("Ẩn khung thoại", "canvas-toggle-boxes"),
            ("Chuyển sang giao diện tối", "theme-toggle"),
            ("Turn on dark mode", "theme-toggle"),
            ("Giao diện sáng", "(theme-toggle)"),
            ("Giữ SFX", "(sfx-mode=Giữ SFX)"),
        ]);
    }

    #[test]
    fn options_are_chosen_with_the_name_of_their_list() {
        all(&[
            ("Xóa SFX", "sfx-mode=Xóa SFX"),
            ("Dịch sang tiếng Anh", "target=Tiếng Anh"),
            ("Translate to English", "target=Tiếng Anh"),
            ("Dịch từ tiếng Hàn", "source-lang=Tiếng Hàn"),
            ("Đổi giao diện sang tiếng Anh", "ui-language=English"),
            ("Change the interface to English", "ui-language=English"),
            (
                "Dịch trang này sang tiếng Anh",
                "target=Tiếng Anh, translate-submit-btn",
            ),
            (
                "Dịch trang 2 sang tiếng Việt",
                "page:2, translate-submit-btn",
            ),
        ]);
    }

    #[test]
    fn a_language_the_translator_does_not_have_is_still_understood() {
        let mut controls = studio();
        for control in &mut controls {
            control.near &= control.key != TARGET;
        }
        let keys = |request| {
            let acts = understand(request, &controls)?;
            let text = |act: &Act| match act.option {
                Some(option) => controls[act.control].options[option],
                None => controls[act.control].key,
            };
            Some(acts.iter().map(text).collect::<Vec<_>>().join(", "))
        };
        for (request, wanted) in [
            ("Dịch sang tiếng Anh", "Tiếng Anh"),
            (
                "Dịch trang 2 sang tiếng Anh rồi xuất PDF",
                "Tiếng Anh, page:2, scope:page, translate-submit-btn, export:pdf",
            ),
            (
                "Dùng Google Dịch rồi dịch sang tiếng Anh",
                "translator:free, Tiếng Anh",
            ),
        ] {
            assert_eq!(keys(request).as_deref(), Some(wanted), "{request}");
        }
        assert_eq!(keys("Dịch sang tiếng Lào"), None);
    }

    #[test]
    fn a_translator_goes_by_its_name() {
        all(&[
            ("Dùng Google Dịch", "translator:free"),
            ("doi sang google dich", "translator:free"),
            ("Use Google Translate", "translator:free"),
            ("Đổi sang Google Dịch đi", "translator:free"),
            ("Chọn JVR 9 Quality", "(translator:jvr-9-quality)"),
            ("Dùng ChatGPT đi", "translator:chatgpt"),
            ("Switch to GPT Listed", "translator:chatgpt"),
        ]);
    }

    #[test]
    fn the_translator_can_be_said_with_the_work() {
        let this = "translator:chatgpt, translate-submit-btn";
        all(&[
            ("Dịch trang này bằng ChatGPT", this),
            ("Dịch bằng ChatGPT trang này đi", this),
            ("Bảo ChatGPT dịch đi", this),
            ("bao chat gpt dich trang nay", this),
            ("Dùng ChatGPT để dịch trang này", this),
            ("Ask ChatGPT to translate this page", this),
            ("Translate this page with ChatGPT", this),
            (
                "Dịch trang 2 với Google Dịch rồi xuất PDF",
                "translator:free, page:2, translate-submit-btn, export:pdf",
            ),
            (
                "Dùng Google Dịch dịch tất cả các trang",
                "translator:free, scope:all, translate-submit-btn",
            ),
            ("Dịch trang này bằng JVR 9 Quality", "translate-submit-btn"),
            (
                "Dịch trang này sang tiếng Anh bằng ChatGPT",
                "translator:chatgpt, target=Tiếng Anh, translate-submit-btn",
            ),
            (
                "Dịch trang này bằng ChatGPT sang tiếng Anh",
                "translator:chatgpt, target=Tiếng Anh, translate-submit-btn",
            ),
        ]);
        for request in [
            "Dịch trang này bằng JVR",
            "Đừng dùng ChatGPT dịch",
            "Xóa chữ bằng ChatGPT",
            "Dịch bằng tay",
        ] {
            assert_eq!(read(request), None, "{request}");
        }
    }

    #[test]
    fn several_requests_in_one_are_done_in_order() {
        all(&[
            ("Mở trang 2 rồi quét thoại", "page:2, detect-submit-btn"),
            (
                "Quét thoại, xóa chữ và dàn chữ",
                "detect-submit-btn, clean-submit-btn, submit-btn",
            ),
            (
                "Dịch trang 2, sau đó xuất PDF.",
                "page:2, translate-submit-btn, export:pdf",
            ),
            (
                "Open the layers tab and switch to the dark theme",
                "dock-layers, theme-toggle",
            ),
            (
                "Dịch trang này rồi xuất PSD",
                "translate-submit-btn, export:psd",
            ),
            // The name of a button has "và" in it, and what follows may begin with it.
            ("Tìm và thay rồi mở lớp", "studio-find-open, dock-layers"),
            ("Rồi xóa chữ", "clean-submit-btn"),
        ]);
        // The second needs this page again, although it is the one chosen now.
        let acts = understand("Dịch tất cả trang rồi xóa chữ trang này", &studio()).unwrap();
        let steps: Vec<_> = acts
            .iter()
            .map(|act| (studio()[act.control].key, act.aside))
            .collect();
        assert_eq!(
            steps,
            [
                (EVERY, true),
                (TRANSLATE, false),
                (ONE, true),
                ("clean-submit-btn", false)
            ]
        );
    }

    #[test]
    fn only_a_command_said_on_its_own_acts_at_once() {
        for (text, wanted) in [
            ("Dừng lại.", Some(Command::Stop)),
            ("STOP!", Some(Command::Stop)),
            ("Ta\u{323}m du\u{31b}\u{300}ng", Some(Command::Pause)),
            ("Làm tiếp đi.", Some(Command::Resume)),
            ("Không.", Some(Command::Refuse)),
            ("Don’t.", Some(Command::Refuse)),
            ("Cho phép.", Some(Command::Allow)),
            ("Tắt micro đi", Some(Command::Mute)),
            ("Turn off the microphone.", Some(Command::Mute)),
            ("Tắt LilyDive", Some(Command::Close)),
            ("Đóng Lily Dive.", Some(Command::Close)),
            ("Mở Đồng hành", Some(Command::Companion)),
            ("Open the Agent tab", Some(Command::Agent)),
            ("Tắt micro rồi dịch", None),
            ("Dừng ở trang 3", None),
            ("Không xóa trang 2", None),
            ("", None),
        ] {
            assert_eq!(command(text), wanted, "{text}");
        }
    }

    #[test]
    fn page_numbers_are_read_in_digits_and_words() {
        for (text, wanted) in [
            ("7", Some(7)),
            ("07", Some(7)),
            ("năm", Some(5)),
            ("mười", Some(10)),
            ("mười lăm", Some(15)),
            ("hai mươi", Some(20)),
            ("ba mươi mốt", Some(31)),
            ("twelve", Some(12)),
            ("bìa", None),
            ("", None),
        ] {
            assert_eq!(number(text), wanted, "{text}");
        }
    }
}
