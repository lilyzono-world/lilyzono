import { getUiLanguage } from './i18n.js';

export const topics = ['read', 'studio', 'find'] as const;
export type Topic = typeof topics[number];
export const local = (vi: string, en: string): string => getUiLanguage() === 'en' ? en : vi;

interface Lesson {
  name: string;
  description: string;
  steps: [heading: string, instruction: string, tip: string][];
  result: [heading: string, description: string];
  launch: string;
}

// Examples are independent of the user's chapter, saved series and Studio project.
export function lesson(topic: Topic): Lesson {
  switch (topic) {
    case 'read': return {
      name: local('Đọc và dịch truyện', 'Read and translate'),
      description: local('Mở tệp trên máy và dịch thử một trang.', 'Open a local comic and translate one page.'),
      steps: [
        [local('Mở truyện từ máy', 'Open a local comic'),
          local('Trong mục Đọc, chọn Mở từ máy để dùng chương bạn đã có.', 'In Read, choose Local to open a chapter you already have.'),
          local('Bấm nút viền xanh để thử. Hướng dẫn này chỉ dùng truyện mẫu.', 'Try the highlighted button. This guide only uses a sample comic.')],
        [local('Chọn chương đầu tiên', 'Choose your first chapter'),
          local('Bấm Chọn tệp. Ở đây Lilyzono đã chuẩn bị sẵn một tệp CBZ mẫu cho bạn.', 'Choose Files. We’ve prepared a sample CBZ for this exercise.'),
          local('CBZ là tệp chứa các trang truyện. Trên web bạn cũng có thể chọn ZIP, ảnh rời hoặc thư mục ảnh.', 'A CBZ contains comic pages. You can also open a ZIP, separate images or an image folder.')],
        [local('Mở bản gốc trước', 'Read the original first'),
          local('Chọn chương, kiểm tra ngôn ngữ và bộ dịch, rồi bấm Đọc gốc để xem tranh ngay.', 'Select the chapter, check the languages and translator, then choose Original to start reading.'),
          local('Muốn dịch cả chương? Hãy dùng Dịch & đọc thay vì Đọc gốc.', 'To translate the whole chapter instead, use Translate & Read.')],
        [local('Dịch trang đang xem', 'Translate the current page'),
          local('Bấm Dịch trang 1 và nhìn vào bóng thoại. Trên điện thoại, nút này được viết gọn là Dịch.', 'Choose Translate page 1 and watch the balloon. On mobile the button says Translate.'),
          local('Bản mẫu dùng lời dịch có sẵn. Khi dịch thật, bộ dịch trực tuyến có thể gửi nội dung đến nhà cung cấp bạn chọn.', 'This sample is pretranslated. When you use an online translator, content may be sent to the selected provider.')],
      ],
      result: [local('Bạn đã dịch trang đầu tiên!', 'Your first page is translated!'),
        local('Bấm Xem bản gốc để đối chiếu câu tiếng Nhật, rồi chuyển lại bản dịch. Trên máy tính, bạn cũng có thể nhấn O.', 'Choose Original to compare the Japanese dialogue, then switch back. On a keyboard you can also press O.')],
      launch: local('Mở từ máy', 'Go to Local'),
    };
    case 'studio': return {
      name: local('Sửa lời thoại trong Studio', 'Edit dialogue in Studio'),
      description: local('Sửa một câu trên tranh và thử lưu dự án.', 'Change a line on the page and practice saving.'),
      steps: [
        [local('Chuyển sang Studio', 'Switch to Studio'),
          local('Chọn Chỉnh sửa ở góc trên để mở không gian dàn chữ.', 'Choose Edit at the top to enter the typesetting workspace.'),
          local('Thử trên tranh mẫu trước. Các thao tác ở đây không ảnh hưởng dự án đang mở.', 'Try the sample first. Nothing here will change your actual project.')],
        [local('Thử trên một trang mẫu', 'Try a sample page'),
          local('Khi Studio chưa có trang nào, chọn Mở trang mẫu để tập chỉnh sửa.', 'When Studio is empty, choose Open sample page to practice editing.'),
          local('Để dùng ảnh của bạn, chọn Chọn ảnh / CBZ. Dùng Mở LZP / PSD để tiếp tục dự án đã lưu.', 'Use your own images or CBZ, or open a saved LZP or PSD project.')],
        [local('Tìm phần lời thoại', 'Find the dialogue panel'),
          local('Chọn Lời thoại để xem phần chữ có thể sửa.', 'Choose Dialogue to see the editable text.'),
          local('Nếu trang có nhiều bóng thoại, chọn khối chữ bạn muốn sửa trước.', 'If there are multiple balloons, select the text block you want to edit first.')],
        [local('Viết lại câu thoại', 'Rewrite the dialogue'),
          local('Thử gõ “Chạy thôi!” vào ô Bản dịch. Câu mới sẽ hiện ngay trên tranh.', 'Try typing “Let’s run!” into Translation. Watch the sample balloon change.'),
          local('Giữ câu ngắn để chữ không chạm viền bóng thoại. Bấm Tiếp theo khi bạn đã hài lòng.', 'Keep it short so the words fit the balloon. Choose Next when you’re happy with it.')],
        [local('Giữ bản có thể sửa tiếp', 'Keep an editable copy'),
          local('Thử bấm Lưu LZP. Tệp dự án giữ cả ảnh và lời thoại để bạn chỉnh tiếp bằng Mở LZP.', 'Try Save LZP. This project format keeps the artwork and dialogue for later editing with Open LZP.'),
          local('Muốn chia sẻ ảnh kết quả? Chọn PNG ZIP. Muốn giữ các lớp cho trình sửa ảnh? Chọn PSD ZIP.', 'Use PNG ZIP to share the rendered images or PSD ZIP for layered editing.')],
      ],
      result: [local('Bạn đã biết cách lưu dự án!', 'You’re ready to save a project!'),
        local('Hãy lưu tệp .lzp trước khi đóng Studio. Phần thực hành này không tải tệp xuống.', 'Remember to save your .lzp before closing Studio. This exercise did not download a file.')],
      launch: local('Đến Studio', 'Go to Studio'),
    };
    case 'find': return {
      name: local('Sắp xếp Tủ truyện', 'Organize your library'),
      description: local('Đánh dấu yêu thích và đọc tiếp từ tệp cá nhân.', 'Mark a favorite and resume a local chapter.'),
      steps: [
        [local('Mở Tủ truyện', 'Open your library'),
          local('Trong mục Đọc, chọn Tủ truyện để tìm lại truyện đã mở trên máy.', 'In Read, choose Library to find comics you opened on this device.'),
          local('Tủ truyện có ô lọc theo tên truyện.', 'Use the library filter to find a title.')],
        [local('Đánh dấu yêu thích', 'Mark a favorite'),
          local('Bấm ngôi sao trên thẻ truyện mẫu.', 'Select the star on the sample comic.'),
          local('Bạn có thể đổi trạng thái đọc trên thẻ truyện.', 'You can also set the reading status on each card.')],
        [local('Lọc theo kệ', 'Filter by shelf'),
          local('Chọn Yêu thích để xem những bộ đã đánh dấu.', 'Choose Favorites to see starred comics.'),
          local('Chọn Tất cả để xem lại toàn bộ tủ.', 'Choose All to see your entire library again.')],
        [local('Đọc tiếp', 'Resume reading'),
          local('Bấm Đọc tiếp để trở về chương đang đọc.', 'Choose Resume to return to your chapter.'),
          local('Nếu chương không còn trên thiết bị, hãy mở lại tệp gốc.', 'If a chapter is no longer on this device, reopen its original file.')],
      ],
      result: [local('Bạn đã biết cách tìm lại truyện!', 'You can now find your saved comics!'),
        local('Truyện mẫu không được thêm vào tủ thật.', 'The sample was not added to your library.')],
      launch: local('Mở Tủ truyện', 'Open Library'),
    };
  }
}
