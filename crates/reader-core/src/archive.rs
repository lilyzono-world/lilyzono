//! Pure ZIP32 chapter archive header/footer validation and central-directory rebasing (`archive.ts`).

pub const RAW_MAX_PAGES: usize = 120;

#[inline]
fn u16_le(b: &[u8], off: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(off..off + 2)?.try_into().ok()?))
}

#[inline]
fn u32_le(b: &[u8], off: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(off..off + 4)?.try_into().ok()?))
}

/// Validates a 22-byte EOCD footer and returns `(count, directory_offset)`.
pub fn parse_archive_footer(footer: &[u8], archive_size: u64) -> Option<(u16, u64)> {
    if footer.len() != 22 || u32_le(footer, 0) != Some(0x0605_4b50) {
        return None;
    }
    let count = u16_le(footer, 10)?;
    let dir_size = u32_le(footer, 12)? as u64;
    let directory = u32_le(footer, 16)? as u64;
    if count == 0
        || (count as usize) > RAW_MAX_PAGES
        || archive_size < 22
        || directory + dir_size != archive_size - 22
    {
        return None;
    }
    Some((count, directory))
}

/// Validates a 30-byte local file header and returns `(size, name_end, data_start)`.
pub fn parse_archive_local_header(
    header: &[u8],
    offset: u64,
    directory: u64,
) -> Option<(u64, u64, u64)> {
    if header.len() != 30
        || u32_le(header, 0) != Some(0x0403_4b50)
        || u16_le(header, 6) != Some(0)
        || u16_le(header, 8) != Some(0)
    {
        return None;
    }
    let size = u32_le(header, 18)? as u64;
    let name_len = u16_le(header, 26)? as u64;
    let extra_len = u16_le(header, 28)? as u64;
    let name_end = offset + 30 + name_len;
    let data_start = name_end + extra_len;
    if size == 0 || data_start + size > directory {
        return None;
    }
    Some((size, name_end, data_start))
}

/// Validates an archive page entry filename like `"001.png"` and returns its MIME type.
pub fn validate_archive_filename(number: usize, filename: &str) -> Option<&'static str> {
    let (name, ext) = filename.split_once('.')?;
    let expected = format!("{number:03}");
    if name != expected || ext.contains('.') {
        return None;
    }
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

/// Rebases a sequence of 1-member central-directory+EOCD tails into a combined central directory + EOCD.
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

    #[test]
    fn validates_archive_headers_and_filenames() {
        assert_eq!(validate_archive_filename(1, "001.png"), Some("image/png"));
        assert_eq!(validate_archive_filename(2, "001.png"), None);
        assert_eq!(validate_archive_filename(1, "001.txt"), None);
        let mut footer = [0u8; 22];
        footer[0..4].copy_from_slice(&0x0605_4b50u32.to_le_bytes());
        footer[10..12].copy_from_slice(&2u16.to_le_bytes());
        footer[12..16].copy_from_slice(&90u32.to_le_bytes());
        footer[16..20].copy_from_slice(&100u32.to_le_bytes());
        assert_eq!(parse_archive_footer(&footer, 212), Some((2, 100)));
        assert_eq!(parse_archive_footer(&footer, 200), None);
    }
}
