use lilyzono_pipeline::project_archive::ProjectArchive;
use std::cell::RefCell;

thread_local! { static PROJECT: RefCell<ProjectArchive> = RefCell::default(); }

#[unsafe(no_mangle)]
pub extern "C" fn project_reset() {
    PROJECT.with_borrow_mut(|project| *project = ProjectArchive::default());
}

#[unsafe(no_mangle)]
pub extern "C" fn project_input(length: usize) -> *mut u8 {
    PROJECT.with_borrow_mut(|project| project.prepare_input(length))
}

#[unsafe(no_mangle)]
pub extern "C" fn project_open() -> bool {
    PROJECT.with_borrow_mut(ProjectArchive::open)
}

#[unsafe(no_mangle)]
pub extern "C" fn project_list() -> usize {
    PROJECT.with_borrow_mut(ProjectArchive::list)
}

#[unsafe(no_mangle)]
pub extern "C" fn project_entry() -> usize {
    PROJECT.with_borrow_mut(ProjectArchive::entry)
}

#[unsafe(no_mangle)]
pub extern "C" fn project_output() -> *const u8 {
    PROJECT.with_borrow(|project| project.output.as_ptr())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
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
}
