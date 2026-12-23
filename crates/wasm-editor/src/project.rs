use std::{
    cell::RefCell,
    io::{Cursor, Read},
};
use zip::ZipArchive;

#[derive(Default)]
struct ProjectArchive {
    input: Vec<u8>,
    archive: Option<ZipArchive<Cursor<Vec<u8>>>>,
    output: Vec<u8>,
}

const MAX_ENTRY: u64 = 64 * 1024 * 1024;
const MAX_TOTAL: u64 = 512 * 1024 * 1024;

thread_local! { static PROJECT: RefCell<ProjectArchive> = RefCell::default(); }

#[unsafe(no_mangle)]
pub extern "C" fn project_reset() {
    PROJECT.with_borrow_mut(|project| *project = ProjectArchive::default());
}

#[unsafe(no_mangle)]
pub extern "C" fn project_input(length: usize) -> *mut u8 {
    PROJECT.with_borrow_mut(|project| {
        project.input.resize(length, 0);
        project.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn project_open() -> bool {
    PROJECT.with_borrow_mut(|project| {
        let Ok(mut archive) = ZipArchive::new(Cursor::new(std::mem::take(&mut project.input)))
        else {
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
            // project_list relies on every name being readable.
            if file.name().is_err() {
                return false;
            }
            let Some(left) = remaining.checked_sub(file.size()) else {
                return false;
            };
            remaining = left;
        }
        project.archive = Some(archive);
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn project_list() -> usize {
    PROJECT.with_borrow_mut(|project| {
        project.output.clear();
        let Some(archive) = &project.archive else {
            return 0;
        };
        for name in archive.file_names().flatten() {
            if !project.output.is_empty() {
                project.output.push(b'\n');
            }
            project.output.extend_from_slice(name.as_bytes());
        }
        project.output.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn project_entry() -> usize {
    PROJECT.with_borrow_mut(|project| {
        project.output.clear();
        let Some(archive) = &mut project.archive else {
            return 0;
        };
        let Ok(name) = std::str::from_utf8(&project.input) else {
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
        if file.size() > limit
            || file
                .take(limit + 1)
                .read_to_end(&mut project.output)
                .is_err()
        {
            return 0;
        }
        if project.output.len() as u64 > limit {
            return 0;
        }
        project.output.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn project_output() -> *const u8 {
    PROJECT.with_borrow(|project| project.output.as_ptr())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

    #[test]
    fn project_list_and_entry_extract_archive_files() {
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
        let zip_bytes = buf.into_inner();
        project_reset();
        unsafe {
            let ptr = project_input(zip_bytes.len());
            std::ptr::copy_nonoverlapping(zip_bytes.as_ptr(), ptr, zip_bytes.len());
        }
        assert!(project_open());
        let list_len = project_list();
        let list = PROJECT.with_borrow(|p| {
            std::str::from_utf8(&p.output[..list_len])
                .unwrap()
                .to_string()
        });
        assert_eq!(list, "ch1/001.png\nch1/002.jpg");

        let query = b"ch1/002.jpg";
        unsafe {
            let ptr = project_input(query.len());
            std::ptr::copy_nonoverlapping(query.as_ptr(), ptr, query.len());
        }
        let entry_len = project_entry();
        let data = PROJECT.with_borrow(|p| p.output[..entry_len].to_vec());
        assert_eq!(data, b"jpg-bytes");
        project_reset();
    }

    /// Archives from tools that do not mark names as UTF-8 use code page 437.
    #[test]
    fn code_page_437_names_are_listed_and_opened() {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        writer.start_file("caf~.png", opts).unwrap();
        writer.write_all(b"png-bytes").unwrap();
        let mut zip_bytes = writer.finish().unwrap().into_inner();
        for byte in &mut zip_bytes {
            if *byte == b'~' {
                *byte = 0x82;
            }
        }
        let send = |bytes: &[u8]| unsafe {
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), project_input(bytes.len()), bytes.len());
        };
        project_reset();
        send(&zip_bytes);
        assert!(project_open());
        let length = project_list();
        let list = PROJECT.with_borrow(|p| p.output[..length].to_vec());
        assert_eq!(list, "café.png".as_bytes());
        send("café.png".as_bytes());
        let length = project_entry();
        let data = PROJECT.with_borrow(|p| p.output[..length].to_vec());
        assert_eq!(data, b"png-bytes");
        project_reset();
    }
}
