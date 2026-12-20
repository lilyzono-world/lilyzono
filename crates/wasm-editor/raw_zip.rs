use lilyzono_pipeline::archive::rebase_nested_zip_tails;
use std::cell::RefCell;

#[derive(Default)]
struct Archive {
    image: Vec<u8>,
    crc: crc32fast::Hasher,
    chunk_bytes: u32,
    entry: Vec<u8>,
    directory: Vec<u8>,
    offset: u32,
    count: u16,
    tails: Vec<Vec<u8>>,
}

thread_local! {
    static ARCHIVE: RefCell<Archive> = RefCell::default();
}

#[unsafe(no_mangle)]
pub extern "C" fn zip_reset() {
    ARCHIVE.with_borrow_mut(|zip| *zip = Archive::default());
}

#[unsafe(no_mangle)]
pub extern "C" fn zip_input(len: usize) -> *mut u8 {
    ARCHIVE.with_borrow_mut(|zip| {
        zip.image.resize(len, 0);
        zip.image.as_mut_ptr()
    })
}

/// Consume one body chunk. In this mode the last zip_input holds only the file name;
/// the original Blob remains the source of the body written by the browser.
#[unsafe(no_mangle)]
pub extern "C" fn zip_chunk() -> u32 {
    ARCHIVE.with_borrow_mut(|zip| {
        let Some(total) = zip.chunk_bytes.checked_add(zip.image.len() as u32) else {
            return 0;
        };
        if zip.image.is_empty() {
            return 0;
        }
        zip.crc.update(&zip.image);
        zip.chunk_bytes = total;
        zip.image.clear();
        total
    })
}

fn word(out: &mut Vec<u8>, n: u16) {
    out.extend(n.to_le_bytes());
}

fn dword(out: &mut Vec<u8>, n: u32) {
    out.extend(n.to_le_bytes());
}

fn header(out: &mut Vec<u8>, crc: u32, size: u32, len: u16) {
    word(out, 20);
    word(out, 0); // flags
    word(out, 0); // store original image bytes
    word(out, 0);
    word(out, 33); // DOS date 1980-01-01
    dword(out, crc);
    dword(out, size);
    dword(out, size);
    word(out, len);
    word(out, 0); // extra field
}

#[unsafe(no_mangle)]
pub extern "C" fn zip_append(name_len: usize) -> usize {
    ARCHIVE.with_borrow_mut(|zip| {
        if name_len == 0
            || name_len > usize::from(u16::MAX)
            || name_len > zip.image.len()
            || zip.count == u16::MAX
        {
            return 0;
        }
        let (name, pixels) = zip.image.split_at(name_len);
        let (size, crc) = match (zip.chunk_bytes, pixels.is_empty()) {
            // Preserve the original name + pixels ABI for small members and older clients.
            (0, false) => (pixels.len() as u32, crc32fast::hash(pixels)),
            (0, true) | (_, false) => return 0,
            (n, true) => (n, std::mem::take(&mut zip.crc).finalize()),
        };
        zip.chunk_bytes = 0;
        let Some(end) = zip
            .offset
            .checked_add(30 + name_len as u32)
            .and_then(|offset| offset.checked_add(size))
        else {
            return 0;
        };
        zip.entry.clear();
        dword(&mut zip.entry, 0x04034b50);
        header(&mut zip.entry, crc, size, name_len as u16);
        zip.entry.extend(name);

        dword(&mut zip.directory, 0x02014b50);
        word(&mut zip.directory, 20);
        header(&mut zip.directory, crc, size, name_len as u16);
        word(&mut zip.directory, 0); // comment length
        word(&mut zip.directory, 0); // disk
        word(&mut zip.directory, 0); // internal attributes
        dword(&mut zip.directory, 0); // external attributes
        dword(&mut zip.directory, zip.offset);
        zip.directory.extend(name);
        zip.offset = end;
        zip.count += 1;
        zip.entry.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn zip_finish() -> usize {
    ARCHIVE.with_borrow_mut(|zip| {
        if zip.chunk_bytes != 0 {
            return 0;
        }
        let directory_size = zip.directory.len() as u32;
        dword(&mut zip.directory, 0x06054b50);
        dword(&mut zip.directory, 0); // disk numbers
        word(&mut zip.directory, zip.count);
        word(&mut zip.directory, zip.count);
        dword(&mut zip.directory, directory_size);
        dword(&mut zip.directory, zip.offset);
        word(&mut zip.directory, 0); // no comment
        std::mem::swap(&mut zip.entry, &mut zip.directory);
        zip.entry.len()
    })
}

/// Keeps the closing records in the input buffer for `zip_rebase`.
#[unsafe(no_mangle)]
pub extern "C" fn zip_tail() {
    ARCHIVE.with_borrow_mut(|zip| {
        let tail = std::mem::take(&mut zip.image);
        zip.tails.push(tail);
    })
}

/// Closing records for one archive made of every archive given to `zip_tail`. 0: not valid.
#[unsafe(no_mangle)]
pub extern "C" fn zip_rebase() -> usize {
    ARCHIVE.with_borrow_mut(|zip| {
        zip.entry = rebase_nested_zip_tails(&std::mem::take(&mut zip.tails)).unwrap_or_default();
        zip.entry.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn zip_output() -> *const u8 {
    ARCHIVE.with_borrow(|zip| zip.entry.as_ptr())
}
