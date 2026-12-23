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

/// Bit 11: the name is UTF-8. Without it, Windows Explorer reads the name in the code page of
/// the system.
const UTF8_NAME: u16 = 1 << 11;

fn header(out: &mut Vec<u8>, crc: u32, size: u32, name: &[u8]) {
    word(out, 20);
    word(out, if name.is_ascii() { 0 } else { UTF8_NAME }); // flags
    word(out, 0); // store original image bytes
    word(out, 0);
    word(out, 33); // DOS date 1980-01-01
    dword(out, crc);
    dword(out, size);
    dword(out, size);
    word(out, name.len() as u16);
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
        header(&mut zip.entry, crc, size, name);
        zip.entry.extend(name);

        dword(&mut zip.directory, 0x02014b50);
        word(&mut zip.directory, 20);
        header(&mut zip.directory, crc, size, name);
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Read};

    fn input(bytes: &[u8]) {
        let buffer = zip_input(bytes.len());
        // SAFETY: `zip_input` returns a buffer of this length, and nothing else uses it here.
        unsafe { buffer.copy_from_nonoverlapping(bytes.as_ptr(), bytes.len()) };
    }

    fn output(len: usize) -> Vec<u8> {
        assert_ne!(len, 0);
        // SAFETY: the archive keeps `len` bytes at this address until the next call.
        unsafe { std::slice::from_raw_parts(zip_output(), len) }.to_vec()
    }

    #[test]
    fn names_outside_ascii_are_marked_as_utf_8() {
        let names = [
            "001-page.png",
            "002-Chương 1 — Trang 2.png",
            "003-第三話.png",
        ];
        zip_reset();
        let mut archive = Vec::new();
        for name in names {
            input(b"image");
            assert_eq!(zip_chunk(), 5);
            input(name.as_bytes());
            let local = output(zip_append(name.len()));
            let flags = u16::from_le_bytes([local[6], local[7]]);
            assert_eq!(flags, if name.is_ascii() { 0 } else { 0x0800 }, "{name}");
            archive.extend(local);
            archive.extend(b"image");
        }
        archive.extend(output(zip_finish()));

        // The reader takes a name without the mark for code page 437, as Explorer may.
        let mut zip = zip::ZipArchive::new(Cursor::new(archive)).unwrap();
        for (i, name) in names.into_iter().enumerate() {
            let mut file = zip.by_index(i).unwrap();
            assert_eq!(file.name().unwrap(), name);
            let mut body = Vec::new();
            file.read_to_end(&mut body).unwrap();
            assert_eq!(body, b"image");
        }
    }
}
