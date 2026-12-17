pub fn terms(instructions: &str) -> Vec<(&str, &str)> {
    let mut terms: Vec<_> = instructions
        .lines()
        .take(128)
        .filter_map(|line| {
            let (source, target) = line
                .split_once('→')
                .or_else(|| line.split_once("->"))
                .or_else(|| line.split_once('='))?;
            let pair = (source.trim(), target.trim());
            (!pair.0.is_empty() && !pair.1.is_empty()).then_some(pair)
        })
        .collect();
    terms.sort_by_key(|(source, _)| std::cmp::Reverse(source.len()));
    terms
}

pub fn segments<'a>(mut source: &'a str, terms: &[(&'a str, &'a str)]) -> Vec<(&'a str, bool)> {
    let mut result = Vec::new();
    while !source.is_empty() {
        let found = terms
            .iter()
            .enumerate()
            .filter_map(|(rank, &(word, replace))| Some((source.find(word)?, rank, word, replace)))
            .min_by_key(|&(start, rank, _, _)| (start, rank));
        if let Some((start, _, word, replacement)) = found {
            if !source[..start].trim().is_empty() {
                result.push((source[..start].trim(), false));
            }
            result.push((replacement, true));
            source = &source[start + word.len()..];
        } else {
            if !source.trim().is_empty() {
                result.push((source.trim(), false));
            }
            break;
        }
    }
    result
}
