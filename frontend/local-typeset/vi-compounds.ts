// Two-syllable Vietnamese words and fixed pairs that read badly when a line
// break separates them. Lower case, NFC. Breaking inside one is still allowed
// when nothing else fits; the balancer only charges it a cost.
const WORDS = `
ai cũng|ai đó|an toàn|anh em|anh ấy|anh hùng|anh ta|ăn cơm|ăn uống|ẩn nấp
ba mẹ|bà ấy|bác sĩ|bài học|bàn tay|bạn bè|bảo vệ|bản thân|bao giờ|bao lâu|bao nhiêu|bắt đầu|bắt buộc|bất cứ|bất kỳ|bất ngờ|bất tỉnh|bây giờ|bầu trời|bên cạnh|bên kia|bên này|bên trong|bên ngoài|bí mật|biến mất|biết đâu|biết bao|binh lính|bình an|bình thường|bình tĩnh|bóng tối|bố mẹ|bỗng nhiên|bọn chúng|bọn họ|bọn mình|bọn tao|bọn tôi|buổi sáng|buổi tối|buồn cười|buồn ngủ|bữa ăn|bức tường|bực mình|bỏ đi|bỏ cuộc|bỏ qua|bị thương|bệnh viện
cả hai|các cậu|các người|các ngươi|cái chết|cái gì|cái này|cái đó|cảm giác|cảm thấy|cảm ơn|cảnh báo|cảnh sát|câm miệng|cẩn thận|cần thiết|cấm kỵ|cậu ấy|cậu chủ|cây cối|cha mẹ|chán ghét|chạy trốn|chắc chắn|chẳng hạn|chẳng lẽ|chẳng phải|chân thật|chấp nhận|chết tiệt|chi tiết|chỉ huy|chỉ có|chiến binh|chiến đấu|chiến thắng|chiến tranh|chìa khóa|chịu đựng|chính xác|chính là|chính phủ|cho phép|chờ đã|chờ chút|chú ý|chúc mừng|chúng mày|chúng ta|chúng tôi|chúng nó|chủ nhân|chuẩn bị|chuyện gì|chuyện này|chuyện đó|chưa từng|chứng minh|có điều|có lẽ|có khi|có thể|có vẻ|cô bé|cô gái|cô ấy|cô ta|cô nương|cố gắng|công chúa|công việc|công tử|cơ hội|cơ thể|của mình|cùng nhau|cuộc chiến|cuộc đời|cuộc sống|cứ việc|cứu mạng|cứu giúp|cửa hàng|cửa sổ
dạy dỗ|dám nghĩ|dễ dàng|dễ thương|di chuyển|diễn ra|du lịch|dù sao|dùng lại|dũng cảm|dừng lại|dường như|dữ liệu|dịu dàng
đã từng|đánh bại|đánh nhau|đau đớn|đằng kia|đằng sau|đặc biệt|đâm chém|đầu tiên|đất nước|để ý|đến đây|đi đâu|đi thôi|địa điểm|địa ngục|điên rồ|điều đó|điều gì|điều này|điều kiện|đó là|đội trưởng|đồ ăn|đồ ngốc|đồng đội|đồng hồ|đồng ý|đôi khi|đôi mắt|đúng rồi|đúng vậy|đừng lo|đừng có|đương nhiên|được rồi|được không|đầy đủ|đáng sợ|đáng ghét|đáng yêu|đẹp trai|đứa bé|đứa trẻ|đi học|đi làm|đi ngủ|đàn ông|đàn bà|đối thủ|đối với|đột nhiên|động vật|đường phố
em gái|em trai|em ấy
gan dạ|gần đây|gặp lại|gặp mặt|gia đình|giải quyết|giải thích|giáo viên|giả vờ|giấc mơ|giết chết|giọng nói|giúp đỡ|giống như|gì cơ|gì vậy|gì thế|gọi điện|gục ngã
hai người|hạnh phúc|hắn ta|hành động|hãy xem|hẳn là|hậu quả|hết sức|hiểu rồi|hiện tại|hiệp sĩ|hình như|hoàn toàn|hoàng đế|hoàng tử|học sinh|học viện|hôm nay|hôm qua|hồi nãy|hơi thở|hợp tác|hy vọng|hướng dẫn|hứa hẹn|họ hàng
im lặng|ít nhất|ít ra
kẻ địch|kẻ thù|kết thúc|kết quả|khả năng|khác nhau|khắp nơi|khi nào|khó chịu|khó khăn|khoan đã|khoảnh khắc|khỏe mạnh|không ai|không bao giờ|không biết|không có|không còn|không được|không hề|không phải|không sao|không ổn|không thể|khu rừng|khu vực|kia kìa|kiếm sĩ|kiểm tra|kinh khủng|kỳ lạ|kỷ niệm|kỹ năng
la hét|làm ơn|làm gì|làm sao|làm việc|lãnh đạo|lâu đài|lần này|lần nữa|lần đầu|lập tức|lẽ nào|lên đường|lí do|lý do|liên lạc|linh hồn|lo lắng|loài người|lời nói|lớp học|lúc này|lúc nãy|lúc đó|lựa chọn|lừa dối|lưỡi kiếm|lý tưởng
ma thuật|ma pháp|ma vương|mãi mãi|mạnh mẽ|mau lên|mặc dù|mặt trời|mặt trăng|mẹ kiếp|miễn là|mọi chuyện|mọi người|mọi thứ|một chút|một lần|một mình|một ngày|mục tiêu|muốn nói|mơ ước|mấy người|mệt mỏi|mong muốn|mù quáng
nam nhân|này nhé|nãy giờ|năng lực|năng lượng|nặng nề|nằm mơ|nếu như|nếu vậy|nghe này|nghe nói|nghĩ ngợi|nghiêm túc|ngọn lửa|ngôi nhà|ngôi sao|ngu ngốc|nguy hiểm|nguyên nhân|người đó|người ấy|người này|người kia|người ta|người yêu|ngay cả|ngay lập|ngày mai|ngày hôm|ngạc nhiên|ngăn cản|ngoài ra|ngốc nghếch|nhà vua|nhanh chóng|nhanh lên|nhất định|nhiệm vụ|nhiều lắm|như thế|như vậy|nhưng mà|những gì|nhớ lại|nhỏ bé|nói chuyện|nói dối|nói gì|nói rồi|nỗi đau|nơi này|nơi đây|nữ hoàng|nữ thần|nụ cười
ổn chứ|ổn định|ông ấy|ông già|ở đây|ở đó
phải không|phải rồi|phát hiện|phép thuật|phía sau|phía trước|phiền phức|phòng thủ|phụ nữ|phù thủy|phản bội|phản ứng
quá khứ|quái vật|quan trọng|quan tâm|quân đội|quả nhiên|quả thật|quay lại|quên mất|quyết định|quyền lực|quỷ dữ
rắc rối|rất nhiều|rõ ràng|rồi đấy|rời khỏi|ra ngoài|ra đi|rút lui
sai lầm|sao lại|sao vậy|sát thủ|sẵn sàng|sắp xếp|sau đó|sau này|sinh mạng|sinh vật|sống sót|sợ hãi|suy nghĩ|sức khỏe|sức mạnh|sự thật|số phận|sư phụ|sử dụng
tại sao|tại vì|tạm biệt|tạm thời|tất cả|tấn công|tận hưởng|thành công|thành phố|thánh nữ|thay đổi|thất bại|thật ra|thật sự|thật là|thế giới|thế kỷ|thế này|thế nào|thế thì|thế kia|thế là|thiên tài|thiên thần|thoải mái|thôi nào|thời gian|thú vị|thủ lĩnh|thực ra|thực sự|thức dậy|thương lượng|thưa ngài|tiểu thư|tiếp tục|tìm kiếm|tình cảm|tình yêu|tình huống|tỉnh dậy|tỉnh táo|toàn bộ|tôn trọng|tổ chức|trả lời|trái tim|trận đấu|trẻ con|trên đời|triệu hồi|trò chơi|trong khi|trời ơi|trở lại|trở thành|trước đây|trước mặt|trường học|trưởng thành|tuyệt vời|tuyệt đối|tự do|tự nhiên|từ bỏ|từ đâu|từ đó|tương lai|tưởng tượng|tức giận|tử thần
ủa vậy|uống nước
vài người|vấn đề|vâng ạ|vết thương|về nhà|vì sao|vì vậy|việc gì|việc này|vô dụng|vô ích|vô cùng|vô tình|vũ khí|vui lòng|vui vẻ|vương quốc|vừa rồi|vừa nãy|vượt qua|vị trí
xa lạ|xác nhận|xảy ra|xem này|xin chào|xin lỗi|xinh đẹp|xong rồi|xuất hiện|xung quanh
yên bình|yên tâm|yên lặng|yếu đuối|yêu cầu|yêu quý
`;

/** Lower-case word pairs, each "a b". */
export const VI_COMPOUNDS: ReadonlySet<string> = new Set(
  WORDS.split(/[|\n]/u).map(word => word.trim().normalize('NFC')).filter(word => word.split(' ').length === 2),
);

const LEADING = /^[\p{P}\p{S}]+/u, TRAILING = /[\p{P}\p{S}]+$/u;

/** Gap indices (between word i and i + 1) that fall inside a known pair. */
export function compoundGaps(text: string): number[] {
  const words = text.trim().split(/\s+/u).map(word => word.toLocaleLowerCase('vi').normalize('NFC'));
  const gaps: number[] = [];
  for (let i = 0; i + 1 < words.length; i++) {
    const a = words[i].replace(LEADING, ''), b = words[i + 1].replace(TRAILING, '');
    if (TRAILING.test(a) || LEADING.test(b)) continue;
    if (VI_COMPOUNDS.has(`${a} ${b}`)) gaps.push(i);
  }
  return gaps;
}

/** Ask the fitter to keep pairs together in automatic Vietnamese lettering. */
export function withCompoundGaps<T extends { translation: string; style?: { mangaVi?: boolean } }>(entries: readonly T[]): Array<T & { joins?: number[] }> {
  return entries.map(entry => {
    if (!entry.style?.mangaVi) return entry;
    const joins = compoundGaps(entry.translation);
    return joins.length ? { ...entry, joins } : entry;
  });
}
