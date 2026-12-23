//! Release lookup and comparison. Everything except the network call is
//! platform-independent so it is covered by the Linux CI tests too.

use crate::secure_link;
use std::cmp::Ordering;

pub const REPOSITORY: &str = "lilyzono-world/lilyzono";
pub const LATEST_API: &str = "https://api.github.com/repos/lilyzono-world/lilyzono/releases/latest";
pub const RELEASES_PAGE: &str = "https://github.com/lilyzono-world/lilyzono/releases";

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Version(pub u64, pub u64, pub u64);

impl Version {
    pub fn parse(input: &str) -> Option<Self> {
        let core = input.trim().trim_start_matches(['v', 'V']);
        // Pre-releases ("1.0.0-beta") and build metadata are never offered.
        if core.contains(['-', '+']) {
            return None;
        }
        let mut parts = core.split('.').map(|part| part.parse::<u64>().ok());
        let version = Version(parts.next()??, parts.next()??, parts.next()??);
        parts.next().is_none().then_some(version)
    }

    pub fn current() -> Self {
        Self::parse(env!("CARGO_PKG_VERSION")).expect("crate version is MAJOR.MINOR.PATCH")
    }
}

impl std::fmt::Display for Version {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Release {
    pub version: Version,
    /// Release page on GitHub, opened when the app cannot update itself.
    pub page: String,
    pub notes: Vec<String>,
    /// The Windows ZIP and its checksum file, when both are attached to the
    /// release on this repository. Without them the notice opens `page`.
    pub asset: Option<Asset>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Asset {
    pub zip: String,
    pub sha256: String,
}

pub const ASSET_NAME: &str = "Lilyzono-Windows-x64.zip";

/// Parses GitHub's `releases/latest` answer. Drafts, pre-releases, unknown tag
/// shapes and pages outside this repository's releases are ignored.
pub fn parse_release(json: &str) -> Option<Release> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    if value["draft"].as_bool() == Some(true) || value["prerelease"].as_bool() == Some(true) {
        return None;
    }
    let version = Version::parse(value["tag_name"].as_str()?)?;
    let page = value["html_url"]
        .as_str()
        .filter(|page| release_page_allowed(page))
        .unwrap_or(RELEASES_PAGE)
        .to_owned();
    let notes = summarize(value["body"].as_str().unwrap_or_default());
    let asset_url = |name: String| {
        value["assets"]
            .as_array()?
            .iter()
            .find(|asset| asset["name"].as_str() == Some(name.as_str()))?["browser_download_url"]
            .as_str()
            .filter(|url| download_allowed(url, &name))
            .map(str::to_owned)
    };
    let asset = asset_url(ASSET_NAME.to_owned())
        .zip(asset_url(format!("{ASSET_NAME}.sha256")))
        .map(|(zip, sha256)| Asset { zip, sha256 });
    Some(Release {
        version,
        page,
        notes,
        asset,
    })
}

/// A download from this repository's releases, ending in the expected file name.
pub fn download_allowed(input: &str, name: &str) -> bool {
    secure_link(input).is_some_and(|url| {
        url.host_str() == Some("github.com")
            && url.port().is_none()
            && url.query().is_none()
            && url
                .path()
                .starts_with(&format!("/{REPOSITORY}/releases/download/"))
            && url.path().rsplit('/').next() == Some(name)
            && !url.path().contains("/../")
    })
}

pub fn release_page_allowed(input: &str) -> bool {
    secure_link(input).is_some_and(|url| {
        url.host_str() == Some("github.com")
            && url.port().is_none()
            && url.path().starts_with(&format!("/{REPOSITORY}/releases/"))
    })
}

/// A short, plain-text "what's new": the first bullet points of the release
/// body, without Markdown links or emphasis.
pub fn summarize(body: &str) -> Vec<String> {
    const MAX_ITEMS: usize = 4;
    const MAX_CHARS: usize = 160;
    let mut started = false;
    body.lines()
        .map(str::trim)
        // Leading headings are skipped; a later one ends the highlights, so
        // installation notes below them never fill the list.
        .take_while(|line| {
            started |= !line.is_empty() && !line.starts_with('#');
            !(started && line.starts_with('#'))
        })
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(|line| plain_text(line.trim_start_matches(['-', '*', '•', ' '])))
        .filter(|line| !line.is_empty())
        .take(MAX_ITEMS)
        .map(|line| {
            if line.chars().count() > MAX_CHARS {
                let cut: String = line.chars().take(MAX_CHARS - 1).collect();
                format!("{}…", cut.trim_end())
            } else {
                line
            }
        })
        .collect()
}

fn plain_text(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '*' | '_' | '`' => {}
            // [label](target) -> label
            ']' if chars.peek() == Some(&'(') => {
                for skipped in chars.by_ref() {
                    if skipped == ')' {
                        break;
                    }
                }
            }
            '[' => {}
            _ => out.push(c),
        }
    }
    out.trim().to_owned()
}

/// The release to announce, if it is newer than this build and the person
/// has not chosen to skip that exact version.
pub fn offer(latest: Release, current: Version, skipped: Option<Version>) -> Option<Release> {
    (latest.version.cmp(&current) == Ordering::Greater && skipped != Some(latest.version))
        .then_some(latest)
}

/// TLS with the Windows certificate store. Without `root_certs` ureq accepts only
/// a list of roots built into it, and refuses servers that Windows trusts.
#[cfg(windows)]
pub fn tls() -> ureq::tls::TlsConfig {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    TlsConfig::builder()
        .provider(TlsProvider::NativeTls)
        .root_certs(RootCerts::PlatformVerifier)
        .build()
}

/// HTTPS client for GitHub. `timeout` covers a whole request, body included.
#[cfg(windows)]
pub fn agent(timeout: std::time::Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .tls_config(tls())
        .build()
        .into()
}

#[cfg(windows)]
pub fn fetch_latest() -> Result<Release, Box<dyn std::error::Error + Send + Sync>> {
    let body = agent(std::time::Duration::from_secs(15))
        .get(LATEST_API)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header(
            "User-Agent",
            concat!("Lilyzono-Desktop/", env!("CARGO_PKG_VERSION")),
        )
        .call()?
        .body_mut()
        .with_config()
        .limit(256 * 1024)
        .read_to_string()?;
    parse_release(&body).ok_or_else(|| "unexpected release format".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn downloads_trust_what_windows_trusts() {
        use ureq::tls::{RootCerts, TlsProvider};
        let agent = agent(std::time::Duration::from_secs(1));
        for tls in [&tls(), agent.config().tls_config()] {
            assert_eq!(tls.provider(), TlsProvider::NativeTls);
            assert!(matches!(tls.root_certs(), RootCerts::PlatformVerifier));
        }
    }

    fn release(tag: &str) -> String {
        serde_json::json!({
            "tag_name": tag,
            "html_url": format!("https://github.com/{REPOSITORY}/releases/tag/{tag}"),
            "draft": false,
            "prerelease": false,
            "body": "## Highlights\n- **Faster** start with a [splash](https://example.org) screen\n\n* Update notices\n\n### Install\nExtract the ZIP.\n",
            "assets": [
                {"name": ASSET_NAME, "browser_download_url": format!("https://github.com/{REPOSITORY}/releases/download/{tag}/{ASSET_NAME}")},
                {"name": format!("{ASSET_NAME}.sha256"), "browser_download_url": format!("https://github.com/{REPOSITORY}/releases/download/{tag}/{ASSET_NAME}.sha256")}
            ]
        })
        .to_string()
    }

    #[test]
    fn versions_compare_numerically() {
        assert_eq!(Version::parse("v0.10.0"), Some(Version(0, 10, 0)));
        assert!(Version(0, 10, 0) > Version(0, 9, 9));
        assert!(Version(1, 0, 0) > Version(0, 99, 99));
        for bad in [
            "",
            "v1",
            "1.2",
            "1.2.3.4",
            "1.2.x",
            "v1.0.0-beta",
            "1.0.0+abc",
            "-1.0.0",
        ] {
            assert_eq!(Version::parse(bad), None, "{bad}");
        }
        assert_eq!(Version::current().to_string(), env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn release_answer_is_parsed_and_summarized() {
        let parsed = parse_release(&release("v0.5.0")).unwrap();
        assert_eq!(parsed.version, Version(0, 5, 0));
        assert!(release_page_allowed(&parsed.page));
        assert_eq!(
            parsed.notes,
            ["Faster start with a splash screen", "Update notices"]
        );
    }

    #[test]
    fn drafts_prereleases_and_foreign_pages_are_handled() {
        let mut value: serde_json::Value = serde_json::from_str(&release("v0.5.0")).unwrap();
        value["prerelease"] = true.into();
        assert!(parse_release(&value.to_string()).is_none());
        value["prerelease"] = false.into();
        value["html_url"] = "https://evil.example/releases/v0.5.0".into();
        assert_eq!(
            parse_release(&value.to_string()).unwrap().page,
            RELEASES_PAGE
        );
        for page in [
            "http://github.com/lilyzono-world/lilyzono/releases/tag/v1.0.0",
            "https://github.com/other/lilyzono/releases/tag/v1.0.0",
            "https://github.com.evil.example/lilyzono-world/lilyzono/releases/",
            "https://github.com:444/lilyzono-world/lilyzono/releases/",
        ] {
            assert!(!release_page_allowed(page), "{page}");
        }
        assert!(parse_release("not json").is_none());
    }

    #[test]
    fn only_newer_unskipped_versions_are_offered() {
        let latest = parse_release(&release("v0.5.0")).unwrap();
        assert!(offer(latest.clone(), Version(0, 4, 0), None).is_some());
        assert!(offer(latest.clone(), Version(0, 5, 0), None).is_none());
        assert!(offer(latest.clone(), Version(0, 6, 0), None).is_none());
        assert!(offer(latest.clone(), Version(0, 4, 0), Some(Version(0, 5, 0))).is_none());
        assert!(offer(latest, Version(0, 4, 0), Some(Version(0, 4, 1))).is_some());
    }

    #[test]
    fn long_notes_are_trimmed() {
        let notes = summarize(&format!("- {}\n- b\n- c\n- d\n- e", "x".repeat(400)));
        assert_eq!(notes.len(), 4);
        assert_eq!(notes[0].chars().count(), 160);
        assert!(notes[0].ends_with('…'));
    }

    #[test]
    fn release_assets_must_come_from_this_repository() {
        let parsed = parse_release(&release("v0.8.0")).unwrap();
        let asset = parsed.asset.expect("both assets attached");
        assert!(asset.zip.ends_with("/v0.8.0/Lilyzono-Windows-x64.zip"));
        assert!(asset.sha256.ends_with(".zip.sha256"));

        let mut value: serde_json::Value = serde_json::from_str(&release("v0.8.0")).unwrap();
        value["assets"][1]["browser_download_url"] =
            "https://evil.example/lilyzono-world/lilyzono/releases/download/v0.8.0/Lilyzono-Windows-x64.zip.sha256".into();
        assert!(parse_release(&value.to_string()).unwrap().asset.is_none());
        value["assets"] = serde_json::json!([]);
        assert!(parse_release(&value.to_string()).unwrap().asset.is_none());

        let base = format!("https://github.com/{REPOSITORY}/releases/download/v1.0.0/");
        assert!(download_allowed(&format!("{base}{ASSET_NAME}"), ASSET_NAME));
        for url in [
            format!("http://github.com/{REPOSITORY}/releases/download/v1.0.0/{ASSET_NAME}"),
            format!("https://github.com/other/repo/releases/download/v1.0.0/{ASSET_NAME}"),
            format!("{base}Other.zip"),
            format!("{base}{ASSET_NAME}?x=1"),
            format!("https://github.com:444/{REPOSITORY}/releases/download/v1.0.0/{ASSET_NAME}"),
        ] {
            assert!(!download_allowed(&url, ASSET_NAME), "{url}");
        }
    }
}
