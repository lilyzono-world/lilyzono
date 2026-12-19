//! ZIP32 closing records for an archive whose members are written as a stream.

#[inline]
fn u32_le(b: &[u8], off: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(off..off + 4)?.try_into().ok()?))
}

/// Joins the closing records (central directory and end record) of one-member
/// archives written one after another into the closing records of a single archive.
pub fn rebase_nested_zip_tails(tails: &[Vec<u8>]) -> Option<Vec<u8>> {
    if tails.is_empty() || tails.len() > usize::from(u16::MAX) {
        return None;
    }
    let mut records: Vec<u8> = Vec::new();
    let mut offset: u64 = 0;
    let mut directory_size: u64 = 0;
    let mut last_footer = [0u8; 22];

    for tail in tails {
        if tail.len() < 22 {
            return None;
        }
        let split = tail.len() - 22;
        let mut record = tail[..split].to_vec();
        let footer = &tail[split..];
        if u32_le(&record, 0) != Some(0x0201_4b50) || u32_le(footer, 0) != Some(0x0605_4b50) {
            return None;
        }
        if record.len() < 46 {
            return None;
        }
        let offset_u32 = u32::try_from(offset).ok()?;
        record[42..46].copy_from_slice(&offset_u32.to_le_bytes());
        offset += u32_le(footer, 16)? as u64;
        directory_size += record.len() as u64;
        if offset + directory_size + 22 > u64::from(u32::MAX) {
            return None;
        }
        records.extend_from_slice(&record);
        last_footer.copy_from_slice(footer);
    }

    let count = tails.len() as u16;
    last_footer[8..10].copy_from_slice(&count.to_le_bytes());
    last_footer[10..12].copy_from_slice(&count.to_le_bytes());
    last_footer[12..16].copy_from_slice(&(directory_size as u32).to_le_bytes());
    last_footer[16..20].copy_from_slice(&(offset as u32).to_le_bytes());
    records.extend_from_slice(&last_footer);
    Some(records)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Closing records of an archive holding one member of `body` bytes.
    fn tail(name: &[u8], body: u32) -> Vec<u8> {
        let mut out = vec![0; 46];
        out[..4].copy_from_slice(&0x0201_4b50u32.to_le_bytes());
        out[28..30].copy_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend(name);
        let size = out.len() as u32;
        let mut end = [0; 22];
        end[..4].copy_from_slice(&0x0605_4b50u32.to_le_bytes());
        end[8] = 1;
        end[10] = 1;
        end[12..16].copy_from_slice(&size.to_le_bytes());
        end[16..20].copy_from_slice(&(30 + name.len() as u32 + body).to_le_bytes());
        out.extend(end);
        out
    }

    #[test]
    fn joins_the_directories_of_members_written_in_a_row() {
        let joined = rebase_nested_zip_tails(&[tail(b"a.cbz", 100), tail(b"bb.cbz", 7)]).unwrap();
        assert_eq!(joined.len(), 46 + 5 + 46 + 6 + 22);
        assert_eq!(u32_le(&joined, 42), Some(0));
        assert_eq!(
            u32_le(&joined, 51 + 42),
            Some(135),
            "second member starts after the first"
        );
        let end = &joined[joined.len() - 22..];
        assert_eq!((end[8], end[10]), (2, 2));
        assert_eq!(u32_le(end, 12), Some(103));
        assert_eq!(u32_le(end, 16), Some(135 + 43));
    }

    #[test]
    fn refuses_records_it_does_not_recognise_and_archives_past_4_gib() {
        assert_eq!(rebase_nested_zip_tails(&[]), None);
        assert_eq!(rebase_nested_zip_tails(&[vec![0; 21]]), None);
        let mut bad = tail(b"a", 1);
        bad[0] = 0;
        assert_eq!(rebase_nested_zip_tails(&[bad]), None);
        let big = tail(b"a", u32::MAX - 100);
        assert_eq!(rebase_nested_zip_tails(&[big.clone(), big]), None);
    }
}
