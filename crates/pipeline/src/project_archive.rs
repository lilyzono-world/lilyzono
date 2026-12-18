//! Seekable ZIP archive reader for LZP project and CBZ image archives.

use std::io::{Cursor, Read};
use zip::ZipArchive;

const MAX_ENTRY: u64 = 64 * 1024 * 1024;
const MAX_TOTAL: u64 = 512 * 1024 * 1024;

#[derive(Default)]
pub struct ProjectArchive {
    pub input: Vec<u8>,
    pub archive: Option<ZipArchive<Cursor<Vec<u8>>>>,
    pub output: Vec<u8>,
}

impl ProjectArchive {
    pub fn prepare_input(&mut self, length: usize) -> *mut u8 {
        self.input.resize(length, 0);
        self.input.as_mut_ptr()
    }

    pub fn open(&mut self) -> bool {
        let Ok(mut archive) = ZipArchive::new(Cursor::new(std::mem::take(&mut self.input))) else {
            return false;
        };
        if archive.len() > 1000 {
            return false;
        }
        let mut remaining = MAX_TOTAL;
        for index in 0..archive.len() {
            let Ok(file) = archive.by_index_raw(index) else {
                return false;
            };
            let Some(left) = remaining.checked_sub(file.size()) else {
                return false;
            };
            remaining = left;
        }
        self.archive = Some(archive);
        true
    }

    pub fn list(&mut self) -> usize {
        self.output.clear();
        let Some(archive) = &self.archive else {
            return 0;
        };
        for name in archive.file_names() {
            if !self.output.is_empty() {
                self.output.push(b'\n');
            }
            self.output.extend_from_slice(name.as_bytes());
        }
        self.output.len()
    }

    pub fn entry(&mut self) -> usize {
        self.output.clear();
        let Some(archive) = &mut self.archive else {
            return 0;
        };
        let Ok(name) = std::str::from_utf8(&self.input) else {
            return 0;
        };
        let Ok(file) = archive.by_name(name) else {
            return 0;
        };
        let limit = if name == "project.json" {
            4 * 1024 * 1024
        } else {
            MAX_ENTRY
        };
        if file.size() > limit || file.take(limit + 1).read_to_end(&mut self.output).is_err() {
            return 0;
        }
        if self.output.len() as u64 > limit {
            return 0;
        }
        self.output.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

    #[test]
    fn project_archive_lists_and_extracts_entries() {
        let mut buf = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut buf);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            writer.start_file("ch1/001.png", opts).unwrap();
            writer.write_all(b"png-bytes").unwrap();
            writer.start_file("ch1/002.jpg", opts).unwrap();
            writer.write_all(b"jpg-bytes").unwrap();
            writer.finish().unwrap();
        }
        let mut archive = ProjectArchive {
            input: buf.into_inner(),
            ..Default::default()
        };
        assert!(archive.open());
        let list_len = archive.list();
        assert_eq!(
            std::str::from_utf8(&archive.output[..list_len]).unwrap(),
            "ch1/001.png\nch1/002.jpg"
        );
        archive.input = b"ch1/002.jpg".to_vec();
        let entry_len = archive.entry();
        assert_eq!(&archive.output[..entry_len], b"jpg-bytes");
    }
}
