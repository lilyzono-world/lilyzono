use super::{Rect, WORDS, lettering_bounds::Bounds, lettering_style::LetteringStyle, shaped_lines};
use hypher::{Lang, hyphenate_bounded};
use lilyzono_pipeline::cleanup::windows::Rect as Area;
use lilyzono_pipeline::lettering::{caption, render::OutlineInput};
use serde_json::{Value, json};

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "canvas")]
unsafe extern "C" {
    fn measure(ptr: *const u8, len: usize, size: u32, region: usize) -> f64;
}
#[cfg(target_arch = "wasm32")]
fn advance(text: &str, size: u32, region: usize) -> f64 {
    unsafe { measure(text.as_ptr(), text.len(), size, region) }
}
#[cfg(not(target_arch = "wasm32"))]
fn advance(text: &str, size: u32, _region: usize) -> f64 {
    text.chars().count() as f64 * f64::from(size) * 0.5
}

/// The words of a paragraph. French sets a space inside « and » and before ! ? : ;
/// and a line must not break there, so such a mark stays with the word it belongs to.
fn words(paragraph: &str) -> Vec<&str> {
    let mark = |word: &str, marks: &str| word.chars().all(|c| marks.contains(c));
    let mut words: Vec<&str> = Vec::new();
    let mut end = 0;
    for word in paragraph.split_whitespace() {
        let start = end + paragraph[end..].find(word).unwrap_or(0);
        end = start + word.len();
        match words.last_mut() {
            Some(last) if mark(word, "!?:;»") || mark(last, "«") => {
                let from = last.as_ptr() as usize - paragraph.as_ptr() as usize;
                *last = &paragraph[from..end];
            }
            _ => words.push(word),
        }
    }
    words
}

/// Syllable patterns for lettering that may hyphenate. None of them covers
/// Indonesian, and German's alone would take more than the core's size budget
/// has left, so long words in those two are set smaller instead.
fn hyphenation(language: &Value) -> Option<Lang> {
    match language.as_str()? {
        "en" => Some(Lang::English),
        "es" => Some(Lang::Spanish),
        "pt" => Some(Lang::Portuguese),
        "fr" => Some(Lang::French),
        "it" => Some(Lang::Italian),
        _ => None,
    }
}

fn lines(text: &str, size: u32, width: f64, shape: &str, region: usize) -> Option<Vec<String>> {
    let mut result = Vec::new();
    for p in text.split('\n') {
        let words = words(p);
        if words.is_empty() {
            result.push(String::new());
            continue;
        }
        if shape != "block" && words.len() <= 128 {
            WORDS.with_borrow_mut(|v| {
                v.clear();
                v.extend(words.iter().map(|word| advance(word, size, region)));
            });
            let n = shaped_lines(width, advance(" ", size, region), shape == "diamond");
            if n == 0 {
                return None;
            }
            WORDS.with_borrow(|v| {
                let mut start = 0;
                for &end in &v[..n] {
                    result.push(words[start..end as usize].join(" "));
                    start = end as usize;
                }
            });
        } else {
            let mut line = String::new();
            for word in words {
                let next = if line.is_empty() {
                    word.to_owned()
                } else {
                    format!("{line} {word}")
                };
                if !line.is_empty() && advance(&next, size, region) > width {
                    result.push(line);
                    line = word.to_owned();
                } else {
                    line = next;
                }
            }
            result.push(line);
        }
    }
    Some(result)
}

/// Choose line breaks against the width of each band through the balloon.
fn balloon_lines(
    words: &[&str],
    size: u32,
    index: usize,
    height: f64,
    style: &LetteringStyle,
    (bounds, frame): (&Bounds, Rect),
    preferred_min: usize,
    joins: &[usize],
) -> Option<Vec<String>> {
    let count = words.len();
    if !(1..=128).contains(&count) {
        return None;
    }
    let gap = advance(" ", size, index);
    let mut prefix = vec![0.0];
    for word in words {
        prefix.push(prefix.last()? + gap + advance(word, size, index));
    }
    let total = prefix[count];
    let min_rows = (total / (frame.width() + gap)).ceil() as usize;
    let max_rows = (height / (f64::from(size) * style.leading)).floor() as usize;
    for row_count in min_rows.max(1).max(preferred_min)..=max_rows.min(count) {
        let Some(widths) = bounds.centered_widths(
            frame,
            row_count,
            size,
            style.leading,
            style.stroke.unwrap_or(0.0),
        ) else {
            continue;
        };
        let capacity = widths.iter().sum::<f64>();
        let ink = total - row_count as f64 * gap;
        if ink > capacity {
            continue;
        }

        let mut cuts = vec![vec![0; count + 1]; row_count];
        let mut costs = vec![f64::INFINITY; count + 1];
        costs[0] = 0.0;
        for (row, width) in widths.into_iter().enumerate() {
            let target = ink * width / capacity;
            let mut next = vec![f64::INFINITY; count + 1];
            let last = count - (row_count - row - 1);
            for start in row..last {
                if !costs[start].is_finite() {
                    continue;
                }
                for end in (start + 1)..=last {
                    let advance = prefix[end] - prefix[start] - gap;
                    if advance > width {
                        break;
                    }
                    if end < count && joins.contains(&(end - 1)) {
                        continue;
                    }
                    let orphan = end == start + 1 && row_count > 1 && count >= row_count * 2;
                    let sentence_break =
                        end < count && words[end - 1].ends_with(['.', '!', '?', '…']);
                    let cost = costs[start]
                        + ((advance - target) / frame.width()).powi(2)
                        + if orphan { 0.035 } else { 0.0 }
                        - if sentence_break { 0.04 } else { 0.0 };
                    if cost < next[end] {
                        next[end] = cost;
                        cuts[row][end] = start;
                    }
                }
            }
            costs = next;
        }
        if costs[count].is_finite() {
            let mut end = count;
            let mut lines = Vec::with_capacity(row_count);
            for row in cuts.iter().rev() {
                let start = row[end];
                lines.push(words[start..end].join(" "));
                end = start;
            }
            lines.reverse();
            return Some(lines);
        }
    }
    None
}

/// True when a row ends inside one of the word pairs in `joins`.
fn splits_join(rows: &[String], joins: &[usize]) -> bool {
    let mut words = 0;
    rows.iter().rev().skip(1).rev().any(|row| {
        words += row.split_whitespace().count();
        words > 0 && joins.contains(&(words - 1))
    })
}

fn fit(
    text: &str,
    [w, h]: [f64; 2],
    limit: f64,
    shape: &str,
    index: usize,
    style: &LetteringStyle,
    compact: bool,
    bounds: Option<(&Bounds, Rect)>,
    joins: &[usize],
) -> Option<(u32, Vec<String>)> {
    let contains = |rows: &[String], size| {
        bounds.is_none_or(|(bounds, frame)| {
            bounds.fits(
                frame,
                rows,
                size,
                style.leading,
                style.stroke.unwrap_or(0.0),
                style.align,
                |text| advance(text, size, index),
            )
        })
    };
    // Joins count the words between spaces; elsewhere a mark set apart stays with its word.
    let split: Vec<_> = match shape {
        _ if text.contains('\n') => Vec::new(),
        "balloon" => text.split_whitespace().collect(),
        "ellipse" => words(text),
        _ => Vec::new(),
    };
    let measured = |size, joins: &[usize]| {
        bounds
            .and_then(|room| balloon_lines(&split, size, index, h, style, room, 1, joins))
            .filter(|rows| contains(rows, size))
    };
    let kept = |size| {
        (shape == "balloon" && !joins.is_empty())
            .then(|| measured(size, joins))
            .flatten()
    };
    let wrap = |size| match shape {
        "balloon" => kept(size)
            .or_else(|| measured(size, &[]))
            .or_else(|| lines(text, size, w, "ellipse", index)),
        // These breaks assume the rows fill the balloon from top to bottom. A short
        // text sits in the middle, where there is more width than they allow for.
        "ellipse" => lines(text, size, w, shape, index)
            .filter(|rows| contains(rows, size))
            .or_else(|| measured(size, &[])),
        _ => lines(text, size, w, shape, index),
    };
    let mut best = None;
    let mut lo = style.size.unwrap_or(5);
    let mut hi = style
        .size
        .unwrap_or_else(|| ((h / style.leading).min(limit).floor() as u32).max(lo));
    while lo <= hi {
        let size = lo + (hi - lo) / 2;
        if let Some(rows) = wrap(size).filter(|rows| {
            rows.len() as f64 * size as f64 * style.leading <= h
                && rows.iter().all(|s| advance(s, size, index) <= w)
                && contains(rows, size)
        }) {
            best = Some((size, rows));
            lo = size + 1;
        } else {
            hi = size - 1;
        }
    }
    // A slightly smaller size is better than splitting a two-syllable word.
    if let Some((size, rows)) = best.as_ref()
        && splits_join(rows, joins)
    {
        let lower = (0.8 * *size as f64).ceil() as u32;
        if let Some(found) = (lower..*size).rev().find_map(|smaller| {
            kept(smaller)
                .filter(|rows| {
                    rows.len() as f64 * f64::from(smaller) * style.leading <= h
                        && rows.iter().all(|s| advance(s, smaller, index) <= w)
                })
                .map(|rows| (smaller, rows))
        }) {
            best = Some(found);
        }
    }
    if compact
        && let Some((size, rows)) = best.as_ref()
        && rows.len() > 1
    {
        let lower = (0.83 * *size as f64).ceil() as u32;
        for smaller in (lower..*size).rev() {
            if let Some(candidate) = wrap(smaller)
                && candidate.len() < rows.len()
                && candidate.len() as f64 * f64::from(smaller) * style.leading <= h
                && candidate
                    .iter()
                    .all(|line| advance(line, smaller, index) <= w)
                && contains(&candidate, smaller)
            {
                return Some((smaller, candidate));
            }
        }
    }
    best
}

fn pixels(rect: &Value, w: f64, h: f64) -> Option<[f64; 4]> {
    Some([
        (rect["left"].as_f64()? * w).floor().max(0.0),
        (rect["top"].as_f64()? * h).floor().max(0.0),
        (rect["right"].as_f64()? * w).ceil().min(w),
        (rect["bottom"].as_f64()? * h).ceil().min(h),
    ])
}

fn rect(value: &Value) -> Option<Rect> {
    Some(Rect {
        left: value["left"].as_f64()?,
        top: value["top"].as_f64()?,
        right: value["right"].as_f64()?,
        bottom: value["bottom"].as_f64()?,
    })
}

fn balloon_share(
    entries: &[Value],
    index: usize,
    w: f64,
    h: f64,
    contours: &Value,
) -> Option<Rect> {
    let item = &entries[index];
    if item["kind"] != "dialogue" || item["manual"] == true || item["roomEdited"] == true {
        return None;
    }
    let source = rect(&item["source"])?.scale(w, h);
    let saved = rect(&item["room"])?.scale(w, h);
    let share = own_part(entries, index, w, h)?;
    let matches = |frame: Rect| {
        (saved.left - frame.left).abs() <= 2.0
            && (saved.right - frame.right).abs() <= 2.0
            && (saved.top - frame.top).abs() <= 2.0
            && (saved.bottom - frame.bottom).abs() <= 2.0
    };
    let lobe = lobe_room(contours, index);
    // Older projects store only the frame, so preserve frames that were already edited.
    (matches(share.hug(source)) || matches(share) || lobe.is_some_and(matches))
        .then_some(lobe.unwrap_or(share))
}

/// The room found by following the balloon's outline, in page pixels.
fn lobe_room(contours: &Value, index: usize) -> Option<Rect> {
    rect(&contours[index]["room"]).filter(|room| room.area() > 0.0)
}

/// The part of a line's balloon that is its own, when other lines are in it too.
fn own_part(entries: &[Value], index: usize, w: f64, h: f64) -> Option<Rect> {
    let item = &entries[index];
    let source = rect(&item["source"])?.scale(w, h);
    let mut share = rect(&item["balloon"])?.scale(w, h);
    if source.area() <= 0.0 || share.overlap(source) < source.area() * 0.85 {
        return None;
    }
    for (other, entry) in entries.iter().enumerate() {
        if other != index
            && entry["balloon"] == item["balloon"]
            && let Some(neighbor) = rect(&entry["source"])
        {
            share.share_with(source.center(), neighbor.scale(w, h).center());
        }
    }
    (share.area() > 0.0).then_some(share)
}

/// A box the user moved, put back in the balloon it came from. Its text is set
/// there and then shown where the box is, so moving a box changes neither the
/// size nor the lines.
#[derive(Clone, Copy)]
struct Home {
    room: Rect,
    /// From there to where the box is now.
    shift: [f64; 2],
    /// The box is still as large as when the balloon was first lettered.
    whole: bool,
    /// The box is no larger than the balloon.
    inside: bool,
}

fn home(entries: &[Value], index: usize, w: f64, h: f64, contours: &Value) -> Option<Home> {
    let item = &entries[index];
    if item["kind"] != "dialogue" || item["manual"] == true || item["roomEdited"] != true {
        return None;
    }
    let room = rect(&item["room"])?.scale(w, h);
    let balloon = rect(&item["balloon"])?.scale(w, h);
    if room.area() <= 0.0 || balloon.area() <= 0.0 {
        return None;
    }
    let share = lobe_room(contours, index).or_else(|| own_part(entries, index, w, h));
    let place = share.unwrap_or(balloon);
    let fits =
        |frame: Rect| room.width() <= frame.width() + 2.0 && room.height() <= frame.height() + 2.0;
    let whole = share.is_some_and(|share| {
        fits(share) && room.width() >= share.width() - 2.0 && room.height() >= share.height() - 2.0
    });
    let (to, from) = (room.center(), place.center());
    let shift = [to.0 - from.0, to.1 - from.1];
    Some(Home {
        room: if whole {
            place
        } else {
            Rect {
                left: room.left - shift[0],
                top: room.top - shift[1],
                right: room.right - shift[0],
                bottom: room.bottom - shift[1],
            }
        },
        shift,
        whole,
        inside: fits(balloon),
    })
}

impl Rect {
    fn scale(self, width: f64, height: f64) -> Self {
        Self {
            left: self.left * width,
            right: self.right * width,
            top: self.top * height,
            bottom: self.bottom * height,
        }
    }

    fn width(self) -> f64 {
        self.right - self.left
    }

    fn height(self) -> f64 {
        self.bottom - self.top
    }

    fn inset(self, horizontal: f64, vertical: f64) -> Self {
        Self {
            left: self.left + horizontal,
            right: self.right - horizontal,
            top: self.top + vertical,
            bottom: self.bottom - vertical,
        }
    }
}

struct Placed {
    frame: Rect,
    size: u32,
    rows: Vec<String>,
    hyphenated: bool,
}

struct Lettering<'a> {
    text: &'a str,
    index: usize,
    style: LetteringStyle<'a>,
    shape: &'a str,
    room: Rect,
    frame: Rect,
    limit: f64,
    dialogue: bool,
    visible: bool,
    compact: bool,
    /// Automatic dialogue in English, or in another language lettered like it.
    english: bool,
    hyphenation: Option<Lang>,
    /// Placed by `place_caption`, at the size of the printed text.
    caption: bool,
    bounds: Option<Bounds>,
    joins: Vec<usize>,
}

impl Lettering<'_> {
    fn fit(&self, frame: Rect, limit: f64, shape: &str) -> Option<Placed> {
        let height = frame.height() * if self.compact { 0.84 } else { 1.0 };
        let (size, rows) = fit(
            self.text,
            [frame.width(), height],
            limit,
            shape,
            self.index,
            &self.style,
            self.compact,
            self.bounds.as_ref().map(|bounds| (bounds, frame)),
            &self.joins,
        )?;
        Some(Placed {
            frame,
            size,
            rows,
            hyphenated: false,
        })
    }

    fn narrower_margin(&self) -> Rect {
        let pad = (self.room.width().min(self.room.height()) * 0.075)
            .floor()
            .max(2.0);
        self.room.inset(pad, pad)
    }

    fn hyphenated(&self, frame: Rect, size: u32, shape: &str) -> Option<Placed> {
        let language = self.hyphenation?;
        let height = frame.height();
        let width = frame.width();
        let mut end = 0;
        for word in self.text.split_whitespace().take(64) {
            let start = end + self.text[end..].find(word)?;
            end = start + word.len();
            let letters = word.trim_matches(|c: char| !c.is_alphabetic());
            if !(6..=64).contains(&letters.chars().count())
                || !letters.chars().all(char::is_alphabetic)
            {
                continue;
            }
            let start = start + word.find(letters)?;
            let mut points: Vec<_> = hyphenate_bounded(letters, language, 2, 2)
                .scan(0, |offset, part| {
                    *offset += part.len();
                    Some(*offset)
                })
                .filter(|&point| point < letters.len())
                .collect();
            if let Some(point) =
                stretched_sound(letters).filter(|point| (2..=letters.len() - 2).contains(point))
            {
                points.insert(0, point);
            }
            points.sort_by_key(|point| (letters.len() / 2).abs_diff(*point));
            for point in points {
                let (left, right) = self.text.split_at(start + point);
                let split = format!("{left}-\n{right}");
                if let Some(rows) = lines(&split, size, width, shape, self.index)
                    && rows.len() as f64 * size as f64 * self.style.leading <= height
                    && rows
                        .iter()
                        .all(|line| advance(line, size, self.index) <= width)
                    && self.bounds.as_ref().is_none_or(|bounds| {
                        bounds.fits(
                            frame,
                            &rows,
                            size,
                            self.style.leading,
                            self.style.stroke.unwrap_or(0.0),
                            self.style.align,
                            |text| advance(text, size, self.index),
                        )
                    })
                {
                    return Some(Placed {
                        frame,
                        size,
                        rows,
                        hyphenated: true,
                    });
                }
            }
        }
        None
    }

    fn fit_english(&self, mut original: Option<Placed>, page_size: u32) -> Option<Placed> {
        let limit = if page_size > 0 {
            self.limit.min(f64::from(page_size) * 1.5)
        } else {
            self.limit
        };
        if original
            .as_ref()
            .is_some_and(|fit| f64::from(fit.size) > limit)
        {
            original = self.fit(self.frame, limit, self.shape).or(original);
        }
        if original
            .as_ref()
            .is_some_and(|fit| fit.size as f64 >= f64::from(page_size) * 1.15)
        {
            return original;
        }
        let frame = self.narrower_margin();
        let roomier = self.fit(frame, limit, self.shape);
        let best = if roomier.as_ref().map_or(0, |fit| fit.size)
            > original.as_ref().map_or(0, |fit| fit.size)
        {
            roomier
        } else {
            original
        };
        let size = best.as_ref().map_or(0, |fit| fit.size);
        if f64::from(size) >= f64::from(page_size) * 0.90 && size > 0 {
            return best;
        }
        let target = page_size.max(9).min(limit.floor() as u32);
        // A split word may need to be a little smaller than the rest of the page.
        let smallest = (f64::from(size) * 1.10).max(5.0).ceil() as u32;
        (smallest..=target)
            .rev()
            .find_map(|size| self.hyphenated(frame, size, self.shape))
            .or(best)
    }
}

fn stretched_sound(word: &str) -> Option<usize> {
    let mut run = 1;
    for (index, pair) in word.as_bytes().windows(2).enumerate() {
        if pair[0].eq_ignore_ascii_case(&pair[1]) {
            run += 1;
            if run == 4 {
                return Some(index);
            }
        } else {
            run = 1;
        }
    }
    None
}

fn automatic_size(item: &Value, page_width: f64, width: f64, height: f64, dialogue: bool) -> f64 {
    if item["manual"] == true {
        return if dialogue {
            (page_width / 18.0).min(width.min(height)).max(10.0)
        } else {
            (page_width / 9.0).max(18.0)
        };
    }
    let short = width.min(height).max(1.0);
    let count = item["ja"]
        .as_str()
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_alphanumeric())
        .count();
    let estimate = if count == 0 {
        short * if dialogue { 0.50 } else { 0.72 }
    } else {
        let pitch = ((width * height).max(1.0) / count as f64).sqrt();
        short.min(pitch) * if dialogue { 0.68 } else { 0.80 }
    };
    let page_cap = page_width / if dialogue { 36.0 } else { 23.0 };
    estimate.min(page_cap).max(7.0)
}

pub fn layout(input: &Value) -> Option<Value> {
    let w = input["width"].as_f64()?;
    let h = input["height"].as_f64()?;
    let entries = input["entries"].as_array()?;
    let contours = &input["balloonContours"];
    let mut shares: Vec<_> = (0..entries.len())
        .map(|i| {
            if input["language"].is_string() {
                balloon_share(entries, i, w, h, contours)
            } else {
                None
            }
        })
        .collect();
    let mut outside: Vec<_> = entries
        .iter()
        .map(|item| left_balloon(item, false))
        .collect();
    let homes: Vec<_> = (0..entries.len())
        .map(|i| home(entries, i, w, h, contours))
        .collect();
    let mut moved: Vec<_> = homes
        .iter()
        .zip(&outside)
        .map(|(home, &out)| home.filter(|home| home.whole || out && home.inside))
        .collect();
    let mut result = layout_with(input, &shares, &outside, &moved)?;
    // A resized box still in its balloon follows the outline where it is, unless
    // that makes the text smaller than in the middle of the balloon.
    let resized: Vec<_> = (0..entries.len())
        .filter(|&i| homes[i].is_some() && moved[i].is_none() && !outside[i])
        .collect();
    if !resized.is_empty() {
        let mut centred = moved.clone();
        for &i in &resized {
            centred[i] = homes[i];
        }
        let other = layout_with(input, &shares, &outside, &centred)?;
        let mut changed = false;
        for &i in &resized {
            if size_of(&other, i) > size_of(&result, i) {
                moved[i] = homes[i];
                changed = true;
            }
        }
        if changed {
            result = layout_with(input, &shares, &outside, &moved)?;
        }
    }
    // A balloon share can be harder to fill than the assigned room (contour
    // notches, a neighbour's half). Never leave a cleaned balloon empty for it:
    // fit those entries in their assigned room instead. Likewise a box dragged
    // across the edge of its balloon keeps its text.
    let mut retry = false;
    for index in result["overflow"]
        .as_array()?
        .iter()
        .filter_map(Value::as_u64)
    {
        let Some(i) = (index as usize).checked_sub(1) else {
            continue;
        };
        if shares
            .get_mut(i)
            .is_some_and(|share| share.take().is_some())
        {
            retry = true;
        }
        if moved[i].take().is_some() {
            retry = true;
        }
        if !outside[i] && left_balloon(&entries[i], true) {
            outside[i] = true;
            retry = true;
        }
    }
    if retry {
        layout_with(input, &shares, &outside, &moved)
    } else {
        Some(result)
    }
}

/// The font size a line was given, or 0 when it did not fit.
fn size_of(result: &Value, index: usize) -> u64 {
    result["positions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|position| position["index"] == index)
        .and_then(|position| position["size"].as_u64())
        .unwrap_or(0)
}

/// Whether the user dragged this line's box out of its balloon, so that the
/// balloon no longer holds its text: its centre is outside, or with `partly`,
/// any of it.
fn left_balloon(item: &Value, partly: bool) -> bool {
    if item["roomEdited"] != true || item["manual"] == true {
        return false;
    }
    let (Some(room), Some(balloon)) = (rect(&item["room"]), rect(&item["balloon"])) else {
        return false;
    };
    let inside = |x: f64, y: f64| {
        x >= balloon.left && x <= balloon.right && y >= balloon.top && y <= balloon.bottom
    };
    let (x, y) = room.center();
    !inside(x, y) || partly && !(inside(room.left, room.top) && inside(room.right, room.bottom))
}

/// Large text printed on the artwork, styled by the caller as display lettering.
fn is_caption(item: &Value) -> bool {
    item["kind"] == "dialogue"
        && item["style"]["displayLettering"] == true
        && item["style"]["size"].is_null()
        && item["balloon"].is_null()
        && item["manual"] != true
}

/// Speech or thought printed on the picture at the size of ordinary dialogue,
/// without a balloon.
fn is_note(item: &Value) -> bool {
    item["kind"] == "dialogue"
        && item["style"]["displayLettering"] != true
        && item["style"]["vertical"] != true
        && item["style"]["size"].is_null()
        && item["shape"].is_null()
        && item["balloon"].is_null()
        && item["manual"] != true
}

/// Letters a caption or a note at its printed size, over the printed text. A box the user
/// moved or resized keeps its place and its width.
fn place_caption(
    entries: &[Value],
    index: usize,
    lettering: &Lettering,
    w: f64,
    h: f64,
) -> Option<Placed> {
    let item = &entries[index];
    let display = is_caption(item);
    let alike = |entry: &Value| {
        if display {
            is_caption(entry)
        } else {
            is_note(entry)
        }
    };
    let area = |value: &Value| {
        let [left, top, right, bottom] = pixels(value, w, h)?;
        (right > left && bottom > top).then(|| Area::new(left, top, right, bottom))
    };
    let drawn = |entry: &Value| {
        entry["visible"] != false
            && entry["translation"]
                .as_str()
                .is_some_and(|text| !text.trim().is_empty())
    };
    let printed = |entry: &Value| {
        if let Some(size) = entry["printed"].as_f64() {
            return Some(size);
        }
        let area = area(&entry["layoutSource"]).or_else(|| area(&entry["source"]))?;
        Some(caption::printed_size(
            area.right - area.left,
            area.bottom - area.top,
            entry["ja"].as_str().unwrap_or(""),
        ))
    };
    let source = area(&item["source"])?;
    // Captions in one panel share the size of the smallest, so none drowns the art.
    let size = entries
        .iter()
        .filter(|entry| entry["panel"] == item["panel"] && alike(entry) && drawn(entry))
        .filter_map(printed)
        .fold(printed(item)?, f64::min);
    let target = if display {
        caption::target_size(size)
    } else {
        // Dialogue size: what was read from a few dots or a torn line is not trusted.
        size.clamp(w / 56.0, w / 38.0)
    };
    let fit = |width, height| {
        caption::fit_caption(
            lettering.text,
            if display {
                caption::CAPTION_WORDS
            } else {
                caption::NOTE_WORDS
            },
            target,
            width,
            height,
            lettering.style.leading,
            if display {
                f64::INFINITY
            } else {
                caption::NOTE_TALLEST
            },
            &lettering.joins,
            |text, size| advance(text, size, index),
        )
    };
    let (found, frame) = if item["roomEdited"] == true {
        let room = area(&item["room"])?;
        // The saved box is normalised, so it can come back a fraction smaller.
        let found = fit(room.right - room.left + 0.5, room.bottom - room.top + 0.5)?;
        (found, room)
    } else {
        let page = Area::new(0.0, 0.0, w, h);
        let panel = area(&item["panel"]).unwrap_or(page);
        let neighbors: Vec<_> = entries
            .iter()
            .enumerate()
            // Nothing is drawn for an empty line, so it takes no room.
            .filter(|&(other, entry)| other != index && drawn(entry))
            .filter_map(|(_, entry)| {
                let caption = is_caption(entry) || is_note(entry);
                let area = area(&entry["balloon"]).or_else(|| area(&entry["source"]))?;
                Some(caption::Neighbor { area, caption })
            })
            .collect();
        let (width, height) = (source.right - source.left, source.bottom - source.top);
        // Turned on its side at most, so the block stays over the printed text.
        let reach = width.max(height).max(6.0 * target);
        // Fewer, longer lines can pass between neighbours that a tall block meets.
        let widest = |reach: f64| {
            let mut best: Option<(caption::CaptionFit, (f64, f64))> = None;
            for share in [1.0, 0.75, 0.5] {
                let band = height * share;
                let span = caption::caption_span(source, band, panel, &neighbors);
                if let Some(found) = fit(reach.min(span.1 - span.0), band)
                    && (share == 1.0 || found.height <= band)
                    && best.as_ref().is_none_or(|(kept, _)| found.size > kept.size)
                {
                    best = Some((found, span));
                }
            }
            best
        };
        let (found, span) = if display {
            widest(reach)?
        } else {
            // A note stands beside a face or a figure: smaller letters come
            // before lines that run over the picture next to it.
            let beside = (width * 1.25).max(6.0 * target).min(reach);
            match widest(beside) {
                Some(fit) if f64::from(fit.0.size) >= target * 0.8 => fit,
                narrow => {
                    let wide = widest(reach);
                    let size = |fit: &Option<(caption::CaptionFit, _)>| {
                        fit.as_ref().map_or(0, |(fit, _)| fit.size)
                    };
                    if size(&wide) > size(&narrow) {
                        wide
                    } else {
                        narrow
                    }?
                }
            }
        };
        let frame =
            caption::caption_frame(source, panel, span, found.width.ceil(), found.height.ceil());
        (found, frame)
    };
    Some(Placed {
        frame: Rect {
            left: frame.left,
            top: frame.top,
            right: frame.right,
            bottom: frame.bottom,
        },
        size: found.size,
        rows: found.rows,
        hyphenated: false,
    })
}

fn layout_with(
    input: &Value,
    shares: &[Option<Rect>],
    outside: &[bool],
    moved: &[Option<Home>],
) -> Option<Value> {
    let w = input["width"].as_f64()?;
    let h = input["height"].as_f64()?;
    let entries = input["entries"].as_array()?;
    let layered = input["psdFont"].is_string();
    let font = input["font"]
        .as_str()
        .or_else(|| input["psdFont"].as_str())
        .unwrap_or("Arial");
    let english = input["language"]
        .as_str()
        .is_some_and(|language| language != "vi");
    let uniform = input["uniform"].as_bool().unwrap_or(true);
    let mut letterings = Vec::new();
    let mut overflow = Vec::new();
    let mut sizes = Vec::new();
    for (index, item) in entries.iter().enumerate() {
        let text = item["translation"].as_str().unwrap_or("").trim();
        let visible = item["visible"].as_bool().unwrap_or(true);
        if text.is_empty() || text == item["ja"].as_str()?.trim() || (!visible && !layered) {
            continue;
        }
        let [x, y, r, b] = pixels(&item["room"], w, h)?;
        let saved_room = moved[index].map_or(
            Rect {
                left: x,
                top: y,
                right: r,
                bottom: b,
            },
            |home| home.room,
        );
        let share = match moved[index] {
            Some(home) => home.whole.then_some(home.room),
            None => shares[index],
        };
        let in_balloon = !outside[index] || moved[index].is_some();
        let room = share.unwrap_or(saved_room);
        let [sx, sy, sr, sb] = pixels(&item["source"], w, h)?;
        let dialogue = item["kind"] == "dialogue";
        let mut style = LetteringStyle::new(&item["style"], font);
        if input["language"] == "vi"
            && item["style"]["leading"].is_null()
            && let Some(pitch) = input["glyphMetrics"][index]["pitch"].as_f64()
        {
            style.leading = pitch.clamp(1.0, 2.5);
        }
        let english_auto = english && dialogue && item["manual"] != true && style.size.is_none();
        let fitted_dialogue = english_auto
            || (input["language"] == "vi"
                && dialogue
                && item["balloon"].is_object()
                && item["manual"] != true
                && style.size.is_none());
        let pad = (room.width().min(room.height()) * if english_auto { 0.10 } else { 0.12 })
            .floor()
            .max(2.0);
        let sfx = item["kind"] == "free_text";
        let size_limit = if sfx {
            input["sfxSizeLimits"][index].as_f64()
        } else {
            None
        };
        let side_pad = if size_limit.is_some() {
            // The expanded room is already inset from the panel and nearby lettering.
            1.0
        } else if sfx && item["manual"] != true && b - y > (r - x) * 1.75 {
            ((r - x) * 0.17).ceil().max(pad)
        } else {
            pad
        };
        let mut limit =
            size_limit.unwrap_or_else(|| automatic_size(item, w, sr - sx, sb - sy, dialogue));
        let legacy_limit = limit;
        if fitted_dialogue {
            limit = if share.is_some() {
                (w / 20.0).max(limit * 1.35)
            } else {
                (w / 28.0).max(limit * 1.25)
            }
            .clamp(9.0, 300.0);
        }
        let balloon = share.is_some();
        let vi_ellipse = input["language"] == "vi"
            && item["shape"].is_null()
            && dialogue
            && item["fontRole"] != "square"
            && item["balloon"].is_object();
        let shape = item["shape"].as_str().unwrap_or(
            if vi_ellipse && fitted_dialogue && style.align == "center" {
                "balloon"
            } else if (balloon || vi_ellipse) && item["fontRole"] != "square" {
                "ellipse"
            } else {
                "block"
            },
        );
        let frame = room.inset(side_pad, pad);
        let compact = dialogue && !english && item["manual"] != true && style.size.is_none();
        let enclosure = rect(&item["balloon"])
            .map(|r| r.scale(w, h))
            .filter(|r| item["manual"] != true && in_balloon && r.area() > 0.0);
        let contour = if in_balloon {
            &input["balloonContours"][index]
        } else {
            &Value::Null
        };
        let bounds = dialogue.then(|| {
            Bounds::new(
                enclosure.unwrap_or(room),
                room,
                enclosure.is_some() && item["fontRole"] != "square",
                contour,
                &input["glyphMetrics"][index],
            )
        });
        let mut lettering = Lettering {
            index,
            text,
            shape,
            room,
            frame,
            limit,
            dialogue,
            style,
            visible,
            compact,
            english: english_auto,
            hyphenation: hyphenation(&input["language"]),
            caption: false,
            bounds,
            joins: if let Some(gaps) = item["joins"].as_array() {
                gaps.iter()
                    .filter_map(|gap| gap.as_u64())
                    .map(|gap| gap as usize)
                    .collect()
            } else if input["language"] == "vi"
                && (item["style"]["mangaVi"] == true || is_caption(item))
            {
                lilyzono_pipeline::lettering::compound_gaps(text)
            } else {
                Vec::new()
            },
        };
        let caption = if is_caption(item) || is_note(item) {
            place_caption(entries, index, &lettering, w, h)
        } else {
            None
        };
        lettering.caption = caption.is_some();
        let mut placed = caption.or_else(|| lettering.fit(frame, limit, shape));
        // Give automatic Vietnamese dialogue breathing room instead of always
        // filling the balloon with the largest possible capitals. Do not
        // shrink small captions or override explicit font sizes or hard breaks.
        if item["style"]["mangaVi"] == true
            && shape == "balloon"
            && lettering.style.size.is_none()
            && !text.contains('\n')
            && let (Some(base), Some(bounds)) = (placed.as_ref(), lettering.bounds.as_ref())
            && base.size >= 13
            && base.rows.len() >= 3
        {
            let style = &lettering.style;
            let size = (f64::from(base.size) * 0.86).round().max(12.0) as u32;
            let height = frame.height() * 0.84;
            let extra = frame.height() > 1.55 * frame.width()
                && text.split_whitespace().count() >= 2 * base.rows.len();
            let preferred = base.rows.len() + usize::from(extra);
            let words: Vec<_> = text.split_whitespace().collect();
            let wrap = |n, joins: &[usize]| {
                balloon_lines(
                    &words,
                    size,
                    index,
                    height,
                    style,
                    (bounds, frame),
                    n,
                    joins,
                )
            };
            let joins = &lettering.joins;
            if let Some(rows) = wrap(preferred, joins)
                .or_else(|| wrap(base.rows.len(), joins))
                .or_else(|| wrap(preferred, &[]))
                .or_else(|| wrap(base.rows.len(), &[]))
                && bounds.fits(
                    frame,
                    &rows,
                    size,
                    style.leading,
                    style.stroke.unwrap_or(0.0),
                    style.align,
                    |s| advance(s, size, index),
                )
            {
                placed = Some(Placed {
                    frame,
                    size,
                    rows,
                    hyphenated: false,
                });
            }
        }
        let saved_fit = if english_auto && balloon {
            let pad = (saved_room.width().min(saved_room.height()) * 0.12)
                .floor()
                .max(2.0);
            let frame = saved_room.inset(pad, pad);
            fit(
                text,
                [frame.width(), frame.height() * 0.84],
                legacy_limit,
                item["shape"].as_str().unwrap_or("block"),
                index,
                &lettering.style,
                true,
                lettering.bounds.as_ref().map(|bounds| (bounds, frame)),
                &[],
            )
            .map(|(size, rows)| Placed {
                frame,
                size,
                rows,
                hyphenated: false,
            })
        } else {
            None
        };
        let size = placed
            .iter()
            .chain(&saved_fit)
            .map(|fit| fit.size)
            .max()
            .unwrap_or(0);
        if size > 0 && visible && dialogue && !lettering.caption && lettering.style.size.is_none() {
            sizes.push(size);
        }
        letterings.push((lettering, placed, saved_fit));
    }
    sizes.sort_unstable();
    let page_size = sizes.get(sizes.len() / 2).copied().unwrap_or(0);
    let cap = f64::from(page_size) * 1.1;
    let mut positions = Vec::new();
    let mut layers = Vec::new();
    let mut rooms = shares.to_vec();
    for (lettering, original, saved_fit) in letterings {
        let fit = if lettering.english && !lettering.caption {
            let target = if uniform {
                page_size
            } else {
                original.as_ref().map_or(0, |fit| fit.size)
            };
            let fit = lettering.fit_english(original, target);
            if saved_fit.as_ref().is_some_and(|saved| {
                fit.as_ref().is_none_or(|new| {
                    saved.size > new.size
                        || (new.hyphenated && f64::from(new.size) < f64::from(saved.size) * 1.10)
                })
            }) {
                saved_fit
            } else {
                fit
            }
        } else if !english
            && uniform
            && lettering.dialogue
            && !lettering.caption
            && lettering.style.size.is_none()
            && cap > 0.0
            && original
                .as_ref()
                .is_some_and(|fit| f64::from(fit.size) > cap)
        {
            lettering
                .fit(lettering.frame, cap, lettering.shape)
                .or(original)
        } else {
            original
        };
        let Lettering {
            index,
            dialogue,
            visible,
            caption,
            style,
            ..
        } = lettering;
        let Some(Placed {
            frame, size, rows, ..
        }) = fit
        else {
            if visible {
                overflow.push(index + 1);
            }
            continue;
        };
        if caption && entries[index]["roomEdited"] != true {
            rooms[index] = Some(frame);
        }
        let [dx, dy] = moved[index].map_or([0.0; 2], |home| home.shift);
        let (left, top) = (frame.left + dx, frame.top + dy);
        let (width, height) = (frame.width(), frame.height());
        let leading = size as f64 * style.leading;
        let entry = &entries[index];
        let entry_style = &entry["style"];
        let mut outline = OutlineInput {
            kind: entry["kind"].as_str().unwrap_or_default(),
            display: entry_style["displayLettering"] == true,
            effect: entry["outlinedEffect"] == true || entry["fontRole"] == "sfx",
            outside: outside[index],
            on_artwork: entry["onArtwork"] == true,
            balloon: rect(&entry["balloon"])
                .map(|r| Area::new(r.left * w, r.top * h, r.right * w, r.bottom * h)),
            edited: None,
            align: style.align,
            size: f64::from(size),
            fill: style.fill,
            stroke: style.stroke,
            stroke_fill: (!entry_style["strokeFill"].is_null()).then_some(style.stroke_fill),
        };
        let row_widths =
            if entry_style["mangaVi"] == true && style.align == "center" && rows.len() > 1 {
                lettering.bounds.as_ref().and_then(|bounds| {
                    bounds.centered_widths(
                        frame,
                        rows.len(),
                        size,
                        style.leading,
                        outline.width().unwrap_or(0.0),
                    )
                })
            } else {
                None
            };
        // Vietnamese phrase balancing must stay within the same ink bands as
        // the fitted text, including contour notches, padding and glyph overhang.
        let rectangular = input["balloonContours"][index].is_null()
            && entries[index]["balloon"].is_null()
            && entries[index]["polygon"].is_null();
        let plain_shape =
            entries[index]["shape"].is_null() || entries[index]["shape"].as_str() == Some("block");
        let rows = if entry_style["mangaVi"] == true
            && entry_style["vertical"] != true
            && !entry_style["curve"].as_f64().is_some_and(|v| v != 0.0)
            && !entry_style["rotate"].as_f64().is_some_and(|v| v != 0.0)
            && style.align == "center"
            && (row_widths.is_some() || rectangular)
            && plain_shape
            && rows.len() > 1
        {
            lilyzono_pipeline::lettering::balance_manga_vi(
                entries[index]["translation"].as_str().unwrap_or(""),
                &rows,
                |line| advance(line, size, index),
                width,
                row_widths.as_deref(),
            )
        } else {
            rows
        };
        let text_height = rows.len() as f64 * leading;
        if entry["roomEdited"] == true && outline.balloon.is_some() {
            let widest = rows
                .iter()
                .map(|row| advance(row, size, index))
                .fold(0.0, f64::max);
            outline.edited = Some((
                Area::new(left, top, left + width, top + height),
                widest,
                text_height,
            ));
        }
        let stroke = outline.width();
        let stroke_fill = outline.colour();
        let center = top + (height - text_height + leading) / 2.0;
        let x = match style.align {
            "left" => left,
            "right" => left + width,
            _ => left + width / 2.0,
        };
        if layered {
            let y = center - leading / 2.0;
            let mut layer = json!({
                "name": format!("Vùng {}", index + 1), "visible": visible,
                "top": y.floor(), "left": left.floor(), "right": (left + width).ceil(),
                "bottom": (y + text_height).ceil(),
                "text": {
                    "text": rows.join("\n"), "shapeType": "box",
                    "boxBounds": [0.0, 0.0, text_height, width],
                    "transform": [1.0, 0.0, 0.0, 1.0, left, y],
                    "style": {
                        "font": {"name": super::font_profile::postscript(style.font)},
                        "fontSize": size, "leading": leading,
                        "fauxBold": style.bold, "fauxItalic": style.italic,
                        "fillColor": {"r": style.fill[0], "g": style.fill[1], "b": style.fill[2]}
                    },
                    "paragraphStyle": {"justification": style.align}
                }
            });
            if let Some(stroke) = stroke {
                layer["effects"] = json!({"stroke": [{
                    "enabled": true, "position": "center", "fillType": "color",
                    "blendMode": "normal", "opacity": 1,
                    "size": {"units": "Pixels", "value": stroke},
                    "color": {"r": stroke_fill[0], "g": stroke_fill[1], "b": stroke_fill[2]}
                }]});
            }
            layers.push(layer);
        }
        let mut position = json!({
            "index": index, "dialogue": dialogue, "size": size, "lines": rows, "leading": leading,
            "box": {"left": left, "top": top, "width": width, "height": height},
            "x": x, "y": center, "stroke": stroke, "font": style.font, "align": style.align,
            "visible": visible, "fill": style.fill, "strokeFill": stroke_fill,
            "bold": style.bold, "italic": style.italic
        });
        if let Some(widths) = row_widths {
            position["rowWidths"] = json!(widths);
        }
        positions.push(position);
    }
    let rooms: Vec<_> = rooms
        .iter()
        .map(|share| {
            share.map(|r| json!({
        "left": r.left / w, "top": r.top / h, "right": r.right / w, "bottom": r.bottom / h,
    }))
        })
        .collect();
    Some(json!({"positions":positions,"layers":layers,"overflow":overflow,"dialogueRooms":rooms}))
}

pub fn compound_gaps_json(input: &Value) -> Option<Value> {
    let text = input["text"].as_str()?;
    Some(json!(lilyzono_pipeline::lettering::compound_gaps(text)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 60-pixel column printed straight on the artwork of a 1000 x 1000 page.
    fn caption() -> Value {
        json!({
            "kind": "dialogue", "ja": "聖騎士スキル", "translation": "KỸ NĂNG THÁNH KỴ SĨ",
            "source": {"left": 0.5, "top": 0.2, "right": 0.56, "bottom": 0.56},
            "room": {"left": 0.5, "top": 0.2, "right": 0.56, "bottom": 0.56},
            "style": {"displayLettering": true, "leading": 1.19}
        })
    }

    fn run(entries: &[Value]) -> Value {
        layout(&json!({
            "width": 1000, "height": 1000, "language": "vi", "font": "Arial", "entries": entries
        }))
        .unwrap()
    }

    fn center(position: &Value) -> (f64, f64) {
        let at = |key: &str| position["box"][key].as_f64().unwrap();
        (
            at("left") + at("width") / 2.0,
            at("top") + at("height") / 2.0,
        )
    }

    #[test]
    fn caption_is_as_large_as_the_print_and_stays_over_it() {
        let result = run(&[caption()]);
        let position = &result["positions"][0];
        assert_eq!(position["size"], 75);
        let (x, y) = center(position);
        assert!((x - 530.0).abs() <= 1.0 && (y - 380.0).abs() <= 1.0);
        // The box shown in the editor is the one the text was set in.
        let room = &result["dialogueRooms"][0];
        let left = position["box"]["left"].as_f64().unwrap();
        assert!((room["left"].as_f64().unwrap() * 1000.0 - left).abs() < 1e-9);
    }

    /// The same in English, which other languages than Vietnamese are lettered like.
    fn in_english(mut entry: Value, width: u32, height: u32, text: &str) -> Value {
        entry["translation"] = json!(text);
        entry["style"].as_object_mut().unwrap().remove("mangaVi");
        let result = layout(&json!({
            "width": width, "height": height, "language": "en", "font": "Arial", "entries": [entry]
        }));
        result.unwrap()["positions"][0].clone()
    }

    #[test]
    fn english_on_the_picture_is_as_large_as_the_print_too() {
        // In the printed column the title was set at 16 and the note at 6.
        let title = in_english(caption(), 1000, 1000, "HOLY KNIGHT SKILL");
        assert_eq!(title["size"], 75);
        let (x, y) = center(&title);
        assert!((x - 530.0).abs() <= 1.0 && (y - 380.0).abs() <= 1.0);
        let text = "It is a little embarrassing…";
        let aside = in_english(note(json!(18.0)), 800, 1100, text);
        let size = aside["size"].as_f64().unwrap();
        assert!((14.0..=18.0).contains(&size), "{size}");
        assert!((center(&aside).0 - 664.0).abs() <= 1.0);
        assert!(aside["stroke"].as_f64().unwrap() >= 2.0);
    }

    #[test]
    fn moving_the_caption_keeps_its_size() {
        let first = run(&[caption()]);
        let mut moved = caption();
        let room = &first["dialogueRooms"][0];
        let by = |key: &str, d: f64| room[key].as_f64().unwrap() + d;
        moved["room"] = json!({"left": by("left", -0.1), "right": by("right", -0.1),
            "top": by("top", 0.2), "bottom": by("bottom", 0.2)});
        moved["roomEdited"] = json!(true);
        let second = run(&[moved]);
        assert_eq!(
            second["positions"][0]["size"],
            first["positions"][0]["size"]
        );
        assert_eq!(
            second["positions"][0]["lines"],
            first["positions"][0]["lines"]
        );
        let (x, y) = center(&second["positions"][0]);
        assert!((x - 430.0).abs() <= 2.0 && (y - 580.0).abs() <= 2.0);
    }

    /// A thought in two columns of 18 px characters beside a face, on a page
    /// of 800 x 1100 pixels, without its Japanese text.
    fn note(printed: Value) -> Value {
        json!({
            "kind": "dialogue", "ja": "", "printed": printed,
            "translation": "Bình thường cũng hơi ngại mà…",
            "source": {"left": 0.8, "top": 0.4, "right": 0.86, "bottom": 0.58},
            "room": {"left": 0.8, "top": 0.4, "right": 0.86, "bottom": 0.58},
            "style": {"mangaVi": true, "leading": 1.31}
        })
    }

    fn run_page(entry: Value) -> Value {
        layout(&json!({
            "width": 800, "height": 1100, "language": "vi", "font": "Arial", "entries": [entry]
        }))
        .unwrap()["positions"][0]
            .clone()
    }

    #[test]
    fn a_note_on_the_picture_stays_small_beside_the_print() {
        let position = run_page(note(json!(18.0)));
        let size = position["size"].as_f64().unwrap();
        assert!((14.0..=18.0).contains(&size), "{size}");
        let (x, _) = center(&position);
        assert!((x - 664.0).abs() <= 1.0, "{x}");
        // Six characters of print is as far as it spreads, and it is no column of words.
        let side = |key: &str| position["box"][key].as_f64().unwrap();
        assert!(side("width") <= 6.0 * 18.0 + 1.0);
        assert!(side("height") <= side("width"));
    }

    #[test]
    fn vietnamese_lines_are_as_close_as_their_marks_allow() {
        let spacing = |language: &str, leading: Value| {
            let mut entry = in_balloon([0.0; 2], 0.2, false);
            entry["style"]["leading"] = leading;
            let result = layout(&json!({
                "width": 1000, "height": 1000, "language": language, "font": "Arial",
                "entries": [entry],
                "glyphMetrics": [{"above": 0.57, "below": 0.5, "side": 0.0, "pitch": 1.08}]
            }));
            let position = &result.unwrap()["positions"][0];
            position["leading"].as_f64().unwrap() / position["size"].as_f64().unwrap()
        };
        assert!((spacing("vi", Value::Null) - 1.08).abs() < 1e-9);
        // What the user chose stays, and so do other languages.
        assert!((spacing("vi", json!(1.5)) - 1.5).abs() < 1e-9);
        assert!((spacing("en", Value::Null) - 1.19).abs() < 1e-9);
    }

    /// Dialogue without a balloon can be longer than a caption ever is.
    #[test]
    fn a_long_note_keeps_a_readable_size() {
        let mut long = note(json!(18.0));
        let area = json!({"left": 0.8, "top": 0.4, "right": 0.8575, "bottom": 0.7364});
        long["source"] = area.clone();
        long["room"] = area;
        long["translation"] = json!(
            "Mình đã đợi ở đây từ sáng sớm mà chẳng thấy ai đến cả, chắc là mọi người lại quên \
             mất buổi hẹn hôm nay rồi, thôi thì mình về trước vậy nhé."
        );
        let position = run_page(long);
        let size = position["size"].as_f64().unwrap();
        assert!(size >= 13.0, "{size}");
    }

    #[test]
    fn text_on_the_picture_is_outlined_unless_the_user_chose() {
        let position = run_page(note(json!(18.0)));
        assert!(position["stroke"].as_f64().unwrap() >= 2.0);
        assert_eq!(position["strokeFill"], json!([255, 255, 255]));
        let mut plain = note(json!(18.0));
        plain["style"]["stroke"] = json!(0);
        plain["style"]["fill"] = json!([255, 255, 255]);
        let position = run_page(plain);
        assert!(position["stroke"].is_null());
        assert_eq!(position["fill"], json!([255, 255, 255]));
        let mut balloon = note(Value::Null);
        balloon["balloon"] = json!({"left": 0.75, "top": 0.35, "right": 0.91, "bottom": 0.63});
        assert!(run_page(balloon.clone())["stroke"].is_null());
        balloon["roomEdited"] = json!(true);
        balloon["room"] = json!({"left": 0.1, "top": 0.2, "right": 0.3, "bottom": 0.48});
        assert!(run_page(balloon)["stroke"].as_f64().unwrap() >= 3.0);
    }

    /// A line in an oval balloon of 200 x 200 pixels, its box `by` off and `width` wide.
    fn in_balloon(by: [f64; 2], width: f64, edited: bool) -> Value {
        json!({
            "kind": "dialogue", "ja": "終電だ。まだ間に合う。", "translation": "Chuyến cuối. Vẫn còn kịp.",
            "source": {"left": 0.25, "top": 0.25, "right": 0.35, "bottom": 0.35},
            "balloon": {"left": 0.2, "top": 0.2, "right": 0.4, "bottom": 0.4},
            "room": {"left": 0.3 - width / 2.0 + by[0], "right": 0.3 + width / 2.0 + by[0],
                "top": 0.2 + by[1], "bottom": 0.4 + by[1]},
            "roomEdited": edited, "style": {"mangaVi": true}
        })
    }

    #[test]
    fn a_partial_drag_outlines_only_text_that_reaches_the_artwork() {
        for offset in [[0.09, 0.0], [-0.09, 0.0], [0.0, 0.09], [0.0, -0.09]] {
            let line = in_balloon(offset, 0.2, true);
            assert!(!left_balloon(&line, false));
            let position = &run(&[line])["positions"][0];
            assert!(position["stroke"].as_f64().unwrap() >= 3.0, "{offset:?}");
        }
        let small = in_balloon([0.003, 0.0], 0.2, true);
        assert!(run(&[small])["positions"][0]["stroke"].is_null());
    }

    #[test]
    fn a_moved_balloon_box_keeps_its_size_and_lines() {
        let first = run(&[in_balloon([0.0; 2], 0.2, false)]);
        let home = &first["positions"][0];
        assert!(home["size"].as_u64().unwrap() > 12);
        for by in [
            [0.003, 0.0],
            [-0.05, 0.04],
            [0.09, 0.09],
            [0.11, 0.0],
            [0.4, 0.5],
        ] {
            let result = run(&[in_balloon(by, 0.2, true)]);
            let position = &result["positions"][0];
            assert_eq!(position["size"], home["size"], "{by:?}");
            assert_eq!(position["lines"], home["lines"], "{by:?}");
            let ((x, y), (hx, hy)) = (center(position), center(home));
            assert!((x - hx - by[0] * 1000.0).abs() < 1e-6, "{by:?}");
            assert!((y - hy - by[1] * 1000.0).abs() < 1e-6, "{by:?}");
            // The box stays where the user put it.
            assert!(result["dialogueRooms"][0].is_null());
        }
    }

    #[test]
    fn a_resized_balloon_box_is_not_shrunk_by_the_edge() {
        let size = |by, width| size_of(&run(&[in_balloon(by, width, true)]), 0);
        let narrow = size([0.0; 2], 0.12);
        assert!(narrow > 0 && narrow < size([0.0; 2], 0.2));
        for by in [[0.08, 0.0], [0.09, 0.05], [0.15, 0.0]] {
            assert!(size(by, 0.12) >= narrow, "{by:?}");
        }
        // Outside the balloon a larger box still gives larger text.
        assert!(size([0.4, 0.4], 0.35) > size([0.4, 0.4], 0.2));
    }

    #[test]
    fn captions_in_one_panel_share_the_smaller_size() {
        let mut large = caption();
        large["source"] = json!({"left": 0.1, "top": 0.1, "right": 0.2, "bottom": 0.7});
        large["room"] = large["source"].clone();
        assert_eq!(run(&[large.clone()])["positions"][0]["size"], 125);
        let both = run(&[large.clone(), caption()]);
        assert_eq!(both["positions"][0]["size"], 75);
        assert_eq!(both["positions"][1]["size"], 75);
        // An empty line and a caption in another panel do not count.
        let mut empty = caption();
        empty["translation"] = json!("");
        assert_eq!(run(&[large.clone(), empty])["positions"][0]["size"], 125);
        large["panel"] = json!({"left": 0.0, "top": 0.0, "right": 0.45, "bottom": 1.0});
        assert_eq!(run(&[large, caption()])["positions"][0]["size"], 125);
    }

    #[test]
    fn only_drawn_neighbours_take_room() {
        let mut other = caption();
        other["source"] = json!({"left": 0.6, "top": 0.2, "right": 0.66, "bottom": 0.56});
        other["room"] = other["source"].clone();
        let both = run(&[caption(), other.clone()]);
        let edge = |i: usize, far: bool| {
            let area = &both["positions"][i]["box"];
            area["left"].as_f64().unwrap()
                + if far {
                    area["width"].as_f64().unwrap()
                } else {
                    0.0
                }
        };
        assert!(edge(0, true) <= edge(1, false));
        other["translation"] = json!("");
        let alone = run(&[caption(), other]);
        assert_eq!(
            alone["positions"][0]["box"],
            run(&[caption()])["positions"][0]["box"]
        );
    }

    #[test]
    fn balloons_manual_boxes_and_chosen_sizes_are_not_captions() {
        assert!(is_caption(&caption()));
        for (key, value) in [
            (
                "balloon",
                json!({"left": 0.4, "top": 0.1, "right": 0.7, "bottom": 0.6}),
            ),
            ("manual", json!(true)),
            ("kind", json!("free_text")),
            ("style", json!({"displayLettering": true, "size": 20})),
            ("style", json!({"mangaVi": true})),
        ] {
            let mut item = caption();
            item[key] = value;
            assert!(!is_caption(&item), "{key}");
        }
    }
}
