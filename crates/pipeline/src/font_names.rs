//! Font metadata (`name` table PostScript & family extraction) moved from
//! `frontend/local-typeset/preset-fonts.ts`.

use lilyzono_js_text::wtf16::js_trim_u16;

const NAME_TABLE_TAG: u32 = 0x6e61_6d65;
const MAX_NAME_BYTES: u64 = 128;
const MAX_FAMILY_UNITS: usize = 80;

/// WHATWG windows-1252 mapping for byte range `0x80..=0x9F`.
const WIN1252_HIGH: [u16; 32] = [
    0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039,
    0x0152, 0x008D, 0x017D, 0x008F, 0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014,
    0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x009D, 0x017E, 0x0178,
];

fn decode_windows_1252(bytes: &[u8]) -> Vec<u16> {
    bytes
        .iter()
        .map(|&b| {
            if (0x80..=0x9F).contains(&b) {
                WIN1252_HIGH[(b - 0x80) as usize]
            } else {
                u16::from(b)
            }
        })
        .collect()
}

fn decode_utf16be(bytes: &[u8]) -> Vec<u16> {
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let mut lead: Option<u16> = None;
    let (chunks, remainder) = bytes.as_chunks::<2>();
    let mut is_first_unit = true;
    for &chunk in chunks {
        let unit = u16::from_be_bytes(chunk);
        if is_first_unit {
            is_first_unit = false;
            if unit == 0xFEFF {
                continue;
            }
        }
        if let Some(hi) = lead {
            lead = None;
            if (0xDC00..=0xDFFF).contains(&unit) {
                out.push(hi);
                out.push(unit);
                continue;
            }
            out.push(0xFFFD);
        }
        if (0xD800..=0xDBFF).contains(&unit) {
            lead = Some(unit);
        } else if (0xDC00..=0xDFFF).contains(&unit) {
            out.push(0xFFFD);
        } else {
            out.push(unit);
        }
    }
    if lead.is_some() || !remainder.is_empty() {
        out.push(0xFFFD);
    }
    out
}

fn name_table_entry_inner(bytes: &[u8], target_name_id: u16) -> Option<Vec<u16>> {
    let get_u16 = |off: u64| -> Option<u16> {
        let start = usize::try_from(off).ok()?;
        let end = start.checked_add(2)?;
        let slice = bytes.get(start..end)?;
        Some(u16::from_be_bytes([slice[0], slice[1]]))
    };
    let get_u32 = |off: u64| -> Option<u32> {
        let start = usize::try_from(off).ok()?;
        let end = start.checked_add(4)?;
        let slice = bytes.get(start..end)?;
        Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
    };

    let len = u64::try_from(bytes.len()).ok()?;
    if len < 12 {
        return Some(Vec::new());
    }
    let table_count = u64::from(get_u16(4)?);
    for i in 0..table_count {
        let record = 12 + 16 * i;
        if record + 16 > len {
            break;
        }
        if get_u32(record)? != NAME_TABLE_TAG {
            continue;
        }
        let table = u64::from(get_u32(record + 8)?);
        let table_end = table + u64::from(get_u32(record + 12)?);
        if table + 6 > len || table_end > len {
            break;
        }
        let count = u64::from(get_u16(table + 2)?);
        let data_start = table + u64::from(get_u16(table + 4)?);
        for j in 0..count {
            let row = table + 6 + 12 * j;
            if row + 12 > data_start {
                break;
            }
            let platform = get_u16(row)?;
            if get_u16(row + 6)? != target_name_id || !matches!(platform, 0 | 1 | 3) {
                continue;
            }
            let size = u64::from(get_u16(row + 8)?);
            let offset = data_start + u64::from(get_u16(row + 10)?);
            if size == 0 || size > MAX_NAME_BYTES || offset + size > table_end {
                continue;
            }
            let start = usize::try_from(offset).ok()?;
            let end = usize::try_from(offset + size).ok()?;
            let raw = bytes.get(start..end)?;
            let mut decoded = if platform == 1 {
                decode_windows_1252(raw)
            } else {
                decode_utf16be(raw)
            };
            decoded.retain(|&u| u != 0 && u != 0x000D && u != 0x000A);
            let trimmed = js_trim_u16(&decoded);
            if !trimmed.is_empty() {
                return Some(trimmed.to_vec());
            }
        }
        break;
    }
    Some(Vec::new())
}

/// Reads the first usable `name` table entry matching `target_name_id` (platforms 0, 1, 3).
/// Out-of-bounds reads yield an empty Vec, matching JS `DataView` `RangeError` fallback.
pub fn name_table_entry(bytes: &[u8], target_name_id: u16) -> Vec<u16> {
    name_table_entry_inner(bytes, target_name_id).unwrap_or_default()
}

/// Reads `nameID = 6` (PostScript name) from `bytes`.
pub fn postscript_name(bytes: &[u8]) -> Vec<u16> {
    name_table_entry(bytes, 6)
}

fn ends_with_ascii_ignore_case(units: &[u16], suffix: &[u8]) -> bool {
    let Some(tail) = units.len().checked_sub(suffix.len()).map(|s| &units[s..]) else {
        return false;
    };
    tail.iter().zip(suffix).all(|(&u, &b)| {
        u16::from(b).eq(&u) || (b.is_ascii_alphabetic() && u == u16::from(b.to_ascii_uppercase()))
    })
}

fn strip_font_extension(filename: &[u16]) -> &[u16] {
    for ext in [
        b".woff2".as_slice(),
        b".woff".as_slice(),
        b".ttf".as_slice(),
        b".otf".as_slice(),
    ] {
        if ends_with_ascii_ignore_case(filename, ext) {
            return &filename[..filename.len() - ext.len()];
        }
    }
    filename
}

/// Resolves font family name from `nameID = 16` or `1`, falling back to a cleaned `filename`.
pub fn family_name_from_font(bytes: &[u8], filename: &[u16]) -> Vec<u16> {
    let raw = {
        let preferred = name_table_entry(bytes, 16);
        if preferred.is_empty() {
            name_table_entry(bytes, 1)
        } else {
            preferred
        }
    };
    if !raw.is_empty() {
        return raw[..raw.len().min(MAX_FAMILY_UNITS)].to_vec();
    }

    let stripped = strip_font_extension(filename);
    let mut collapsed = Vec::with_capacity(stripped.len());
    let mut in_sep = false;
    for &u in stripped {
        if u == u16::from(b'_') || u == u16::from(b'-') {
            if !in_sep {
                collapsed.push(u16::from(b' '));
                in_sep = true;
            }
        } else {
            collapsed.push(u);
            in_sep = false;
        }
    }
    let trimmed = js_trim_u16(&collapsed);
    if trimmed.is_empty() {
        "Custom Font".encode_utf16().collect()
    } else {
        trimmed[..trimmed.len().min(MAX_FAMILY_UNITS)].to_vec()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct NameRecordSpec<'a> {
        platform: u16,
        name_id: u16,
        payload: &'a [u8],
    }

    fn build_sfnt(tables: &[([u8; 4], Vec<u8>)]) -> Vec<u8> {
        let header_size = 12 + 16 * tables.len();
        let mut out = vec![0u8; header_size];
        out[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
        out[4..6].copy_from_slice(&(tables.len() as u16).to_be_bytes());
        let mut offset = header_size as u32;
        for (i, (tag, data)) in tables.iter().enumerate() {
            let rec = 12 + 16 * i;
            out[rec..rec + 4].copy_from_slice(tag);
            out[rec + 8..rec + 12].copy_from_slice(&offset.to_be_bytes());
            out[rec + 12..rec + 16].copy_from_slice(&(data.len() as u32).to_be_bytes());
            out.extend_from_slice(data);
            offset += data.len() as u32;
        }
        out
    }

    fn build_name_table(records: &[NameRecordSpec<'_>]) -> Vec<u8> {
        let data_start = 6 + 12 * records.len();
        let mut table = vec![0u8; data_start];
        table[2..4].copy_from_slice(&(records.len() as u16).to_be_bytes());
        table[4..6].copy_from_slice(&(data_start as u16).to_be_bytes());
        let mut str_off = 0usize;
        for (i, spec) in records.iter().enumerate() {
            let row = 6 + 12 * i;
            table[row..row + 2].copy_from_slice(&spec.platform.to_be_bytes());
            table[row + 6..row + 8].copy_from_slice(&spec.name_id.to_be_bytes());
            table[row + 8..row + 10].copy_from_slice(&(spec.payload.len() as u16).to_be_bytes());
            table[row + 10..row + 12].copy_from_slice(&(str_off as u16).to_be_bytes());
            table.extend_from_slice(spec.payload);
            str_off += spec.payload.len();
        }
        table
    }

    fn be_units(units: &[u16]) -> Vec<u8> {
        units.iter().flat_map(|u| u.to_be_bytes()).collect()
    }

    #[test]
    fn skips_platform_2_and_accepts_0_1_3() {
        let name_tbl = build_name_table(&[
            NameRecordSpec {
                platform: 2,
                name_id: 6,
                payload: b"SkipMe",
            },
            NameRecordSpec {
                platform: 1,
                name_id: 6,
                payload: b"MacPS",
            },
        ]);
        let sfnt = build_sfnt(&[(*b"name", name_tbl)]);
        assert_eq!(
            String::from_utf16(&postscript_name(&sfnt)).unwrap(),
            "MacPS"
        );

        let plat0 = build_sfnt(&[(
            *b"name",
            build_name_table(&[NameRecordSpec {
                platform: 0,
                name_id: 1,
                payload: &be_units(&[0x0055, 0x006E, 0x0069]),
            }]),
        )]);
        assert_eq!(
            String::from_utf16(&family_name_from_font(&plat0, &[])).unwrap(),
            "Uni"
        );

        let plat3 = build_sfnt(&[(
            *b"name",
            build_name_table(&[NameRecordSpec {
                platform: 3,
                name_id: 6,
                payload: &be_units(&[0x0057, 0x0069, 0x006E]),
            }]),
        )]);
        assert_eq!(String::from_utf16(&postscript_name(&plat3)).unwrap(), "Win");
    }

    #[test]
    fn enforces_size_and_table_end_bounds() {
        let ok_128 = vec![b'a'; 128];
        let bad_129 = vec![b'b'; 129];
        let tbl = build_name_table(&[
            NameRecordSpec {
                platform: 1,
                name_id: 1,
                payload: &[],
            },
            NameRecordSpec {
                platform: 1,
                name_id: 1,
                payload: &bad_129,
            },
            NameRecordSpec {
                platform: 1,
                name_id: 1,
                payload: &ok_128,
            },
        ]);
        let sfnt = build_sfnt(&[(*b"name", tbl)]);
        assert_eq!(name_table_entry(&sfnt, 1).len(), 128);

        // Shrink tableEnd in directory by 1 byte -> offset + size == tableEnd + 1 must skip!
        let exact = build_sfnt(&[(
            *b"name",
            build_name_table(&[NameRecordSpec {
                platform: 1,
                name_id: 6,
                payload: b"Exact",
            }]),
        )]);
        assert_eq!(
            String::from_utf16(&postscript_name(&exact)).unwrap(),
            "Exact"
        );
        let mut short_end = exact;
        let orig_len = u32::from_be_bytes(short_end[24..28].try_into().unwrap());
        short_end[24..28].copy_from_slice(&(orig_len - 1).to_be_bytes());
        assert!(postscript_name(&short_end).is_empty());

        // Out-of-bounds row read -> ""
        let mut oob = build_sfnt(&[(
            *b"name",
            build_name_table(&[NameRecordSpec {
                platform: 1,
                name_id: 6,
                payload: b"Hi",
            }]),
        )]);
        let table_off = u32::from_be_bytes(oob[20..24].try_into().unwrap()) as usize;
        // Lie about count = 5 while data_start looks huge so row+12 <= data_start passes until bytes end
        oob[table_off + 2..table_off + 4].copy_from_slice(&5u16.to_be_bytes());
        oob[table_off + 4..table_off + 6].copy_from_slice(&1000u16.to_be_bytes());
        assert!(postscript_name(&oob).is_empty());
    }

    #[test]
    fn decodes_utf16be_win1252_and_strips_controls() {
        let bom_and_surr = build_sfnt(&[(
            *b"name",
            build_name_table(&[NameRecordSpec {
                platform: 3,
                name_id: 1,
                // BOM FEFF + 'A' + high surrogate D800 + odd trailing byte 0x42
                payload: &[0xFE, 0xFF, 0x00, 0x41, 0xD8, 0x00, 0x42],
            }]),
        )]);
        assert_eq!(name_table_entry(&bom_and_surr, 1), vec![0x0041, 0xFFFD]);

        let w1252 = build_sfnt(&[(
            *b"name",
            build_name_table(&[NameRecordSpec {
                platform: 1,
                name_id: 1,
                payload: &[0xFE, 0xFF, 0x80, 0x81, 0x00, 0x0D, 0x0A, b'Z', 0xA0],
            }]),
        )]);
        assert_eq!(
            name_table_entry(&w1252, 1),
            vec![0x00FE, 0x00FF, 0x20AC, 0x0081, b'Z' as u16]
        );
    }

    #[test]
    fn prefers_name_id_16_and_handles_80_cut_and_filename_fallback() {
        let sfnt = build_sfnt(&[(
            *b"name",
            build_name_table(&[
                NameRecordSpec {
                    platform: 1,
                    name_id: 1,
                    payload: b"Legacy",
                },
                NameRecordSpec {
                    platform: 1,
                    name_id: 16,
                    payload: b"Preferred",
                },
            ]),
        )]);
        assert_eq!(
            String::from_utf16(&family_name_from_font(&sfnt, &[])).unwrap(),
            "Preferred"
        );

        // Platform 1 can hold up to 128 units -> 90 units gets sliced to 80
        let long_w1252 = vec![b'a'; 90];
        let cut_sfnt = build_sfnt(&[(
            *b"name",
            build_name_table(&[NameRecordSpec {
                platform: 1,
                name_id: 16,
                payload: &long_w1252,
            }]),
        )]);
        assert_eq!(family_name_from_font(&cut_sfnt, &[]).len(), 80);

        // Filename fallback: 79 'a's + surrogate pair -> slice(0, 80) splits pair at index 79
        let mut fname = vec![b'a' as u16; 79];
        fname.push(0xD83D);
        fname.push(0xDC4D);
        fname.extend(".ttf".encode_utf16());
        let split_res = family_name_from_font(&[], &fname);
        assert_eq!(split_res.len(), 80);
        assert_eq!(split_res[79], 0xD83D);

        assert_eq!(
            String::from_utf16(&family_name_from_font(
                &[],
                &"My_Font--Bold.WOFF2".encode_utf16().collect::<Vec<_>>()
            ))
            .unwrap(),
            "My Font Bold"
        );
        assert_eq!(
            String::from_utf16(&family_name_from_font(
                &[],
                &"x.woff3".encode_utf16().collect::<Vec<_>>()
            ))
            .unwrap(),
            "x.woff3"
        );
        assert_eq!(
            String::from_utf16(&family_name_from_font(
                &[],
                &"___.ttf".encode_utf16().collect::<Vec<_>>()
            ))
            .unwrap(),
            "Custom Font"
        );
        // Existing test_case font from display_lettering.test.cts
        assert_eq!(
            String::from_utf16(&family_name_from_font(
                &[0u8; 1],
                &"000 WildWords2 TB.ttf".encode_utf16().collect::<Vec<_>>()
            ))
            .unwrap(),
            "000 WildWords2 TB"
        );
    }
}
