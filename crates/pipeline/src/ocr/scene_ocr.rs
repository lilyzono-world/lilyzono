pub const SCENE_SIDE: usize = 224;
const MEAN: [f64; 3] = [0.485, 0.456, 0.406];
const STD: [f64; 3] = [0.229, 0.224, 0.225];

pub fn scene_best_token(
    raw: &[f32],
    used: &[bool],
    previous: usize,
    repeated: usize,
    cap: usize,
) -> (usize, f64) {
    if raw.len() <= 2 {
        return (2, 0.0);
    }
    let mut best = 2usize;
    let mut score = f64::from(raw[2]);
    for (i, &logit) in raw.iter().enumerate().skip(4) {
        if i == previous && repeated >= cap {
            continue;
        }
        let r = f64::from(logit);
        let value = if used.get(i).copied().unwrap_or(false) {
            if r < 0.0 { r * 1.2 } else { r / 1.2 }
        } else {
            r
        };
        if value > score {
            best = i;
            score = value;
        }
    }
    let best_logit = f64::from(raw[best]);
    let mut total = 0.0_f64;
    for &logit in raw {
        total += (f64::from(logit) - best_logit).exp();
    }
    (best, -total.ln())
}

pub fn scene_image_input_channels(rgba: &[u8], alpha: Option<&[u8]>, inverse: bool) -> Vec<f32> {
    let area = SCENE_SIDE * SCENE_SIDE;
    let mut channels = vec![0.0_f32; 3 * area];
    if rgba.len() < area * 4 {
        return channels;
    }
    for c in 0..3 {
        let mean = MEAN[c];
        let std = STD[c];
        for i in 0..area {
            let value = f64::from(rgba[4 * i + c]) / 255.0;
            let on_paper = if let Some(a) = alpha {
                let inner = if inverse { value } else { 1.0 - value };
                1.0 - inner * (f64::from(a[4 * i + 3]) / 255.0)
            } else if inverse {
                1.0 - value
            } else {
                value
            };
            channels[c * area + i] = ((on_paper - mean) / std) as f32;
        }
    }
    channels
}
