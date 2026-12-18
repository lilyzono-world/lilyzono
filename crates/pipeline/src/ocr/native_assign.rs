use super::detection::Rect;

pub fn best_token_index(logits: &[f32]) -> usize {
    let Some(&first) = logits.first() else {
        return 0;
    };
    let mut best = (0, first);
    for (index, &logit) in logits.iter().enumerate().skip(1) {
        if logit > best.1 {
            best = (index, logit);
        }
    }
    best.0
}

pub fn token_log_confidence(logits: &[f32], best: usize) -> f64 {
    let Some(&best_val) = logits.get(best) else {
        return 0.0;
    };
    let best_f64 = f64::from(best_val);
    let mut total = 0.0_f64;
    for &value in logits {
        total += (f64::from(value) - best_f64).exp();
    }
    -total.ln()
}

pub struct TextBox {
    pub text: String,
    pub bounds: Rect,
}

pub fn is_japanese_char(ch: char) -> bool {
    matches!(
        ch,
        '\u{3040}'..='\u{30ff}'
            | '\u{31f0}'..='\u{31ff}'
            | '\u{3400}'..='\u{4dbf}'
            | '\u{4e00}'..='\u{9fff}'
            | '\u{f900}'..='\u{faff}'
            | '\u{ff66}'..='\u{ff9d}'
            | '\u{20000}'..='\u{323af}'
    )
}

pub fn reading_order(items: &mut [TextBox], rtl: bool) {
    items.sort_by(|a, b| a.bounds.top.total_cmp(&b.bounds.top));
    let mut index = 0;
    while index < items.len() {
        let first = items[index].bounds;
        let count = items[index + 1..]
            .iter()
            .take_while(|item| {
                let next = item.bounds;
                let overlap = first.bottom.min(next.bottom) - first.top.max(next.top);
                overlap > (first.bottom - first.top).min(next.bottom - next.top) * 0.45
            })
            .count();
        items[index..=index + count].sort_by(|a, b| {
            if rtl {
                b.bounds.right.total_cmp(&a.bounds.right)
            } else {
                a.bounds.left.total_cmp(&b.bounds.left)
            }
        });
        index += count + 1;
    }
}

pub enum NativeAssignResult {
    Native(Vec<TextBox>),
    Texts(Vec<String>),
}

pub fn assign_native_boxes(
    mut native: Vec<TextBox>,
    regions: &[Option<Rect>],
    rtl: bool,
) -> NativeAssignResult {
    reading_order(&mut native, rtl);
    if regions.is_empty() {
        return NativeAssignResult::Native(native);
    }
    let mut matches = vec![String::new(); regions.len()];
    for item in native {
        let best = regions
            .iter()
            .enumerate()
            .filter_map(|(index, region)| {
                let region = (*region)?;
                let overlap = region.overlap(item.bounds) / item.bounds.area();
                (overlap >= 0.55).then_some((index, overlap))
            })
            .max_by(|(_, a), (_, b)| a.total_cmp(b));
        if let Some((index, _)) = best {
            matches[index].push_str(&item.text);
        }
    }
    NativeAssignResult::Texts(matches)
}
