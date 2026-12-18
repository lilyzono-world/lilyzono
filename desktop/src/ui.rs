//! The two local pages the host draws itself: the start-up splash and the
//! update notice. Both are static HTML with a strict CSP, no remote content and
//! no links: their only way out is a fixed word sent through `window.ipc`.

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

const CSP: &str =
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'";

fn page(lang_texts: &str, body: &str, script: &str) -> String {
    format!(
        r#"<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="{CSP}"><style>{STYLE}{lang_texts}</style></head>
<body>{body}<script>
const vi=(navigator.language||"").toLowerCase().startsWith("vi");
document.documentElement.lang=vi?"vi":"en";
for(const el of document.querySelectorAll("[data-vi]"))el.textContent=vi?el.dataset.vi:el.dataset.en;
const send=word=>window.ipc&&window.ipc.postMessage(word);
document.addEventListener("contextmenu",e=>e.preventDefault());
{script}</script></body></html>"#
    )
}

/// Shown while WebView2 starts and the online Studio loads, so the person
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
        r#"<button class="close" title="Close" onclick="send('quit')">✕</button>
<main><img alt="" src="{icon}"><h1>Lilyzono Studio</h1><span class="v">v{version}</span>
<div class="bar"><i></i></div><p id="status" role="status" aria-live="polite"></p></main>"#
    );
    let script = r#"
const status=document.getElementById("status");
const say=(v,e)=>status.textContent=vi?v:e;
const update=()=>navigator.onLine
 ?say("Đang mở Studio…","Opening Studio…")
 :say("Chưa có mạng. Studio cần internet, ứng dụng sẽ tự thử lại.","You're offline. Studio needs the internet; the app keeps trying.");
update();addEventListener("online",update);addEventListener("offline",update);
setTimeout(()=>navigator.onLine&&say("Mạng hơi chậm, vẫn đang tải…","Slow connection, still loading…"),8000);
document.addEventListener("keydown",e=>e.key==="Escape"&&send("quit"));"#;
    page(style, &body, script)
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
        r#"<button class="close" id="close" title="Later" onclick="send('later')">✕</button>
<header><span class="dot"></span><h1 data-vi="Có bản Lilyzono mới: v{latest}" data-en="Lilyzono v{latest} is available"></h1></header>
<div id="offer-text"><p class="sub" data-vi="{sub_vi}" data-en="{sub_en}"></p>
{notes}</div>
<div id="work" hidden><p id="status" role="status" aria-live="polite"></p><div class="bar" id="bar"><i id="fill"></i></div><p id="error"></p></div>
<footer id="offer"><button class="skip" onclick="send('skip')" data-vi="Bỏ qua bản này" data-en="Skip this version"></button>
<button onclick="send('later')" data-vi="Để sau" data-en="Later"></button>
<button class="primary" id="get" onclick="send('download')" data-vi="{get_vi}" data-en="{get_en}"></button></footer>
<footer id="ready" hidden><span class="spacer"></span><button onclick="send('later')" data-vi="Để sau" data-en="Later"></button>
<button class="primary" id="restart" onclick="send('restart')" data-vi="Khởi động lại" data-en="Restart now"></button></footer>
<footer id="failed" hidden><span class="spacer"></span><button onclick="send('page')" data-vi="Mở trang tải" data-en="Open download page"></button>
<button class="primary" id="retry" onclick="send('retry')" data-vi="Thử lại" data-en="Try again"></button></footer>"#
    );
    let script = format!(
        r#"document.getElementById("get").focus();
document.addEventListener("keydown",e=>e.key==="Escape"&&!document.getElementById("close").hidden&&send("later"));
const $=id=>document.getElementById(id);
const latest="v{latest}";
window.setState=(name,percent,error)=>{{
 const busy=name==="downloading"||name==="installing";
 $("offer-text").hidden=name!=="offer";$("work").hidden=name==="offer";
 $("offer").hidden=name!=="offer";$("ready").hidden=name!=="ready";$("failed").hidden=name!=="failed";
 $("close").hidden=busy;$("bar").hidden=!busy;
 $("fill").style.width=(name==="installing"?100:Math.max(0,Math.min(100,percent|0)))+"%";
 $("error").textContent=name==="failed"?String(error||""):"";
 $("status").textContent=
  name==="downloading"?(vi?"Đang tải "+latest+"… ":"Downloading "+latest+"… ")+(percent|0)+"%":
  name==="installing"?(vi?"Đang cài "+latest+"…":"Installing "+latest+"…"):
  name==="ready"?(vi?"Đã cài xong "+latest+". Khởi động lại app để dùng bản mới.":"Installed "+latest+". Restart the app to use it."):
  name==="failed"?(vi?"Không cập nhật được. App vẫn dùng bản cũ.":"The update did not complete. The app keeps the current version."):"";
 const focus={{ready:"restart",failed:"retry"}}[name];if(focus)$(focus).focus();
}};"#
    );
    page(style, &body, &script)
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
