//! The local pages the host draws itself: the start-up splash, the update
//! notice and the companion. All are static HTML with a strict CSP, no remote
//! content and no links. The first two can only send a fixed word through
//! `window.ipc`; the companion also asks the app about windows (follow.rs).

use crate::update::{Release, Version};

const ICON: &[u8] = include_bytes!("../assets/icon-128.png");

const STYLE: &str = r#"
:root{color-scheme:dark;--bg:#141720;--card:#1b1f2b;--line:#2a3042;--text:#e7eaf3;--muted:#9aa3b8;
--a1:#8b7cf6;--a2:#60a5fa;font:14px/1.45 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif}
@media (prefers-color-scheme:light){:root{color-scheme:light;--bg:#f7f8fc;--card:#fff;--line:#e3e6ef;
--text:#151826;--muted:#5d6579}}
*{box-sizing:border-box;margin:0}html,body{height:100%;overflow:hidden;user-select:none}
body{background:var(--bg);color:var(--text);border:1px solid var(--line)}
button{font:inherit;cursor:pointer;border-radius:8px;border:1px solid var(--line);
background:transparent;color:var(--text);padding:7px 14px}
button:hover{background:color-mix(in srgb,var(--line) 60%,transparent)}
button:focus-visible{outline:2px solid var(--a2);outline-offset:2px}
button.primary{border:0;color:#fff;background:linear-gradient(135deg,var(--a1),var(--a2))}
button.primary:hover{filter:brightness(1.08)}
.close{position:absolute;top:8px;right:8px;border:0;padding:2px 9px;color:var(--muted);font-size:16px}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}
"#;

// The pages' scripts: desktop/pages/*.ts, with the types removed by build.rs.
const PAGE_SCRIPT: &str = include_str!(concat!(env!("OUT_DIR"), "/page.js"));
const SPLASH_SCRIPT: &str = include_str!(concat!(env!("OUT_DIR"), "/splash.js"));
const UPDATE_SCRIPT: &str = include_str!(concat!(env!("OUT_DIR"), "/update.js"));
const COMPANION_SCRIPT: &str = include_str!(concat!(env!("OUT_DIR"), "/companion.js"));

const CSP: &str =
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'";
const COMPANION_CSP: &str = "default-src 'none'; img-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'";

fn page(csp: &str, style: &str, body: &str, script: &str) -> String {
    format!(
        r#"<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="{csp}"><style>{STYLE}{style}</style></head>
<body>{body}<script>
{PAGE_SCRIPT}{script}</script></body></html>"#
    )
}

/// Shown while WebView2 starts and Studio loads, so the person
/// never sees an empty white window.
pub fn splash_html() -> String {
    let version = env!("CARGO_PKG_VERSION");
    let icon = data_url("image/png", ICON);
    let style = r#"
body{display:grid;place-items:center;border-radius:0;
background:radial-gradient(120% 90% at 50% 0%,color-mix(in srgb,var(--a1) 22%,var(--bg)),var(--bg) 70%)}
main{display:grid;justify-items:center;gap:10px;text-align:center;padding:24px}
img{width:72px;height:72px;animation:breathe 2.4s ease-in-out infinite}
h1{font-size:19px;font-weight:600;letter-spacing:.2px}
.v{color:var(--muted);font-size:12px}
.bar{width:210px;height:4px;border-radius:4px;background:var(--line);overflow:hidden;margin-top:6px}
.bar i{display:block;width:40%;height:100%;border-radius:4px;
background:linear-gradient(90deg,var(--a1),var(--a2));animation:slide 1.3s ease-in-out infinite}
#status{color:var(--muted);font-size:12.5px;min-height:1.4em}
@keyframes slide{0%{transform:translateX(-110%)}100%{transform:translateX(260%)}}
@keyframes breathe{50%{transform:scale(1.05)}}"#;
    let body = format!(
        r#"<button class="close" title="Close" data-send="quit">✕</button>
<main><img alt="" src="{icon}"><h1>Lilyzono Studio</h1><span class="v">v{version}</span>
<div class="bar"><i></i></div><p id="status" role="status" aria-live="polite"></p></main>"#
    );
    page(CSP, style, &body, SPLASH_SCRIPT)
}

/// The update notice. With `auto`, Update downloads and installs the new
/// version in place and the host drives the page through `setState`;
/// otherwise the host opens the release page.
pub fn update_html(release: &Release, current: Version, auto: bool) -> String {
    let latest = release.version;
    let notes: String = release
        .notes
        .iter()
        .map(|note| format!("<li>{}</li>", escape(note)))
        .collect();
    let notes = if notes.is_empty() {
        String::new()
    } else {
        format!(r#"<p class="k" data-vi="Có gì mới" data-en="What's new"></p><ul>{notes}</ul>"#)
    };
    let style = r#"
body{padding:16px 18px 14px;border-radius:0;display:flex;flex-direction:column;gap:8px}
header{display:flex;gap:10px;align-items:center;padding-right:24px}
.dot{width:10px;height:10px;border-radius:50%;flex:none;background:linear-gradient(135deg,var(--a1),var(--a2));
box-shadow:0 0 0 4px color-mix(in srgb,var(--a1) 25%,transparent)}
h1{font-size:15px;font-weight:600}.sub,.k{color:var(--muted);font-size:12.5px}
ul{padding-left:18px;font-size:13px;display:grid;gap:2px;overflow:hidden}
li{overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
footer{margin-top:auto;display:flex;gap:8px;align-items:center}
footer[hidden],[hidden]{display:none!important}
.skip{border:0;padding:6px 4px;color:var(--muted);font-size:12.5px;margin-right:auto}
.skip:hover{background:none;text-decoration:underline}
.spacer{margin-right:auto}
.bar{height:6px;border-radius:6px;background:var(--line);overflow:hidden}
.bar i{display:block;height:100%;width:0;border-radius:6px;background:linear-gradient(90deg,var(--a1),var(--a2));transition:width .2s}
#status{font-size:13px}#error{color:var(--muted);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
body{animation:rise .22s ease-out}@keyframes rise{from{opacity:0;transform:translateY(8px)}}"#;
    let (sub_vi, sub_en, get_vi, get_en) = if auto {
        (
            "Bạn đang dùng v{current}. Bấm Cập nhật, app sẽ tự tải và cài bản mới; dự án và model đã tải vẫn được giữ.",
            "You have v{current}. Update downloads and installs it for you; your projects and downloaded models are kept.",
            "Cập nhật",
            "Update",
        )
    } else {
        (
            "Bạn đang dùng v{current}. Tải bản mới từ GitHub rồi giải nén đè lên thư mục cũ; dự án và model đã tải vẫn được giữ.",
            "You have v{current}. Download it from GitHub and extract it over the old folder; your projects and downloaded models are kept.",
            "Tải bản mới",
            "Download",
        )
    };
    let sub_vi = sub_vi.replace("{current}", &current.to_string());
    let sub_en = sub_en.replace("{current}", &current.to_string());
    let body = format!(
        r#"<button class="close" id="close" title="Later" data-send="later">✕</button>
<header><span class="dot"></span><h1 data-vi="Có bản Lilyzono mới: v{latest}" data-en="Lilyzono v{latest} is available"></h1></header>
<div id="offer-text"><p class="sub" data-vi="{sub_vi}" data-en="{sub_en}"></p>
{notes}</div>
<div id="work" data-latest="v{latest}" hidden><p id="status" role="status" aria-live="polite"></p><div class="bar" id="bar"><i id="fill"></i></div><p id="error"></p></div>
<footer id="offer"><button class="skip" data-send="skip" data-vi="Bỏ qua bản này" data-en="Skip this version"></button>
<button data-send="later" data-vi="Để sau" data-en="Later"></button>
<button class="primary" id="get" data-send="download" data-vi="{get_vi}" data-en="{get_en}"></button></footer>
<footer id="ready" hidden><span class="spacer"></span><button data-send="later" data-vi="Để sau" data-en="Later"></button>
<button class="primary" id="restart" data-send="restart" data-vi="Khởi động lại" data-en="Restart now"></button></footer>
<footer id="failed" hidden><span class="spacer"></span><button data-send="page" data-vi="Mở trang tải" data-en="Open download page"></button>
<button class="primary" id="retry" data-send="retry" data-vi="Thử lại" data-en="Try again"></button></footer>"#
    );
    page(CSP, style, &body, UPDATE_SCRIPT)
}

/// The companion and its panel, in the bottom right corner of a window that
/// is as large as they are. Its colours do not follow the system: what is
/// behind it can be anything.
pub fn companion_html() -> String {
    let style = r#"
:root{color-scheme:dark;--bg:#162033;--card:#1d2a42;--line:#2d3d5c;--text:#eaf0fb;--muted:#a4b3cd;--a:#7cdcff}
html,body{background:transparent}body{border:0}
#companion{position:absolute;right:0;bottom:0;padding:10px;display:flex;flex-direction:column;align-items:flex-end;gap:8px}
[hidden]{display:none!important}
.stand{display:grid;justify-items:center;gap:2px;width:150px}
#pet{border:0;padding:0;background:none;border-radius:40px;cursor:grab;touch-action:none;line-height:0}
#pet:hover{background:none}#pet img,#pet canvas{width:136px;height:136px;pointer-events:none}
button:focus-visible{outline-color:var(--a)}
#pill{display:flex;align-items:center;gap:8px;max-width:150px;padding:5px 12px;border-radius:99px;background:var(--bg);font-size:12.5px}
#pill:hover{background:var(--card)}
#status{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--muted)}
[data-tone=busy] .dot{background:var(--a)}[data-tone=good] .dot{background:#6ee7b7}[data-tone=bad] .dot{background:#fda4af}
#note{max-width:260px;padding:9px 12px;border-radius:12px;background:var(--bg);border:1px solid var(--line);font-size:12.5px;overflow-wrap:anywhere}
.panel{border-radius:14px;background:var(--bg);border:1px solid var(--line)}
#menu{width:236px;padding:8px;display:grid}
#menu h1{padding:6px 10px 10px;margin-bottom:6px;border-bottom:1px solid var(--line);font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#menu button{border:0;text-align:start;padding:8px 10px}#menu button:hover{background:var(--card)}
#menu hr{border:0;border-top:1px solid var(--line);margin:6px 0}#menu .end{color:#fda4af}
#choose,#region{width:460px;padding:16px;display:grid;gap:12px}
header{display:flex;align-items:start;justify-content:space-between;gap:12px}
h1{font-size:15px;font-weight:600}.sub{color:var(--muted);font-size:12.5px}
header button{border:0;padding:2px 9px;color:var(--muted);font-size:15px}
#windows{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;max-height:352px;overflow:auto;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
#windows button{display:grid;gap:6px;padding:8px;text-align:start;font-size:12.5px;background:var(--card)}
#windows button:is(:hover,:focus-visible){border-color:var(--a)}
#windows canvas{width:100%;height:104px;object-fit:contain;background:#0d1422;border-radius:6px}
#windows span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#modes{display:flex;gap:4px;background:#10192a;padding:4px;border-radius:10px}
#modes button{flex:1;border:0;font-weight:600;font-size:13px}
#modes [aria-pressed=true]{color:var(--a);background:#263d58}
#settings,#scan-settings,#scan-controls{display:grid;gap:8px}
#settings label,#scan-controls footer{display:flex;align-items:center;justify-content:space-between;gap:8px}
#settings label,#scan-controls button{font-size:13px}
#settings select,#settings input{font:inherit;color:var(--text);background:var(--card);border:1px solid var(--line);border-radius:6px;padding:4px 8px}
#settings input{width:82px}#stats{padding:6px 10px;white-space:pre-line}
#scan-controls{width:300px;padding:12px}#scan-controls button{padding:6px 10px}#scan-cancel{color:#fda4af}
#scan-progress{font-weight:600}#region{max-height:500px;overflow:auto;scrollbar-width:thin}
#preview{display:block;justify-self:center;max-width:100%;max-height:248px;border-radius:6px;cursor:crosshair;touch-action:none}
footer{display:flex;justify-content:flex-end;gap:8px}
button.primary{color:#0b1830;font-weight:600;background:var(--a)}"#;
    let body = r#"<main id="companion">
<section class="panel" id="menu" hidden><h1 id="title"></h1>
<p class="sub" id="stats" hidden></p>
<button id="pause"></button><button id="original"></button>
<button id="again" data-vi="Chọn lại vùng" data-en="Change the area"></button>
<button id="other" data-vi="Đổi cửa sổ" data-en="Choose another window"></button><hr>
<button class="end" data-send="studio" data-vi="Dừng và mở Studio" data-en="Stop and open Studio"></button></section>
<section class="panel" id="choose" hidden><header><div><h1 data-vi="Chọn cửa sổ đang mở truyện" data-en="Choose the window showing the comic"></h1>
<p class="sub" id="mode-help"></p></div>
<button class="shut" data-vi="✕" data-en="✕" aria-label="✕"></button></header>
<div id="modes"><button id="live" data-vi="Dịch trực tiếp" data-en="Live translation"></button>
<button id="scan" data-vi="Quét chương" data-en="Scan chapter"></button></div>
<div id="windows"></div><p class="sub" id="none" role="status" hidden></p></section>
<section class="panel" id="region" hidden><header><div><h1 id="area-title"></h1>
<p class="sub" data-vi="Kéo chuột trên ảnh để ôm sát trang truyện, hoặc để nguyên cả cửa sổ." data-en="Drag over the picture to mark the comic page, or keep the whole window."></p></div>
<button class="shut" data-vi="✕" data-en="✕" aria-label="✕"></button></header><canvas id="preview"></canvas>
<div id="settings">
<label id="live-settings"><span data-vi="Hiển thị" data-en="Preview"></span><select id="quality"><option value="fast" data-vi="Nhanh · phủ màu nền" data-en="Fast · flat fill"></option><option value="quality" data-vi="Chất lượng · phục hồi nền" data-en="Quality · restore background"></option></select></label>
<div id="scan-settings" hidden>
<label><span data-vi="Cách quét" data-en="Capture"></span><select id="capture-mode"><option value="auto" data-vi="Tự cuộn" data-en="Auto-scroll"></option><option value="manual" data-vi="Tự cuộn bằng tay" data-en="Scroll manually"></option><option value="paged" data-vi="Lật trang bằng tay" data-en="Turn pages manually"></option></select></label>
<label id="spread-row" hidden><span data-vi="Trang đôi" data-en="Spreads"></span><select id="spread"><option value="keep" data-vi="Giữ nguyên" data-en="Keep whole"></option><option value="rtl" data-vi="Tách từ phải sang trái" data-en="Split right to left"></option><option value="ltr" data-vi="Tách từ trái sang phải" data-en="Split left to right"></option></select></label>
<label><span data-vi="Số lần chụp tối đa" data-en="Capture limit"></span><input id="scan-limit" type="number" value="60" min="1" max="300" required></label>
<p class="sub" id="scan-hint"></p></div></div>
<footer><button id="back" data-vi="Chọn cửa sổ khác" data-en="Choose another window"></button>
<button class="primary" id="start" data-vi="Bắt đầu dịch" data-en="Start translating"></button></footer></section>
<section class="panel" id="scan-controls" hidden>
<p id="scan-progress" role="status"></p><p class="sub" id="scan-note"></p>
<footer><button id="scan-cancel" data-vi="Hủy" data-en="Cancel"></button><button id="scan-toggle"></button><button class="primary" id="scan-finish" data-vi="Kết thúc" data-en="Finish"></button></footer></section>
<p id="note" hidden></p>
<div class="stand"><button id="pet"></button>
<button id="pill" aria-haspopup="true" aria-expanded="false"><i class="dot"></i><span id="status" role="status"></span><span aria-hidden="true">⋯</span></button></div></main>"#;
    page(COMPANION_CSP, style, body, COMPANION_SCRIPT)
}

pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = format!("data:{mime};base64,");
    for chunk in bytes.chunks(3) {
        let n = chunk
            .iter()
            .enumerate()
            .fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        for i in 0..4 {
            out.push(if i <= chunk.len() {
                TABLE[(n >> (18 - 6 * i) & 63) as usize] as char
            } else {
                '='
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_the_standard_alphabet() {
        assert_eq!(data_url("x", b""), "data:x;base64,");
        assert_eq!(data_url("x", b"f"), "data:x;base64,Zg==");
        assert_eq!(data_url("x", b"fo"), "data:x;base64,Zm8=");
        assert_eq!(data_url("x", b"foobar"), "data:x;base64,Zm9vYmFy");
    }

    #[test]
    fn release_notes_cannot_inject_markup() {
        let release = Release {
            version: Version(9, 0, 0),
            page: crate::update::RELEASES_PAGE.into(),
            notes: vec![r#"<img src=x onerror="alert(1)"> & 'quotes'"#.into()],
            asset: None,
        };
        let html = update_html(&release, Version(0, 4, 0), true);
        assert!(!html.contains("<img src=x"));
        assert!(
            html.contains("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;quotes&#39;")
        );
        assert!(html.contains("v9.0.0") && html.contains("v0.4.0"));
        assert!(!html.contains("https://"), "the notice holds no links");
    }

    #[test]
    fn pages_are_self_contained() {
        for html in [
            splash_html(),
            companion_html(),
            update_html(
                &Release {
                    version: Version(1, 0, 0),
                    page: String::new(),
                    notes: vec![],
                    asset: None,
                },
                Version(0, 4, 0),
                false,
            ),
        ] {
            assert!(html.contains("Content-Security-Policy"));
            assert!(!html.contains("src=\"http") && !html.contains("href="));
        }
    }
}
