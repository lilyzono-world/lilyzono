//! ISO/IEC 18004 Version 1..22 Level-L QR code matrix encoder.

pub struct QrMatrix {
    pub size: usize,
    /// Row-major `size * size` grid (`true` = dark module).
    pub modules: Vec<bool>,
}

struct VersionSpec {
    ec_per_block: usize,
    blocks: &'static [(usize, usize)],
}

const VERSION_L_SPECS: &[VersionSpec] = &[
    VersionSpec {
        ec_per_block: 7,
        blocks: &[(1, 19)],
    },
    VersionSpec {
        ec_per_block: 10,
        blocks: &[(1, 34)],
    },
    VersionSpec {
        ec_per_block: 15,
        blocks: &[(1, 55)],
    },
    VersionSpec {
        ec_per_block: 20,
        blocks: &[(1, 80)],
    },
    VersionSpec {
        ec_per_block: 26,
        blocks: &[(1, 108)],
    },
    VersionSpec {
        ec_per_block: 18,
        blocks: &[(2, 68)],
    },
    VersionSpec {
        ec_per_block: 20,
        blocks: &[(2, 78)],
    },
    VersionSpec {
        ec_per_block: 24,
        blocks: &[(2, 97)],
    },
    VersionSpec {
        ec_per_block: 30,
        blocks: &[(2, 116)],
    },
    VersionSpec {
        ec_per_block: 18,
        blocks: &[(2, 68), (2, 69)],
    },
    VersionSpec {
        ec_per_block: 20,
        blocks: &[(4, 81)],
    },
    VersionSpec {
        ec_per_block: 24,
        blocks: &[(2, 92), (2, 93)],
    },
    VersionSpec {
        ec_per_block: 26,
        blocks: &[(4, 107)],
    },
    VersionSpec {
        ec_per_block: 30,
        blocks: &[(3, 115), (1, 116)],
    },
    VersionSpec {
        ec_per_block: 22,
        blocks: &[(5, 87), (1, 88)],
    },
    VersionSpec {
        ec_per_block: 24,
        blocks: &[(5, 98), (1, 99)],
    },
    VersionSpec {
        ec_per_block: 28,
        blocks: &[(1, 107), (5, 108)],
    },
    VersionSpec {
        ec_per_block: 30,
        blocks: &[(5, 120), (1, 121)],
    },
    VersionSpec {
        ec_per_block: 28,
        blocks: &[(3, 113), (4, 114)],
    },
    VersionSpec {
        ec_per_block: 28,
        blocks: &[(3, 107), (5, 108)],
    },
    VersionSpec {
        ec_per_block: 28,
        blocks: &[(4, 116), (4, 117)],
    },
    VersionSpec {
        ec_per_block: 28,
        blocks: &[(2, 111), (7, 112)],
    },
];

const ALIGNMENT_COORDS: &[&[usize]] = &[
    &[],
    &[6, 18],
    &[6, 22],
    &[6, 26],
    &[6, 30],
    &[6, 34],
    &[6, 22, 38],
    &[6, 24, 42],
    &[6, 26, 46],
    &[6, 28, 50],
    &[6, 30, 54],
    &[6, 32, 58],
    &[6, 34, 62],
    &[6, 26, 46, 66],
    &[6, 26, 48, 70],
    &[6, 26, 50, 74],
    &[6, 30, 54, 78],
    &[6, 30, 56, 82],
    &[6, 30, 58, 86],
    &[6, 34, 62, 90],
    &[6, 28, 50, 72, 94],
    &[6, 26, 50, 74, 98],
];

struct GfTables {
    exp: [u8; 512],
    log: [u8; 256],
}

const GF_TABLES: GfTables = {
    let mut exp = [0u8; 512];
    let mut log = [0u8; 256];
    let mut x: u16 = 1;
    let mut i = 0usize;
    while i < 255 {
        exp[i] = x as u8;
        exp[i + 255] = x as u8;
        log[x as usize] = i as u8;
        x <<= 1;
        if (x & 0x100) != 0 {
            x ^= 0x11d;
        }
        i += 1;
    }
    GfTables { exp, log }
};

#[inline]
fn gf_mul(a: u8, b: u8) -> u8 {
    if a == 0 || b == 0 {
        0
    } else {
        GF_TABLES.exp[GF_TABLES.log[a as usize] as usize + GF_TABLES.log[b as usize] as usize]
    }
}

fn rs_generator_poly(degree: usize) -> Vec<u8> {
    let mut poly = vec![1u8];
    for &factor in GF_TABLES.exp.iter().take(degree) {
        let mut next = vec![0u8; poly.len() + 1];
        for (j, &p) in poly.iter().enumerate() {
            next[j] ^= p;
            next[j + 1] ^= gf_mul(p, factor);
        }
        poly = next;
    }
    poly
}

fn rs_compute_ec(data: &[u8], ec_count: usize) -> Vec<u8> {
    let generator = rs_generator_poly(ec_count);
    let mut buf = vec![0u8; data.len() + ec_count];
    buf[..data.len()].copy_from_slice(data);
    for i in 0..data.len() {
        let factor = buf[i];
        if factor == 0 {
            continue;
        }
        for (j, &g) in generator.iter().enumerate() {
            buf[i + j] ^= gf_mul(g, factor);
        }
    }
    buf[data.len()..].to_vec()
}

fn format_bits(mask: usize) -> u32 {
    let data = (1u32 << 3) | (mask as u32);
    let mut rem = data << 10;
    for i in (0..=4).rev() {
        if (rem & (1 << (i + 10))) != 0 {
            rem ^= 0x537 << i;
        }
    }
    ((data << 10) | rem) ^ 0x5412
}

fn version_bits(version: usize) -> u32 {
    let v = version as u32;
    let mut rem = v << 12;
    for i in (0..=5).rev() {
        if (rem & (1 << (i + 12))) != 0 {
            rem ^= 0x1f25 << i;
        }
    }
    (v << 12) | rem
}

fn place_finder(modules: &mut [bool], reserved: &mut [bool], size: usize, row: isize, col: isize) {
    for dy in -1isize..=7 {
        let r = row + dy;
        if r < 0 || r >= size as isize {
            continue;
        }
        for dx in -1isize..=7 {
            let c = col + dx;
            if c < 0 || c >= size as isize {
                continue;
            }
            let in_box = (0..=6).contains(&dy) && (0..=6).contains(&dx);
            let on_border = dy == 0 || dy == 6 || dx == 0 || dx == 6;
            let in_center = (2..=4).contains(&dy) && (2..=4).contains(&dx);
            let idx = (r as usize) * size + (c as usize);
            modules[idx] = in_box && (on_border || in_center);
            reserved[idx] = true;
        }
    }
}

fn place_alignment(
    modules: &mut [bool],
    reserved: &mut [bool],
    size: usize,
    r_center: usize,
    c_center: usize,
) {
    for dy in -2isize..=2 {
        for dx in -2isize..=2 {
            let r = (r_center as isize + dy) as usize;
            let c = (c_center as isize + dx) as usize;
            if reserved[r * size + c] {
                return;
            }
        }
    }
    for dy in -2isize..=2 {
        for dx in -2isize..=2 {
            let r = (r_center as isize + dy) as usize;
            let c = (c_center as isize + dx) as usize;
            let dark = dy.abs().max(dx.abs()) != 1;
            modules[r * size + c] = dark;
            reserved[r * size + c] = true;
        }
    }
}

#[inline]
fn mask_bit(mask: usize, r: usize, c: usize) -> bool {
    match mask {
        0 => (r + c).is_multiple_of(2),
        1 => r.is_multiple_of(2),
        2 => c.is_multiple_of(3),
        3 => (r + c).is_multiple_of(3),
        4 => ((r / 2) + (c / 3)).is_multiple_of(2),
        5 => ((r * c) % 2) + ((r * c) % 3) == 0,
        6 => (((r * c) % 2) + ((r * c) % 3)).is_multiple_of(2),
        _ => (((r + c) % 2) + ((r * c) % 3)).is_multiple_of(2),
    }
}

fn evaluate_penalty(modules: &[bool], n: usize) -> i64 {
    let mut penalty = 0i64;

    // Rule 1: adjacent modules in row/column
    for i in 0..n {
        let mut run_row = 1i64;
        let mut run_col = 1i64;
        for j in 1..n {
            if modules[i * n + j] == modules[i * n + (j - 1)] {
                run_row += 1;
            } else {
                if run_row >= 5 {
                    penalty += run_row - 2;
                }
                run_row = 1;
            }
            if modules[j * n + i] == modules[(j - 1) * n + i] {
                run_col += 1;
            } else {
                if run_col >= 5 {
                    penalty += run_col - 2;
                }
                run_col = 1;
            }
        }
        if run_row >= 5 {
            penalty += run_row - 2;
        }
        if run_col >= 5 {
            penalty += run_col - 2;
        }
    }

    // Rule 2: 2x2 blocks
    for r in 0..(n - 1) {
        for c in 0..(n - 1) {
            let v = modules[r * n + c];
            if modules[r * n + c + 1] == v
                && modules[(r + 1) * n + c] == v
                && modules[(r + 1) * n + c + 1] == v
            {
                penalty += 3;
            }
        }
    }

    // Rule 4: dark ratio deviation (matches JS rules 1, 2, 4 only)
    let dark = modules.iter().filter(|&&m| m).count();
    let pct = ((dark * 100) as f64) / ((n * n) as f64);
    penalty += (((pct - 50.0).abs() / 5.0).floor() as i64) * 10;
    penalty
}

/// Encodes UTF-8 bytes into a Version 1..22 Level-L QR code matrix, returning `None` if empty or too large.
pub fn encode_qr_matrix(bytes: &[u8]) -> Option<QrMatrix> {
    if bytes.is_empty() {
        return None;
    }

    let mut version = 0usize;
    let mut total_data_bytes = 0usize;
    for (idx, spec) in VERSION_L_SPECS.iter().enumerate() {
        let v = idx + 1;
        let capacity: usize = spec.blocks.iter().map(|&(c, s)| c * s).sum();
        let header_bits = 4 + if v <= 9 { 8 } else { 16 };
        if (header_bits + bytes.len() * 8).div_ceil(8) <= capacity {
            version = v;
            total_data_bytes = capacity;
            break;
        }
    }
    if version == 0 {
        return None;
    }

    let mut bits = Vec::with_capacity(total_data_bytes * 8);
    let push_bits = |bits: &mut Vec<u8>, val: usize, len: usize| {
        for i in (0..len).rev() {
            bits.push(((val >> i) & 1) as u8);
        }
    };
    push_bits(&mut bits, 0b0100, 4);
    push_bits(&mut bits, bytes.len(), if version <= 9 { 8 } else { 16 });
    for &b in bytes {
        push_bits(&mut bits, b as usize, 8);
    }
    let max_data_bits = total_data_bytes * 8;
    let terminator = (max_data_bits - bits.len()).min(4);
    push_bits(&mut bits, 0, terminator);
    while !bits.len().is_multiple_of(8) {
        bits.push(0);
    }
    let pad_bytes = [0xecusize, 0x11usize];
    let mut p = 0usize;
    while bits.len() < max_data_bits {
        push_bits(&mut bits, pad_bytes[p % 2], 8);
        p += 1;
    }

    let mut data = vec![0u8; total_data_bytes];
    for i in 0..total_data_bytes {
        let mut v = 0u8;
        for b in 0..8 {
            v = (v << 1) | bits[i * 8 + b];
        }
        data[i] = v;
    }

    let spec = &VERSION_L_SPECS[version - 1];
    let mut data_blocks: Vec<&[u8]> = Vec::new();
    let mut ec_blocks: Vec<Vec<u8>> = Vec::new();
    let mut offset = 0usize;
    for &(count, len) in spec.blocks {
        for _ in 0..count {
            let slice = &data[offset..offset + len];
            offset += len;
            data_blocks.push(slice);
            ec_blocks.push(rs_compute_ec(slice, spec.ec_per_block));
        }
    }

    let max_data_len = data_blocks.iter().map(|b| b.len()).max().unwrap_or(0);
    let mut interleaved =
        Vec::with_capacity(total_data_bytes + ec_blocks.len() * spec.ec_per_block);
    for i in 0..max_data_len {
        for block in &data_blocks {
            if i < block.len() {
                interleaved.push(block[i]);
            }
        }
    }
    for i in 0..spec.ec_per_block {
        for block in &ec_blocks {
            if i < block.len() {
                interleaved.push(block[i]);
            }
        }
    }

    let mut stream_bits = Vec::with_capacity(interleaved.len() * 8);
    for byte_val in interleaved {
        for i in (0..8).rev() {
            stream_bits.push((byte_val >> i) & 1);
        }
    }

    let size = 17 + version * 4;
    let mut base_modules = vec![false; size * size];
    let mut reserved = vec![false; size * size];
    place_finder(&mut base_modules, &mut reserved, size, 0, 0);
    place_finder(
        &mut base_modules,
        &mut reserved,
        size,
        0,
        (size - 7) as isize,
    );
    place_finder(
        &mut base_modules,
        &mut reserved,
        size,
        (size - 7) as isize,
        0,
    );

    let coords = ALIGNMENT_COORDS[version - 1];
    for &r in coords {
        for &c in coords {
            place_alignment(&mut base_modules, &mut reserved, size, r, c);
        }
    }

    for i in 8..(size - 8) {
        let dark = i % 2 == 0;
        if !reserved[6 * size + i] {
            base_modules[6 * size + i] = dark;
            reserved[6 * size + i] = true;
        }
        if !reserved[i * size + 6] {
            base_modules[i * size + 6] = dark;
            reserved[i * size + 6] = true;
        }
    }

    base_modules[(size - 8) * size + 8] = true;
    reserved[(size - 8) * size + 8] = true;
    for i in 0..=8 {
        if i != 6 {
            reserved[8 * size + i] = true;
            reserved[i * size + 8] = true;
        }
    }
    for i in 0..8 {
        reserved[8 * size + (size - 1 - i)] = true;
    }
    for i in 0..7 {
        reserved[(size - 1 - i) * size + 8] = true;
    }

    if version >= 7 {
        let v_bits = version_bits(version);
        for i in 0..18usize {
            let bit = ((v_bits >> i) & 1) != 0;
            let a = size - 11 + (i % 3);
            let b = i / 3;
            base_modules[a * size + b] = bit;
            base_modules[b * size + a] = bit;
            reserved[a * size + b] = true;
            reserved[b * size + a] = true;
        }
    }

    let mut best_score = i64::MAX;
    let mut best_matrix = base_modules.clone();

    for mask in 0..8usize {
        let mut grid = base_modules.clone();
        let mut bit_idx = 0usize;
        let mut right = (size - 1) as isize;
        while right >= 1 {
            if right == 6 {
                right -= 1;
            }
            let r_col = right as usize;
            let upward = ((size - 1 - r_col) >> 1).is_multiple_of(2);
            for step in 0..size {
                let r = if upward { size - 1 - step } else { step };
                for c in [r_col, r_col - 1] {
                    if reserved[r * size + c] {
                        continue;
                    }
                    let bit = if bit_idx < stream_bits.len() {
                        let b = stream_bits[bit_idx] != 0;
                        bit_idx += 1;
                        b
                    } else {
                        false
                    };
                    grid[r * size + c] = bit != mask_bit(mask, r, c);
                }
            }
            right -= 2;
        }

        let fmt = format_bits(mask);
        for i in 0..15usize {
            let dark = ((fmt >> i) & 1) != 0;
            if i < 6 {
                grid[8 * size + i] = dark;
            } else if i < 8 {
                grid[8 * size + i + 1] = dark;
            } else if i == 8 {
                grid[7 * size + 8] = dark;
            } else {
                grid[(14 - i) * size + 8] = dark;
            }

            if i < 7 {
                grid[(size - 1 - i) * size + 8] = dark;
            } else {
                grid[8 * size + (size - 15 + i)] = dark;
            }
        }

        let score = evaluate_penalty(&grid, size);
        if score < best_score {
            best_score = score;
            best_matrix = grid;
        }
    }

    Some(QrMatrix {
        size,
        modules: best_matrix,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_iso_finder_patterns_and_guards_capacity() {
        assert!(encode_qr_matrix(b"").is_none());
        let qr = encode_qr_matrix(b"LZSYNC1:H4sIAAAAAAAA_SAMPLE_PAYLOAD").unwrap();
        assert!(qr.size >= 25 && (qr.size - 17).is_multiple_of(4));
        for (r0, c0) in [(0, 0), (0, qr.size - 7), (qr.size - 7, 0)] {
            assert!(qr.modules[r0 * qr.size + c0]);
            assert!(qr.modules[(r0 + 3) * qr.size + (c0 + 3)]);
            assert!(!qr.modules[(r0 + 1) * qr.size + (c0 + 1)]);
        }
        assert!(encode_qr_matrix(&vec![b'A'; 2500]).is_none());
    }
}
