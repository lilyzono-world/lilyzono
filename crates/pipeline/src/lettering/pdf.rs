//! Valid PDF 1.4 builder embedding one full-bleed DCTDecode JPEG image per page.

use crate::cleanup::js_round;

pub struct PdfJpegPage<'a> {
    pub jpeg: &'a [u8],
    pub width: f64,
    pub height: f64,
}

/// Build a PDF 1.4 document with one full-bleed JPEG page per input entry,
/// reproducing `pdf-export.ts`'s `buildPdfFromJpegs` byte-for-byte.
pub fn build_pdf_from_jpegs(pages: &[PdfJpegPage<'_>]) -> Result<Vec<u8>, &'static str> {
    if pages.is_empty() {
        return Err("Chưa có trang nào để xuất PDF.");
    }

    let mut objects: Vec<Vec<u8>> = Vec::with_capacity(2 + pages.len() * 3);
    // Reserve 1 (Catalog) and 2 (Pages root)
    objects.push(Vec::new());
    objects.push(Vec::new());

    let push_text_obj = |objects: &mut Vec<Vec<u8>>, body: &str| -> usize {
        let id = objects.len() + 1;
        objects.push(format!("{id} 0 obj\n{body}\nendobj\n").into_bytes());
        id
    };
    let push_binary_obj =
        |objects: &mut Vec<Vec<u8>>, header: &str, payload: &[u8], footer: &str| -> usize {
            let id = objects.len() + 1;
            let head = format!("{id} 0 obj\n{header}").into_bytes();
            let tail = format!("{footer}\nendobj\n").into_bytes();
            let mut out = Vec::with_capacity(head.len() + payload.len() + tail.len());
            out.extend_from_slice(&head);
            out.extend_from_slice(payload);
            out.extend_from_slice(&tail);
            objects.push(out);
            id
        };

    let mut page_obj_ids = Vec::with_capacity(pages.len());
    for (i, page) in pages.iter().enumerate() {
        let px_w = js_round(page.width).max(1.0) as u64;
        let px_h = js_round(page.height).max(1.0) as u64;
        let w_pt = 595.28_f64;
        let h_pt = 72.0_f64.max(js_round(((w_pt * px_h as f64) / px_w as f64) * 100.0) / 100.0);
        let img_name = format!("Im{}", i + 1);

        let img_id = push_binary_obj(
            &mut objects,
            &format!(
                "<< /Type /XObject /Subtype /Image /Width {px_w} /Height {px_h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
                page.jpeg.len()
            ),
            page.jpeg,
            "\nendstream",
        );
        let stream_cmd = format!("q {w_pt:.2} 0 0 {h_pt:.2} 0 0 cm /{img_name} Do Q");
        let content_id = push_text_obj(
            &mut objects,
            &format!(
                "<< /Length {} >>\nstream\n{stream_cmd}\nendstream",
                stream_cmd.len()
            ),
        );
        let page_id = push_text_obj(
            &mut objects,
            &format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w_pt:.2} {h_pt:.2}] /Resources << /XObject << /{img_name} {img_id} 0 R >> >> /Contents {content_id} 0 R >>"
            ),
        );
        page_obj_ids.push(page_id);
    }

    objects[0] = b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n".to_vec();
    let kids: Vec<String> = page_obj_ids.iter().map(|id| format!("{id} 0 R")).collect();
    objects[1] = format!(
        "2 0 obj\n<< /Type /Pages /Count {} /Kids [{}] >>\nendobj\n",
        page_obj_ids.len(),
        kids.join(" ")
    )
    .into_bytes();

    let header: [u8; 15] = [
        0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, // %PDF-1.4\n
        0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a, // %binary comment\n
    ];

    let mut offsets = Vec::with_capacity(objects.len());
    let mut cursor = header.len();
    for obj in &objects {
        offsets.push(cursor);
        cursor += obj.len();
    }

    let xref_start = cursor;
    let mut xref = format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1);
    for off in &offsets {
        xref.push_str(&format!("{off:010} 00000 n \n"));
    }
    let trailer = format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_start}\n%%EOF\n",
        objects.len() + 1
    );

    let total_len = cursor + xref.len() + trailer.len();
    let mut out = Vec::with_capacity(total_len);
    out.extend_from_slice(&header);
    for obj in &objects {
        out.extend_from_slice(obj);
    }
    out.extend_from_slice(xref.as_bytes());
    out.extend_from_slice(trailer.as_bytes());
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_pdf_14_header_xref_and_pages() {
        assert!(build_pdf_from_jpegs(&[]).is_err());
        let j1 = [0xff, 0xd8, 0xff, 0xd9];
        let j2 = [0xff, 0xd8, 0x00, 0xff, 0xd9];
        let pdf = build_pdf_from_jpegs(&[
            PdfJpegPage {
                jpeg: &j1,
                width: 800.0,
                height: 1200.0,
            },
            PdfJpegPage {
                jpeg: &j2,
                width: 400.0,
                height: 600.0,
            },
        ])
        .unwrap();
        let text = String::from_utf8_lossy(&pdf);
        assert!(text.starts_with("%PDF-1.4\n"));
        assert!(text.contains("/Count 2 /Kids [5 0 R 8 0 R]"));
        assert!(text.contains("/MediaBox [0 0 595.28 892.92]"));
        assert!(text.ends_with("%%EOF\n"));
    }
}
