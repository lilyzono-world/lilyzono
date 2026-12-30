/** A PDF of three pages. Studio reads the pictures on pages 1 and 3, but not the JPEG 2000 on page 2. */
function partlyReadPdf(name) {
  const image = (id, filter, data) =>
    `${id} 0 obj\n<</Subtype/Image/Width 800/Height 1200/Filter/${filter}/Length ${data.length}>>\nstream\n${data}\nendstream\nendobj\n`;
  const page = (id, picture) => `${id} 0 obj\n<</Type/Page/Resources<</XObject<</A ${picture} 0 R>>>>>>\nendobj\n`;
  const pdf = '%PDF-1.7\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n'
    + '2 0 obj\n<</Type/Pages/Kids[3 0 R 4 0 R 5 0 R]>>\nendobj\n'
    + page(3, 6) + page(4, 7) + page(5, 8)
    + image(6, 'DCTDecode', '\xff\xd8one\xff\xd9') + image(7, 'JPXDecode', 'two') + image(8, 'DCTDecode', '\xff\xd8three\xff\xd9');
  return new File([Buffer.from(pdf, 'latin1')], name, { type: 'application/pdf' });
}

module.exports = { partlyReadPdf };
