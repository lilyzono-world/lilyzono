//! Small per-user settings kept in `desktop.ini` of the app's data folder
//! (`%LOCALAPPDATA%\Lilyzono` on Windows). Unknown or malformed lines are
//! ignored so an old or hand-edited file can never stop the app from starting.

use crate::update::Version;
use std::{fs, io, path::Path};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Placement {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct State {
    pub placement: Option<Placement>,
    pub skipped_version: Option<Version>,
}

impl State {
    pub fn parse(text: &str) -> Self {
        let mut state = State::default();
        for line in text.lines() {
            let Some((key, value)) = line.split_once('=') else {
                continue;
            };
            match key.trim() {
                "window" => state.placement = parse_placement(value.trim()),
                "skip" => state.skipped_version = Version::parse(value),
                _ => {}
            }
        }
        state
    }

    pub fn render(&self) -> String {
        let mut text = String::new();
        if let Some(p) = self.placement {
            text += &format!(
                "window={},{},{},{},{}\n",
                p.x,
                p.y,
                p.width,
                p.height,
                u8::from(p.maximized)
            );
        }
        if let Some(version) = self.skipped_version {
            text += &format!("skip={version}\n");
        }
        text
    }

    pub fn load(path: &Path) -> Self {
        fs::read_to_string(path)
            .map(|text| Self::parse(&text))
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> io::Result<()> {
        // Write a sibling then rename, so a crash never leaves half a file.
        let temp = path.with_extension("ini.tmp");
        fs::write(&temp, self.render())?;
        fs::rename(temp, path)
    }
}

fn parse_placement(value: &str) -> Option<Placement> {
    let mut parts = value.split(',').map(str::trim);
    let placement = Placement {
        x: parts.next()?.parse().ok()?,
        y: parts.next()?.parse().ok()?,
        width: parts.next()?.parse().ok()?,
        height: parts.next()?.parse().ok()?,
        maximized: parts.next()? == "1",
    };
    let sane = (200..=16_384).contains(&placement.width)
        && (200..=16_384).contains(&placement.height)
        && placement.x.abs() <= 65_536
        && placement.y.abs() <= 65_536;
    (parts.next().is_none() && sane).then_some(placement)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn state_round_trips() {
        let state = State {
            placement: Some(Placement {
                x: -1910,
                y: 12,
                width: 1600,
                height: 900,
                maximized: true,
            }),
            skipped_version: Some(Version(0, 5, 0)),
        };
        assert_eq!(State::parse(&state.render()), state);
        assert_eq!(State::parse(""), State::default());
    }

    #[test]
    fn malformed_lines_are_ignored() {
        let state = State::parse("garbage\nwindow=1,2,3\nskip=v1.0\nwindow=0,0,50,50,0\nother=1");
        assert_eq!(state, State::default());
        let state = State::parse("window = 10, 20, 1280, 820, 0\r\nskip = v0.6.1\r\n");
        assert_eq!(state.skipped_version, Some(Version(0, 6, 1)));
        assert_eq!(state.placement.unwrap().width, 1280);
    }

    #[test]
    fn saves_atomically() {
        let dir = std::env::temp_dir().join(format!("lilyzono-state-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("desktop.ini");
        let state = State {
            placement: None,
            skipped_version: Some(Version(1, 2, 3)),
        };
        state.save(&path).unwrap();
        assert_eq!(State::load(&path), state);
        assert!(!path.with_extension("ini.tmp").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
