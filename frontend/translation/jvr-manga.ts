import { type PageState } from '../types/domain.js';

export const JVR_REPO_URL = 'https://github.com/lilyzono-rs/JVR';

export interface JvrSfxEntry {
  readonly ja: string;
  readonly vi: string;
  readonly nuance: string;
}

// Ported directly from lilyzono-rs/manga-ja-vi/data/sfx_lexicon.json
export const JVR_ROMAJI_BLACKLIST: readonly string[] = [
  'ko-on', 'goon', 'doki', 'doki-doki', 'dokidoki', 'gatan', 'shiiin', 'shiin',
  'baki', 'zaza', 'zaaa', 'pachin', 'gogo', 'gogogo', 'kachi', 'kachiri',
  'chirin', 'fuwa', 'saku', 'pota', 'kotsu', 'pasha', 'shuta', 'kyu', 'shupa',
  'gii', 'gyooo', 'pishii', 'pishi', 'zukyun', 'bishi', 'zashu', 'dosa',
  'ban', 'pan', 'piku', 'niko', 'niya', 'kusu',
  'yaba', 'kuso', 'nani', 'chotto', 'matte', 'shimatta', 'uso',
];

const JVR_ROMAJI_BLACKLIST_SET = new Set(JVR_ROMAJI_BLACKLIST);
const JVR_ROMAJI_STRETCHED = /^(?:ko[- ]?o+n|go[- ]?o+n|do[- ]?ki(?:[- ]?do[- ]?ki)?|ga[- ]?ta+n|sh+i+n|ba[- ]?ki+|za[- ]?za+|pa[- ]?chi+n|bu[- ]?wa+|fu[- ]?wa+|gi[- ]?ra+|zu[- ]?do+n|do[- ]?go+n|ba[- ]?ba+n|ki[- ]?ra+n|pi[- ]?ka+n|su[- ]?ta+n|po[- ]?ko+n|go[- ]?go+|gyo+)$/iu;
const JVR_ROMAJI_DIALOGUE_LEAK = /(?<!\p{L})(?:yaba|kuso|shimatta|chotto|matte)(?!\p{L})/iu;
const NEAR_REPEAT_CONNECTORS = new Set(['của', 'và', 'là', 'ở', 'cho', 'với', 'trong', 'đã', 'đang']);
const ENGLISH_FUNCTION_WORDS = new Set([
  'the', 'is', 'are', 'was', 'were', 'this', 'that', 'should', 'would', 'could',
  'seems', 'inside', 'active', 'strong', 'with', 'from', 'have', 'has', 'been',
  'will', 'your', 'they', 'them', 'their', 'there', 'here', 'what', 'where',
  'when', 'which', 'just', 'like', 'but', 'and', 'for', 'into', 'about',
]);

// Ported directly from lilyzono-rs/manga-ja-vi/data/sfx_lexicon.json (105 entries)
export const JVR_SFX_LEXICON: readonly JvrSfxEntry[] = [
  { ja: 'ドン', vi: 'RẦM', nuance: 'Va chạm mạnh, chấn động bất ngờ' },
  { ja: 'ドーン', vi: 'ẦM!', nuance: 'Tiếng nổ hoặc cú đánh cực mạnh' },
  { ja: 'バン', vi: 'ĐÙNG', nuance: 'Đập bàn, đóng sầm cửa, tiếng súng' },
  { ja: 'バーン', vi: 'BÙM!', nuance: 'Nổ lớn, xuất hiện ấn tượng' },
  { ja: 'バキッ', vi: 'BỐP!', nuance: 'Đấm trúng mặt hoặc gãy giòn' },
  { ja: 'ボキッ', vi: 'RẮC!', nuance: 'Gãy xương, gãy cành cây' },
  { ja: 'ベキッ', vi: 'RẮC!', nuance: 'Vỡ, nứt mạnh' },
  { ja: 'ガシャン', vi: 'XOẢNG!', nuance: 'Vỡ kính, rơi chén bát' },
  { ja: 'パリーン', vi: 'CHOANG!', nuance: 'Kính vỡ tan tành' },
  { ja: 'メキメキ', vi: 'RĂNG RẮC', nuance: 'Nứt toác dần, tăng lực' },
  { ja: 'ミシミシ', vi: 'KẼO KẸT', nuance: 'Sàn gỗ hoặc cấu trúc sắp gãy' },
  { ja: 'ドサッ', vi: 'BỊCH!', nuance: 'Vật nặng rơi xuống đất' },
  { ja: 'ボタッ', vi: 'BỘP', nuance: 'Vật nhỏ rơi xuống' },
  { ja: 'ズドン', vi: 'UỲNH!', nuance: 'Rơi nặng hoặc pháo nổ' },
  { ja: 'ゴツン', vi: 'CỐP!', nuance: 'Cốc đầu, va vào vật cứng' },
  { ja: 'ペシッ', vi: 'BÉT', nuance: 'Vỗ nhẹ, tát nhẹ' },
  { ja: 'パシン', vi: 'CHÁT!', nuance: 'Cái tát vang dội' },
  { ja: 'ガン', vi: 'CHOANG', nuance: 'Đập mạnh vào kim loại hoặc sốc tinh thần' },
  { ja: 'ガツン', vi: 'BỤP!', nuance: 'Cú va chạm dứt khoát' },
  { ja: 'ビシッ', vi: 'PHẠP!', nuance: 'Đòn đánh sắc gọn, chỉ tay dứt khoát' },

  { ja: 'キンッ', vi: 'KENG!', nuance: 'Hai lưỡi kiếm chạm nhau' },
  { ja: 'ギインッ', vi: 'KENG!!', nuance: 'Đỡ đòn kim loại nặng' },
  { ja: 'チャリン', vi: 'LENG KENG', nuance: 'Tiếng tiền xu rơi' },
  { ja: 'チリン', vi: 'LENG KENG', nuance: 'Tiếng chuông gió, chuông nhỏ' },
  { ja: 'チーン', vi: 'TING!', nuance: 'Lò nướng xong hoặc cạn lời' },
  { ja: 'ゴーン', vi: 'BOONG', nuance: 'Tiếng chuông chùa, chuông lớn ngân vang' },
  { ja: 'カランコロン', vi: 'LÁCH CÁCH', nuance: 'Guốc gỗ hoặc chuông cửa kêu' },
  { ja: 'カチッ', vi: 'TÁCH', nuance: 'Bật công tắc, đóng chốt' },
  { ja: 'カチリ', vi: 'TÁCH', nuance: 'Khớp khóa, kích hoạt bẫy' },
  { ja: 'ガチャ', vi: 'CẠCH', nuance: 'Vặn tay nắm cửa' },
  { ja: 'バタン', vi: 'SẦM!', nuance: 'Đóng sầm cửa' },
  { ja: 'ギィィ', vi: 'KÉTTT', nuance: 'Cánh cửa rỉ sét mở chậm' },
  { ja: 'ピッ', vi: 'BÍP', nuance: 'Quẹt thẻ, bấm nút điện tử' },
  { ja: 'プルルル', vi: 'RENG RENG', nuance: 'Chuông điện thoại reo' },
  { ja: 'パシャッ', vi: 'TÁCH', nuance: 'Tiếng chụp ảnh' },
  { ja: 'ジリリリ', vi: 'RENG RENG', nuance: 'Đồng hồ báo thức reo gắt' },
  { ja: 'ガタンゴトン', vi: 'XÌNH XỊCH', nuance: 'Tiếng tàu hỏa chạy trên đường ray' },
  { ja: 'ガタン', vi: 'CỘP', nuance: 'Tàu xóc hoặc ghế đổ' },
  { ja: 'ゴソゴソ', vi: 'SOẠT SOẠT', nuance: 'Lục lọi túi, đồ đạc' },
  { ja: 'ペラッ', vi: 'SOẠT', nuance: 'Lật trang sách' },

  { ja: 'シュッ', vi: 'VÚT', nuance: 'Vung kiếm hoặc lướt qua nhanh' },
  { ja: 'ブンッ', vi: 'VỤT!', nuance: 'Vung tay hoặc kiếm tạo gió mạnh' },
  { ja: 'ザッ', vi: 'XOẠT', nuance: 'Bước chân dừng đột ngột, kéo rèm' },
  { ja: 'シュタッ', vi: 'VỤT', nuance: 'Tiếp đất nhanh nhẹn' },
  { ja: 'サッ', vi: 'XOẸT', nuance: 'Nét vẽ nhanh, tránh né gọn' },
  { ja: 'シュパッ', vi: 'XOẸT', nuance: 'Bóng rổ vào lưới, vung kiếm gọn' },
  { ja: 'ビュン', vi: 'VÚT', nuance: 'Lao đi tốc độ cao' },
  { ja: 'ヒュー', vi: 'VÚT', nuance: 'Gió rít hoặc vật bay vọt' },
  { ja: 'パタパタ', vi: 'LỘP ĐỘP', nuance: 'Chạy bước nhỏ vội vã' },
  { ja: 'タタタッ', vi: 'LỘP CỘP', nuance: 'Chạy nhanh trên sàn' },
  { ja: 'ダダダッ', vi: 'RẦM RẬP', nuance: 'Tiếng chạy dồn dập mạnh' },
  { ja: 'コツコツ', vi: 'CỘC CỘC', nuance: 'Tiếng giày gõ nhịp chậm' },
  { ja: 'トコトコ', vi: 'LỆT XỆT', nuance: 'Bước đi lon ton' },
  { ja: 'スタスタ', vi: 'PHĂM PHĂM', nuance: 'Bước đi dứt khoát' },
  { ja: 'フラフラ', vi: 'LOẠNG CHOẠNG', nuance: 'Đi không vững, choáng váng' },
  { ja: 'ヨロヨロ', vi: 'LẢO ĐẢO', nuance: 'Sắp ngã vì kiệt sức' },
  { ja: 'キュッ', vi: 'KÍT', nuance: 'Giày ma sát trên sàn đấu' },
  { ja: 'ピタッ', vi: 'KHỰNG', nuance: 'Dừng lại cái rụp' },
  { ja: 'スッ', vi: 'NHẸ', nuance: 'Giơ tay hoặc bước tới êm ru' },
  { ja: 'バッ', vi: 'PHẮT', nuance: 'Quay đầu hoặc bật dậy tức thì' },
  { ja: 'ズルッ', vi: 'TRƯỢT', nuance: 'Trượt chân ngã' },
  { ja: 'ペコリ', vi: 'CÚI ĐẦU', nuance: 'Cúi chào lễ phép' },
  { ja: 'ギロッ', vi: 'LIẾC SẮC', nuance: 'Lườm sắc lẹm' },
  { ja: 'クルクル', vi: 'XOAY TÍT', nuance: 'Xoay vòng liên tục' },
  { ja: 'バシャッ', vi: 'TỦM!', nuance: 'Nước bắn tung tóe' },
  { ja: 'ガキィン', vi: 'KENG!', nuance: 'Vũ khí va chạm sắc lạnh' },
  { ja: 'キィン', vi: 'CHOANG!', nuance: 'Đỡ đòn kim loại vang dội' },
  { ja: 'カチカチ', vi: 'LÁCH CÁCH', nuance: 'Tiếng kim đan hoặc đồng hồ' },
  { ja: 'カチャカチャ', vi: 'LẠCH CẠCH', nuance: 'Tiếng sửa chữa kim loại, dụng cụ' },
  { ja: 'コンコン', vi: 'CỐC CỐC', nuance: 'Tiếng gõ cửa nhẹ' },
  { ja: 'ゴオオオ', vi: 'ÙÙÙA!', nuance: 'Ngọn lửa hoặc gió gào thét dữ dội' },
  { ja: 'スヤァ', vi: 'KHÒ KHÒ', nuance: 'Ngủ say êm đềm' },
  { ja: 'チュッ', vi: 'CHỤT', nuance: 'Tiếng hôn nhẹ' },

  { ja: 'シーン', vi: 'IM PHĂNG PHẮC', nuance: 'Không gian lặng ngắt như tờ' },
  { ja: 'ゴゴゴゴ', vi: 'ẦM ẦM ẦM', nuance: 'Áp lực nặng nề, rung chuyển' },
  { ja: 'ザワッ', vi: 'XÀO XẠC', nuance: 'Đám đông xôn xao hoặc gió thổi lá' },
  { ja: 'ザワザワ', vi: 'XÔN XAO', nuance: 'Tiếng bàn tán rì rầm' },
  { ja: 'キラッ', vi: 'LÓE SÁNG', nuance: 'Ánh sáng lóe lên, nụ cười chói' },
  { ja: 'キラキラ', vi: 'LẤP LÁNH', nuance: 'Ánh sao, mắt sáng long lanh' },
  { ja: 'ピカッ', vi: 'LOÉ', nuance: 'Tia chớp, đèn flash' },
  { ja: 'ポワン', vi: 'PHỤT SÁNG', nuance: 'Ánh sáng ma pháp bừng lên dịu nhẹ' },
  { ja: 'ふわっ', vi: 'PHẬT', nuance: 'Ánh sáng bừng nhẹ, cảm giác êm dịu' },
  { ja: 'モクモク', vi: 'NGUN NGÚT', nuance: 'Khói bốc lên dày đặc' },
  { ja: 'ユラユラ', vi: 'CHẬP CHỜN', nuance: 'Ngọn lửa hoặc bóng đổ đung đưa' },
  { ja: 'ドヨーン', vi: 'U ÁM', nuance: 'Không khí nặng nề tuyệt vọng' },
  { ja: 'ゾクッ', vi: 'RÙNG MÌNH', nuance: 'Sát khí hoặc ớn lạnh sống lưng' },
  { ja: 'ヒヤッ', vi: 'LẠNH GÁY', nuance: 'Giật thót vì nguy hiểm' },
  { ja: 'ピリピリ', vi: 'CĂNG NHƯ DÂY ĐÀN', nuance: 'Không khí căng thẳng tột độ' },

  { ja: 'ドキッ', vi: 'THÌNH THỊCH', nuance: 'Tim đập mạnh vì bất ngờ hoặc rung động' },
  { ja: 'ドキドキ', vi: 'THÌNH THỊCH', nuance: 'Hồi hộp, tim đập liên hồi' },
  { ja: 'ズキン', vi: 'NHÓI', nuance: 'Đau nhói ở tim hoặc đầu' },
  { ja: 'ビクッ', vi: 'GIẬT MÌNH', nuance: 'Hoảng hốt giật thót' },
  { ja: 'ギクッ', vi: 'CHỘT DẠ', nuance: 'Bị nói trúng tim đen' },
  { ja: 'ハッ', vi: 'SỰC NHỚ', nuance: 'Chợt nhận ra điều gì đó' },
  { ja: 'ガーン', vi: 'SÉT ĐÁNH', nuance: 'Sốc nặng, chết lặng' },
  { ja: 'カッ', vi: 'ĐỎ BỪNG', nuance: 'Đỏ mặt vì ngượng hoặc nổi giận' },
  { ja: 'イラッ', vi: 'TỨC ĐỎ MẶT', nuance: 'Bực mình nổi gân' },
  { ja: 'プルプル', vi: 'RUN BẦN BẬT', nuance: 'Run vì sợ hoặc tức' },
  { ja: 'ニコッ', vi: 'TỦM TỈM', nuance: 'Mỉm cười tươi' },
  { ja: 'ニヤッ', vi: 'CƯỜI KHẨY', nuance: 'Cười nhếch mép đầy ẩn ý' },
  { ja: 'ジトッ', vi: 'NHÌN CHẰM CHẰM', nuance: 'Ánh mắt nghi ngờ chán nản' },
  { ja: 'ポカーン', vi: 'NGÂY NGƯỜI', nuance: 'Đơ mặt không hiểu gì' },
  { ja: 'ホッ', vi: 'THỞ PHÀO', nuance: 'Nhẹ nhõm' },

  { ja: 'ひそひそ', vi: 'THÌ THẦM', nuance: 'Nói nhỏ to sau lưng' },
  { ja: 'ボソッ', vi: 'LẦM BẦM', nuance: 'Nói khẽ một mình' },
  { ja: 'ブツブツ', vi: 'LẨM BẨM', nuance: 'Càm ràm liên tục' },
  { ja: 'クスクス', vi: 'CƯỜI KHÚC KHÍCH', nuance: 'Cười thầm' },
  { ja: 'ふっ', vi: 'Phì.', nuance: 'Bật cười nhẹ trong mũi' },
  { ja: 'はぁ', vi: 'Haizz…', nuance: 'Thở dài' },
  { ja: 'ゴクッ', vi: 'Ực.', nuance: 'Nuốt nước bọt khan' },
  { ja: 'ヒソヒソ', vi: 'XÌ XẦM', nuance: 'Bàn tán nhỏ' },
  { ja: 'ワーワー', vi: 'NHÁO NHÀO', nuance: 'La ó ầm ĩ' },
  { ja: 'ギャーギャー', vi: 'OAI OÁI', nuance: 'La hét ầm ĩ' },

  { ja: 'ざああ', vi: 'RÀO RÀO', nuance: 'Mưa lớn xối xả' },
  { ja: 'ポタッ', vi: 'TÍ TÁCH', nuance: 'Giọt nước hoặc nước mắt rơi' },
  { ja: 'ポツポツ', vi: 'LỘP ĐỘP', nuance: 'Mưa bắt đầu rơi thưa' },
  { ja: 'ビュービュー', vi: 'VI VU', nuance: 'Gió thổi mạnh' },
  { ja: 'ゴロゴロ', vi: 'Ì ẦM', nuance: 'Tiếng sấm rền' },
  { ja: 'パチパチ', vi: 'TÍ TÁCH', nuance: 'Lửa trại cháy nổ lép bép' },
  { ja: 'シューッ', vi: 'XÌII', nuance: 'Hơi nước xì ra' },
  { ja: 'プシュー', vi: 'XÌ HƠI', nuance: 'Cửa tàu đóng mở xả khí' },
  { ja: 'サクッ', vi: 'RỤM', nuance: 'Cắn đồ chiên/bánh giòn tan' },
  { ja: 'シャカシャカ', vi: 'XOÈT XOÈT', nuance: 'Đánh kem, xào nấu nhanh' },
];

const SFX_EXACT_MAP = new Map<string, JvrSfxEntry>(
  JVR_SFX_LEXICON.map(entry => [entry.ja, entry]),
);
const STRIP_SFX_EDGE = /^[!！?？…・〜~。、\s]+|[!！?？…・〜~。、\s]+$/gu;
const SFX_STRIPPED_MAP = new Map<string, JvrSfxEntry>();
for (const entry of JVR_SFX_LEXICON) {
  const key = entry.ja.replace(STRIP_SFX_EDGE, '').replace(/ッ+$/u, '');
  if (!SFX_STRIPPED_MAP.has(key)) SFX_STRIPPED_MAP.set(key, entry);
}

const KANJI = /[\u4e00-\u9faf\u3400-\u4dbf]/u;
const KANA_ONLY_CHARS = /^[\u3041-\u3096\u30a1-\u30faーッ!！?？…・〜~\s]+$/u;
const JVR_SFX_VI_SET = new Set(JVR_SFX_LEXICON.map(entry => entry.vi.trim().toLowerCase()));
const LAUGH_OR_INTERJECTION = new Set([
  'a', 'à', 'á', 'ơ', 'ư', 'ha', 'hi', 'hu', 'hê', 'hô', 'hà', 'hì', 'khà', 'không', 'khoan', 'đừng', 'đợi', 'ầm',
]);
const LAUGH_WORDS = new Set(['ha', 'hi', 'hu', 'hê', 'hô', 'hà', 'hì', 'khà']);

/** Clean minor formatting/punctuation noise produced by local models. */
export function cleanJvrTranslationText(text: string): string {
  let out = text.trim().replace(/\s+/gu, ' ');
  if (out.length >= 2 && out.startsWith('"') && out.endsWith('"') && out.slice(1, -1).indexOf('"') === -1) {
    out = out.slice(1, -1).trim();
  }
  return out
    .replace(/\.{4,}/gu, '…')
    .replace(/!{4,}/gu, '!!')
    .replace(/\?{4,}/gu, '??')
    .trim();
}

function isShortKanaSfxSource(jaSource: string): boolean {
  const trimmed = jaSource.trim();
  if (!trimmed || trimmed.length > 12 || KANJI.test(trimmed) || !KANA_ONLY_CHARS.test(trimmed)) {
    return false;
  }
  const kanaCount = trimmed.match(/[\u3041-\u3096\u30a1-\u30faー]/gu)?.length ?? 0;
  return kanaCount >= 2;
}

/** Detect degenerate word, phrase, or syllable repetition loops in a Vietnamese line. */
export function hasJvrRepetitionDefect(viText: string, jaSource = ''): boolean {
  const cleaned = cleanJvrTranslationText(viText);
  if (!cleaned) return false;
  const lower = cleaned.toLowerCase();
  if (JVR_SFX_VI_SET.has(lower)) return false;

  const jaTrim = jaSource.trim();
  const jaHasTriple = /(.)\1{2,}|(.{2,3})\2{2,}/u.test(jaTrim);
  const jaHasDupClause = /(.{4,})\1/u.test(jaTrim);
  const jaHasLaugh = /ハ{2,}|フ{2,}|ホ{2,}|アハ|クス|はは|ふふ|わは|あは|くす|へへ|笑/u.test(jaTrim);

  if (/(\p{L})\1{5,}/iu.test(cleaned)) return true;
  if (!jaHasLaugh && /(\p{L}{2,4})\1{3,}/iu.test(cleaned)) return true;

  const tokens = lower.match(/\p{L}+/gu) ?? [];
  if (!tokens.length) return false;

  const shortSfx = isShortKanaSfxSource(jaSource) && tokens.length <= 4;
  const uppercaseSfx = cleaned === cleaned.toUpperCase();
  let run = 1;
  for (let i = 1; i < tokens.length; i++) {
    if (tokens[i] === tokens[i - 1]) {
      run++;
      if (run >= 4) return true;
      const tok = tokens[i];
      const laughOk = jaHasLaugh && LAUGH_WORDS.has(tok);
      const sfxOk = (tok === 'ầm' && tokens.length <= 4 && uppercaseSfx) || shortSfx;
      if (run >= 3 && !(jaHasTriple && LAUGH_OR_INTERJECTION.has(tok)) && !laughOk && !sfxOk) {
        return true;
      }
    } else {
      run = 1;
    }
  }

  // Repeated 2-word phrases occurring 3+ times consecutively
  for (let i = 0; i + 5 < tokens.length; i++) {
    if (
      tokens[i] === tokens[i + 2] &&
      tokens[i + 1] === tokens[i + 3] &&
      tokens[i] === tokens[i + 4] &&
      tokens[i + 1] === tokens[i + 5]
    ) {
      return true;
    }
  }

  // Repeated 2-word near-repeats bridged by one connector word (e.g. "hôm nay của hôm nay")
  for (let i = 0; i + 4 < tokens.length; i++) {
    if (
      NEAR_REPEAT_CONNECTORS.has(tokens[i + 2]) &&
      tokens[i] === tokens[i + 3] &&
      tokens[i + 1] === tokens[i + 4]
    ) {
      return true;
    }
  }

  // Repeated 3-8 word phrases occurring 2+ times consecutively
  if (!jaHasDupClause) {
    for (let len = 3; len <= 8; len++) {
      for (let i = 0; i + 2 * len <= tokens.length; i++) {
        let match = true;
        for (let k = 0; k < len; k++) {
          if (tokens[i + k] !== tokens[i + len + k]) {
            match = false;
            break;
          }
        }
        if (match) return true;
      }
    }
  }

  if (tokens.length >= 10) {
    const uniqueRatio = new Set(tokens).size / tokens.length;
    if (uniqueRatio < 0.42) return true;
  }

  return false;
}

/** Detect English sentences or untranslated ASCII clauses inside Vietnamese output. */
export function hasJvrEnglishLeak(viText: string): boolean {
  const cleaned = cleanJvrTranslationText(viText);
  if (!cleaned) return false;
  const words = cleaned.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < 4) return false;
  if (!/[^\u0000-\u007f]/u.test(cleaned) && cleaned !== cleaned.toUpperCase()) {
    return true;
  }
  let enHits = 0;
  for (const w of words) {
    if (ENGLISH_FUNCTION_WORDS.has(w)) {
      enHits++;
      if (enHits >= 2) return true;
    }
  }
  return false;
}

/** Detect untranslated Japanese romaji interjections inside Vietnamese dialogue. */
export function hasJvrRomajiDialogueLeak(viText: string): boolean {
  return JVR_ROMAJI_DIALOGUE_LEAK.test(viText);
}

/** Collapse accidental decoder word, syllable, or clause loops while keeping valid manga phrasing intact. */
export function repairJvrTranslationText(viText: string, jaSource = ''): string {
  let s = cleanJvrTranslationText(viText);
  if (!s) return '';

  s = s.replace(/(\p{L})\1{5,}/giu, match => [...match].slice(0, 3).join(''));

  const jaTrim = jaSource.trim();
  const jaHasTriple = /(.)\1{2,}|(.{2,3})\2{2,}/u.test(jaTrim);
  const jaHasDupClause = /(.{4,})\1/u.test(jaTrim);
  const jaHasLaugh = /ハ{2,}|フ{2,}|ホ{2,}|アハ|クス|はは|ふふ|わは|あは|くす|へへ|笑/u.test(jaTrim);
  const shortKana = isShortKanaSfxSource(jaSource);

  if (!jaHasLaugh) {
    s = s.replace(/\p{L}+/gu, token => {
      let cur = token;
      for (;;) {
        const next = cur.replace(/(\p{L}{2,4})\1{3,}/iu, '$1');
        if (next === cur) return next;
        cur = next;
      }
    });
  }

  if (!jaHasDupClause) {
    for (;;) {
      const spans = [...s.matchAll(/\p{L}+/gu)].map(m => ({
        lower: m[0].toLowerCase(),
        end: (m.index ?? 0) + m[0].length,
      }));
      let replaced = false;
      for (let n = 8; n >= 3 && !replaced; n--) {
        for (let start = 0; start + n * 2 <= spans.length; start++) {
          let match = true;
          for (let k = 0; k < n; k++) {
            if (spans[start + k].lower !== spans[start + n + k].lower) {
              match = false;
              break;
            }
          }
          if (match) {
            s = s.slice(0, spans[start + n - 1].end) + s.slice(spans[start + n * 2 - 1].end);
            replaced = true;
            break;
          }
        }
      }
      if (!replaced) break;
    }
  }

  for (;;) {
    const spans = [...s.matchAll(/\p{L}+/gu)].map(m => ({
      lower: m[0].toLowerCase(),
      end: (m.index ?? 0) + m[0].length,
    }));
    const shortSfx = shortKana && spans.length <= 4;
    const uppercaseSfx = s === s.toUpperCase();
    let replaced = false;
    for (let i = 0; i < spans.length; ) {
      let j = i + 1;
      while (j < spans.length && spans[j].lower === spans[i].lower) j++;
      const run = j - i;
      if (run >= 3) {
        const word = spans[i].lower;
        const laughTok = LAUGH_WORDS.has(word);
        const interjection = LAUGH_OR_INTERJECTION.has(word) || laughTok;
        const sfxOk = (word === 'ầm' && spans.length <= 4 && uppercaseSfx) || shortSfx;
        const exempt = run < 4 && ((jaHasTriple && interjection) || (jaHasLaugh && laughTok) || sfxOk);
        if (!exempt) {
          const keepEnd = ((jaHasTriple && interjection) || (jaHasLaugh && laughTok) || sfxOk)
            ? spans[i + 2].end
            : spans[i].end;
          s = s.slice(0, keepEnd) + s.slice(spans[j - 1].end);
          replaced = true;
          break;
        }
      }
      i = j;
    }
    if (!replaced) break;
  }

  // Collapse bridged 2-word near-repeats ("hôm nay của hôm nay" -> "hôm nay")
  for (;;) {
    const spans = [...s.matchAll(/\p{L}+/gu)].map(m => ({
      lower: m[0].toLowerCase(),
      end: (m.index ?? 0) + m[0].length,
    }));
    let replaced = false;
    for (let i = 0; i + 4 < spans.length; i++) {
      if (
        NEAR_REPEAT_CONNECTORS.has(spans[i + 2].lower) &&
        spans[i].lower === spans[i + 3].lower &&
        spans[i + 1].lower === spans[i + 4].lower
      ) {
        s = s.slice(0, spans[i + 1].end) + s.slice(spans[i + 4].end);
        replaced = true;
        break;
      }
    }
    if (!replaced) break;
  }

  return cleanJvrTranslationText(s);
}

/** Check single-line and cross-bubble copy-paste repetition defects across a page. */
export function hasJvrPageRepetitionDefect(
  translations: Record<string, string>,
  source: Record<string, string>,
): boolean {
  const seenOutputs = new Map<string, Set<string>>();
  for (const [key, vi] of Object.entries(translations)) {
    const ja = source[key] ?? '';
    if (hasJvrRepetitionDefect(vi, ja)) return true;
    const normVi = cleanJvrTranslationText(vi).toLowerCase();
    const normJa = ja.trim();
    if (normVi.length >= 6 && normJa) {
      const jaSet = seenOutputs.get(normVi) ?? new Set<string>();
      jaSet.add(normJa);
      seenOutputs.set(normVi, jaSet);
      if (jaSet.size >= 3) return true;
    }
  }
  return false;
}

const JA_PRONOUN_CUES: readonly { match: RegExp; hint: string }[] = [
  { match: /お姉ちゃん|姉さん|姉貴|お姉様/u, hint: 'Chị ruột (お姉ちゃん/姉さん): xưng nhất quán "chị – em" (KHÔNG dùng "tớ" hay "tôi")' },
  { match: /お兄ちゃん|兄さん|兄ちゃん|兄貴|お兄様/u, hint: 'Anh ruột (お兄ちゃん/兄さん): xưng nhất quán "anh – em" (KHÔNG dùng "tớ" hay "tôi")' },
  { match: /お義兄さん|お義姉さん/u, hint: 'Anh/chị dâu rể (お義兄さん/お義姉さん): xưng "em – anh rể / chị dâu"' },
  { match: /先輩/u, hint: 'Đàn anh/đàn chị (先輩): gọi tự nhiên "anh / chị" (xưng "em"), KHÔNG dịch cứng "Tiền bối"' },
  { match: /師匠/u, hint: 'Sư phụ (師匠): PHẢI gọi "sư phụ", đệ tử xưng "con / trò – sư phụ", KHÔNG đổi thành "thầy"' },
  { match: /先生/u, hint: 'Thầy/cô giáo (先生): xưng "em / con – thầy / cô"' },
  { match: /お母さん|母さん|ママ|お父さん|父さん|パパ/u, hint: 'Gia đình: xưng "con – mẹ / bố", tránh "tôi"' },
  { match: /おじいちゃん|おばあちゃん/u, hint: 'Ông bà: xưng "cháu – ông / bà", KHÔNG dùng "tôi"' },
  { match: /おじさん|おばさん/u, hint: 'Cô/dì/chú/bác (おじさん/おばさん): gọi "dì / cô / chú / bác", tự xưng "cháu", KHÔNG dùng "tôi"' },
  { match: /陛下/u, hint: 'Hoàng đế/Quốc vương (陛下): PHẢI gọi "bệ hạ", bề tôi tự xưng "thần", đáp lệnh "Tuân chỉ!"' },
  { match: /殿下/u, hint: 'Hoàng tử/Công chúa (殿下): PHẢI gọi "điện hạ", tự xưng "thần"' },
  { match: /お嬢様|若様|旦那様/u, hint: 'Chủ – tớ/quý tộc (お嬢様/若様/旦那様): "tiểu thư / thiếu gia / lão gia – tôi / thần"' },
  { match: /姫様|様/u, hint: 'Tôn kính/quý tộc (様): "tôi / thần – tiểu thư / ngài / công chúa"' },
  { match: /お前|てめえ|貴様/u, hint: 'Giọng cộc cằn/đối đầu (お前/てめえ/貴様): dùng "tao – mày" hoặc "ta – ngươi", tránh "bạn / cậu"' },
  { match: /あいつ|こいつ|そいつ/u, hint: 'Ngôi 3 thân mật/suồng sã (あいつ/こいつ): dịch theo vai vế người nói ("cậu ấy / hắn / thằng đó / nhỏ đó"), tránh dịch cứng "anh ta / cô ta"' },
  { match: /俺/u, hint: 'Ngôi 1 nam thân mật/suồng sã (俺): "tớ", "tao", "anh" hoặc "tôi" tùy quan hệ' },
  { match: /僕/u, hint: 'Ngôi 1 nam nhẹ nhàng/lịch sự (僕): "tớ", "mình", "em" hoặc "tôi"' },
  { match: /わし|拙者|余|朕/u, hint: 'Ngôi 1 cổ phong/trưởng bối (わし/拙者/朕): "ta", "lão phu", "tại hạ", "trẫm"' },
  { match: /そっち|こっち/u, hint: 'そっち/こっち: đổi sang đại từ người đối diện ("chị / em / anh / cậu / cháu"), TUYỆT ĐỐI KHÔNG dịch "bên đó / bên này"' },
];

/** Scan current page Japanese lines for relationship/register cues to anchor Vietnamese pronouns. */
export function detectJvrJaPronounCues(source: Record<string, string>): string[] {
  const joined = Object.values(source).join('\n');
  if (!joined.trim()) return [];
  const hits: string[] = [];
  for (const cue of JA_PRONOUN_CUES) {
    if (cue.match.test(joined)) {
      hits.push(`- ${cue.hint}`);
      if (hits.length >= 8) break;
    }
  }
  return hits;
}

export function isJvrRomajiSfxLeak(text: string): boolean {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/^[!?…~.\s]+|[!?…~.\s]+$/gu, '')
    .replace(/\s+/gu, ' ')
    .replace(/-+/gu, '-');
  if (!normalized) return false;
  return JVR_ROMAJI_BLACKLIST_SET.has(normalized) || JVR_ROMAJI_STRETCHED.test(normalized);
}

export function lookupJvrSfxHints(
  source: Record<string, string>,
  sfxKeys: readonly string[],
): string[] {
  const sfxKeySet = new Set(sfxKeys);
  const hints: string[] = [];
  const seen = new Set<string>();
  for (const [key, rawJa] of Object.entries(source)) {
    const ja = rawJa.trim();
    if (!ja) continue;
    const isShortKana = ja.length <= 10 && !KANJI.test(ja) && KANA_ONLY_CHARS.test(ja);
    if (!sfxKeySet.has(key) && !isShortKana) continue;
    const stripped = ja.replace(STRIP_SFX_EDGE, '');
    const strippedNoStop = stripped.replace(/ッ+$/u, '');
    const entry =
      SFX_EXACT_MAP.get(ja) ??
      SFX_EXACT_MAP.get(stripped) ??
      SFX_STRIPPED_MAP.get(strippedNoStop);
    if (!entry) continue;
    const hintKey = `${key}:${entry.ja}`;
    if (seen.has(hintKey)) continue;
    seen.add(hintKey);
    hints.push(`- ${key} (${ja}) → ${entry.vi} (${entry.nuance})`);
    if (hints.length >= 12) break;
  }
  return hints;
}

interface PronounRegisterDef {
  readonly id: string;
  readonly label: string;
  readonly strongLockable: boolean;
  readonly intimateOrKinship: boolean;
  readonly self: readonly string[];
  readonly other: readonly string[];
}

// Ported 15-register taxonomy from lilyzono-rs/manga-ja-vi/src/pronouns.rs
const VIETNAMESE_PRONOUN_REGISTERS: readonly PronounRegisterDef[] = [
  {
    id: 'than-be-ha',
    label: 'thần / trẫm – bệ hạ / điện hạ',
    strongLockable: true,
    intimateOrKinship: true,
    self: ['thần', 'trẫm', 'hạ thần', 'vi thần', 'thần thiếp'],
    other: ['bệ hạ', 'điện hạ', 'hoàng thượng', 'vương gia', 'công chúa', 'khanh'],
  },
  {
    id: 'tai-ha-cac-ha',
    label: 'tại hạ / sư đệ / sư muội – các hạ / sư huynh / sư tỷ / sư phụ',
    strongLockable: true,
    intimateOrKinship: true,
    self: ['tại hạ', 'lão phu', 'sư đệ', 'sư muội', 'đồ nhi'],
    other: ['các hạ', 'sư huynh', 'sư tỷ', 'sư phụ', 'tiền bối', 'tiểu tử'],
  },
  {
    id: 'tao-may',
    label: 'tao – mày',
    strongLockable: true,
    intimateOrKinship: true,
    self: ['tao', 'tụi tao', 'bọn tao', 'bố mày'],
    other: ['mày', 'tụi mày', 'bọn mày'],
  },
  {
    id: 'ta-nguoi',
    label: 'ta – ngươi / mi',
    strongLockable: true,
    intimateOrKinship: true,
    self: ['ta'],
    other: ['ngươi', 'mi', 'nhà ngươi'],
  },
  {
    id: 'to-cau',
    label: 'tớ / mình – cậu',
    strongLockable: true,
    intimateOrKinship: true,
    self: ['tớ', 'mình', 'bọn tớ', 'bọn mình'],
    other: ['cậu', 'các cậu', 'bồ'],
  },
  {
    id: 'toi-cau',
    label: 'tôi – cậu',
    strongLockable: true,
    intimateOrKinship: false,
    self: ['tôi'],
    other: ['cậu'],
  },
  {
    id: 'thay-co-tro',
    label: 'em / trò – thầy / cô',
    strongLockable: true,
    intimateOrKinship: true,
    self: ['em', 'trò', 'con'],
    other: ['thầy', 'cô giáo', 'thầy giáo', 'sư phụ'],
  },
  {
    id: 'chau-ong-ba',
    label: 'cháu – ông / bà',
    strongLockable: true,
    intimateOrKinship: true,
    self: ['cháu'],
    other: ['ông', 'bà', 'ông ơi', 'bà ơi'],
  },
  {
    id: 'chau-chu-bac-co',
    label: 'cháu – chú / bác / cô / dì',
    strongLockable: true,
    intimateOrKinship: true,
    self: ['cháu'],
    other: ['chú', 'bác', 'cô', 'dì'],
  },
  {
    id: 'con-bo-me',
    label: 'con – bố / mẹ',
    strongLockable: true,
    intimateOrKinship: true,
    self: ['con'],
    other: ['bố', 'mẹ', 'ba', 'má', 'cha', 'mẹ ơi', 'bố ơi'],
  },
  {
    id: 'chi-em',
    label: 'chị – em',
    strongLockable: true,
    intimateOrKinship: true,
    self: ['chị', 'chị ơi'],
    other: ['em', 'em ơi'],
  },
  {
    id: 'anh-em',
    label: 'anh – em',
    strongLockable: true,
    intimateOrKinship: true,
    self: ['anh', 'anh ơi'],
    other: ['em', 'em ơi'],
  },
  {
    id: 'toi-anh-chi',
    label: 'tôi – anh / chị / cô / ông / ngài / bạn',
    strongLockable: true,
    intimateOrKinship: false,
    self: ['tôi'],
    other: ['anh', 'chị', 'cô', 'ông', 'ngài', 'bạn'],
  },
];

function collectViTermCounts(lines: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const raw of lines) {
    const text = raw.trim().toLowerCase();
    if (!text) continue;
    const tokens = text.match(/\p{L}+/gu) ?? [];
    if (!tokens.length) continue;
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      // Exclude plural "chúng ta" from counting as archaic singular "ta".
      if (tok === 'ta' && i > 0 && tokens[i - 1] === 'chúng') continue;
      counts.set(tok, (counts.get(tok) ?? 0) + 1);
      if (i + 1 < tokens.length) {
        const bg = `${tok} ${tokens[i + 1]}`;
        counts.set(bg, (counts.get(bg) ?? 0) + 1);
      }
    }
  }
  return counts;
}

function classifyLinesRegisters(lines: readonly string[]): { def: PronounRegisterDef; score: number }[] {
  const counts = collectViTermCounts(lines);
  const hits: { def: PronounRegisterDef; score: number }[] = [];
  const hasToi = (counts.get('tôi') ?? 0) > 0;
  const hasTao = (counts.get('tao') ?? 0) > 0;
  const singleAnchorHits = new Set<string>();
  if ((counts.get('bệ hạ') ?? 0) > 0 || (counts.get('điện hạ') ?? 0) > 0 || (counts.get('trẫm') ?? 0) > 0) {
    singleAnchorHits.add('than-be-ha');
  }
  if ((counts.get('sư phụ') ?? 0) > 0 || (counts.get('thầy ơi') ?? 0) > 0 || (counts.get('cô giáo') ?? 0) > 0) {
    singleAnchorHits.add('thay-co-tro');
  }
  if ((counts.get('ông ơi') ?? 0) > 0 || (counts.get('bà ơi') ?? 0) > 0) {
    singleAnchorHits.add('chau-ong-ba');
  }
  if (
    (counts.get('cô ơi') ?? 0) > 0 ||
    (counts.get('chú ơi') ?? 0) > 0 ||
    (counts.get('dì ơi') ?? 0) > 0 ||
    (counts.get('bác ơi') ?? 0) > 0
  ) {
    singleAnchorHits.add('chau-chu-bac-co');
  }
  if ((counts.get('mẹ ơi') ?? 0) > 0 || (counts.get('bố ơi') ?? 0) > 0 || (counts.get('cha ơi') ?? 0) > 0) {
    singleAnchorHits.add('con-bo-me');
  }
  if (
    (counts.get('chị ơi') ?? 0) > 0 ||
    ((counts.get('chị') ?? 0) > 0 && !hasToi && (counts.get('anh') ?? 0) === 0)
  ) {
    singleAnchorHits.add('chi-em');
  }
  if ((counts.get('anh ơi') ?? 0) > 0 && !hasToi) {
    singleAnchorHits.add('anh-em');
  }

  for (const def of VIETNAMESE_PRONOUN_REGISTERS) {
    if (def.id === 'to-cau' && (hasToi || hasTao)) continue;
    if ((def.id === 'chi-em' || def.id === 'anh-em') && hasToi) continue;
    const selfCount = def.self.reduce((sum, w) => sum + (counts.get(w) ?? 0), 0);
    const otherCount = def.other.reduce((sum, w) => sum + (counts.get(w) ?? 0), 0);
    if (selfCount > 0 && otherCount > 0) {
      hits.push({ def, score: selfCount + otherCount });
    } else if (singleAnchorHits.has(def.id)) {
      hits.push({ def, score: 1 });
    }
  }
  return hits;
}

const SELF_NAME_PREFIX_GUARD = new Set(['cậu', 'cô', 'em', 'đứa', 'thằng', 'con', 'nhỏ']);
const SELF_NAME_VERBS = new Set([
  'được', 'muốn', 'thích', 'không', 'cũng', 'sẽ', 'đã', 'biết', 'vẽ', 'ngoan', 'đi', 'làm', 'ăn', 'hứa', 'xin',
]);

function hasJvrSelfName(lines: readonly string[]): boolean {
  for (const raw of lines) {
    const words = raw.match(/\p{L}+/gu) ?? [];
    for (let i = 0; i < words.length; i++) {
      if (words[i].toLowerCase() !== 'bé') continue;
      const prev = i > 0 ? words[i - 1].toLowerCase() : '';
      if (SELF_NAME_PREFIX_GUARD.has(prev)) continue;
      const next = words[i + 1];
      if (!next) continue;
      if (SELF_NAME_VERBS.has(next.toLowerCase()) || /^\p{Lu}/u.test(next)) {
        return true;
      }
    }
  }
  return false;
}

export function classifyJvrPronounRegisters(lines: readonly string[]): string[] {
  const ids = classifyLinesRegisters(lines).map(item => item.def.id);
  if (hasJvrSelfName(lines) && !ids.includes('self-name')) {
    ids.push('self-name');
  }
  return ids.length ? ids : ['neutral'];
}

function rankChapterRegisters(pages: readonly PageState[]): { def: PronounRegisterDef; score: number }[] {
  const recent = pages.slice(-6);
  const scores = new Map<string, { def: PronounRegisterDef; score: number }>();
  for (let i = 0; i < recent.length; i++) {
    const weight = i >= recent.length - 2 ? 2 : 1;
    const lines = recent[i].entries.map(e => e.translation ?? '').filter(Boolean);
    for (const hit of classifyLinesRegisters(lines)) {
      const prev = scores.get(hit.def.id);
      const added = hit.score * weight;
      scores.set(hit.def.id, { def: hit.def, score: (prev?.score ?? 0) + added });
    }
  }
  return [...scores.values()].sort(
    (a, b) =>
      b.score - a.score ||
      Number(b.def.id !== 'toi-anh-chi') - Number(a.def.id !== 'toi-anh-chi'),
  );
}

export function summarizeJvrPronounLock(pages: readonly PageState[]): string[] {
  return rankChapterRegisters(pages)
    .filter(item => item.def.strongLockable)
    .slice(0, 4)
    .map(item => item.def.label);
}

const KINSHIP_OR_PEER_JA =
  /お姉ちゃん|お兄ちゃん|姉さん|兄さん|おばさん|おじさん|おばあちゃん|おじいちゃん|先輩|お母さん|お父さん|俺|僕/u;
const COLD_SHIFT_JA = /結構です|君には|もういい|他人行儀/u;
const NON_TOI_REGISTERS = new Set([
  'chi-em', 'anh-em', 'con-bo-me', 'chau-ong-ba', 'chau-chu-bac-co',
  'thay-co-tro', 'tao-may', 'than-be-ha', 'tai-ha-cac-ha',
]);

function inferRegisterFromGuide(guide?: string): PronounRegisterDef | undefined {
  const g = guide?.trim().toLowerCase();
  if (!g) return undefined;
  const rules: readonly [RegExp, string][] = [
    [/tao\s*[–-]\s*mày|mày\s*[–-]\s*tao/u, 'tao-may'],
    [/bệ hạ|điện hạ|trẫm/u, 'than-be-ha'],
    [/tại hạ|các hạ|lão phu|thiếu gia|tiểu tử/u, 'tai-ha-cac-ha'],
    [/sư phụ|thầy\s*[–-]\s*(?:em|trò|con)|cô\s*[–-]\s*(?:em|trò)/u, 'thay-co-tro'],
    [/cháu\s*[–-]\s*(?:dì|cô|chú|bác)|(?:dì|cô|chú|bác)\s*[–-]\s*cháu/u, 'chau-chu-bac-co'],
    [/cháu\s*[–-]\s*(?:ông|bà)|(?:ông|bà)\s*[–-]\s*cháu/u, 'chau-ong-ba'],
    [/con\s*[–-]\s*(?:mẹ|bố|cha|ba|má)|(?:mẹ|bố|cha)\s*[–-]\s*con/u, 'con-bo-me'],
    [/chị\s*[–-]\s*em|em\s*[–-]\s*chị/u, 'chi-em'],
    [/anh\s*[–-]\s*em|em\s*[–-]\s*anh/u, 'anh-em'],
    [/tớ\s*[–-]\s*cậu|mình\s*[–-]\s*cậu|cậu\s*[–-]\s*tớ/u, 'to-cau'],
    [/ta\s*[–-]\s*ngươi|ngươi\s*[–-]\s*ta/u, 'ta-nguoi'],
  ];
  for (const [pattern, id] of rules) {
    if (pattern.test(g)) {
      return VIETNAMESE_PRONOUN_REGISTERS.find(r => r.id === id);
    }
  }
  return undefined;
}

/** Detect pronoun drift or robotic literal wording compared against established chapter registers. */
export function detectJvrPronounDrift(
  pages: readonly PageState[],
  translations: Record<string, string>,
  source: Record<string, string>,
  guide?: string,
): string | null {
  const ranked = pages.length ? rankChapterRegisters(pages) : [];
  const dominant = ranked[0]?.def ?? inferRegisterFromGuide(guide);
  const currVi = Object.values(translations);
  const currJa = Object.values(source);
  const joinedViLower = currVi.join('\n').toLowerCase();
  const joinedCurrJa = currJa.join('\n');
  const guideLower = (guide ?? '').toLowerCase();

  // Direct Japanese honorific/title anchors
  if (
    joinedCurrJa.includes('陛下') &&
    !/(?<!\p{L})(?:bệ hạ|hoàng thượng)(?!\p{L})/u.test(joinedViLower)
  ) {
    return 'Thoại có "陛下": PHẢI gọi "bệ hạ" và bề tôi tự xưng "thần".';
  }
  if (
    joinedCurrJa.includes('殿下') &&
    !/(?<!\p{L})điện hạ(?!\p{L})/u.test(joinedViLower)
  ) {
    return 'Thoại có "殿下": PHẢI gọi "điện hạ" và tự xưng "thần".';
  }
  if (
    joinedCurrJa.includes('師匠') &&
    !/(?<!\p{L})sư phụ(?!\p{L})/u.test(joinedViLower)
  ) {
    return 'Thoại có "師匠": PHẢI gọi "sư phụ" (xưng "con / trò"), KHÔNG đổi thành "thầy".';
  }
  if (
    joinedCurrJa.includes('先輩') &&
    !guideLower.includes('tiền bối') &&
    /(?<!\p{L})tiền bối(?!\p{L})/u.test(joinedViLower)
  ) {
    return 'Không dịch cứng "Tiền bối" cho 先輩; hãy gọi tự nhiên "anh / chị" (xưng "em").';
  }
  if (
    /お姉ちゃん|お兄ちゃん|姉さん|兄さん/u.test(joinedCurrJa) &&
    !guideLower.includes('tớ') &&
    /(?<!\p{L})(?:chị|anh)(?!\p{L})/u.test(joinedViLower) &&
    /(?<!\p{L})tớ(?!\p{L})/u.test(joinedViLower)
  ) {
    return 'Đang nói chuyện anh/chị – em ruột: dùng nhất quán "em – anh/chị", KHÔNG dùng "tớ".';
  }

  const hasKinshipOrPeerJa =
    KINSHIP_OR_PEER_JA.test(joinedCurrJa) ||
    pages.some(p => p.entries.some(e => KINSHIP_OR_PEER_JA.test(e.ja)));
  const currHits = classifyLinesRegisters(currVi).map(h => h.def.id);

  if (
    currJa.some(ja => ja.includes('そっち') || ja.includes('こっち')) &&
    currVi.some(vi => /(?<!\p{L})(?:bên đó|bên này)(?!\p{L})/iu.test(vi)) &&
    (Boolean(dominant?.intimateOrKinship) || hasKinshipOrPeerJa) &&
    (!dominant || !currHits.includes(dominant.id))
  ) {
    return `Chứa từ dịch cứng "bên đó/bên này" cho そっち/こっち thay vì xưng hô "${dominant?.label ?? 'nhân vật'}" đang dùng.`;
  }

  const hasMultiPairGuide = (guide?.match(/xưng hô\s*:/giu) ?? []).length >= 2;
  if (!dominant || hasMultiPairGuide) return null;

  const hasRoboticBan = currVi.some(vi => {
    const stripped = vi
      .toLowerCase()
      .replace(/(?<!\p{L})(?:bạn bè|bạn học|bạn thân|bạn cùng|kết bạn|người bạn)(?!\p{L})/gu, '');
    return /(?<!\p{L})bạn(?!\p{L})/u.test(stripped);
  });
  if (dominant.intimateOrKinship && hasRoboticBan && !currHits.includes(dominant.id)) {
    return `Tránh đại từ "bạn" gượng gạo khi cặp nhân vật đang xưng hô "${dominant.label}".`;
  }

  if (
    NON_TOI_REGISTERS.has(dominant.id) &&
    !/(?<!\p{L})tôi(?!\p{L})/u.test(guideLower) &&
    !COLD_SHIFT_JA.test(joinedCurrJa) &&
    !currHits.includes(dominant.id) &&
    /(?<!\p{L})tôi(?!\p{L})/u.test(joinedViLower)
  ) {
    return `Tránh dùng "tôi" xa cách khi ngữ cảnh đang xưng hô "${dominant.label}".`;
  }

  const hasPoliteShiftCue = currJa.some(ja => /です|ます|あなた|君には/u.test(ja));
  if (
    pages.length > 0 &&
    dominant.intimateOrKinship &&
    dominant.id !== 'to-cau' &&
    !hasPoliteShiftCue &&
    !currHits.includes(dominant.id) &&
    currHits.includes('toi-anh-chi')
  ) {
    return `Bị trôi từ "${dominant.label}" sang "tôi – anh/chị/bạn" xa cách dù không có chuyển ngữ cảnh.`;
  }

  return null;
}

export function buildJvrSystemPrompt(opts: {
  panels: string;
  sfxKeys: readonly string[];
  sfxHints: readonly string[];
  pronounLock: readonly string[];
  jaCues?: readonly string[];
  chapterGlossary: readonly string[];
  guide?: string;
  correction?: string;
}): string {
  return [
    'Bạn là dịch giả manga Nhật → Việt (Vietnamese). Chỉ dịch đúng phần thoại/từ tượng thanh tiếng Nhật trong JSON hiện tại sang tiếng Việt tự nhiên, giữ nguyên khóa JSON.',
    'TUYỆT ĐỐI không viết tiếng Anh, không chép hướng dẫn/tên mục vào lời thoại, không gắn đuôi -san/-kun/-chan/-sama vào bản dịch, và không phiên âm romaji như Yaba, Kuso, Doki, Ko-on, Shiin (dịch やばっ thành "Nguy rồi" / "Chết rồi").',
    'Giữ xưng hô nhất quán theo ngữ cảnh và khung truyện (anh/chị/em, tớ/cậu, tao/mày, con/bố/mẹ, cháu/ông/bà, cháu/chú/bác/cô/dì, em/con – thầy/cô/sư phụ, thần – bệ hạ/điện hạ, tại hạ – các hạ, ta – ngươi); KHÔNG dùng "bạn" gượng gạo với người thân/bạn bè, đổi そっち/こっち thành ngôi nhân vật thay cho "bên đó".',
    'Dịch ngắn gọn đúng bóng thoại; KHÔNG lặp từ, lặp âm hoặc lặp câu; dịch từ tượng thanh sang tiếng Việt (ĐOÀNG, RẦM, CẠCH, KÉT, THÌNH THỊCH, RÀO RÀO, XOẸT, VÚT, BỐP, LỘP CỘP, XÀO XẠC).',
    ...(opts.panels ? [opts.panels] : []),
    ...(opts.sfxKeys.length
      ? [`Khóa hiệu ứng âm thanh / chữ nền (SFX): ${opts.sfxKeys.join(', ')}. Dịch thành tiếng động/chữ nền tiếng Việt ngắn gọn.`]
      : []),
    ...(opts.sfxHints.length
      ? ['[JVR SFX Lexicon Hints]\n' + opts.sfxHints.join('\n')]
      : []),
    'Chỉ trả về DUY NHẤT một JSON object hợp lệ khớp đúng tất cả khóa đầu vào, không lời giải thích hay markdown.',
    ...(opts.pronounLock.length
      ? ['[Active Pronoun Lock]\nGiữ đúng cặp xưng hô từ các trang trước:\n' + opts.pronounLock.map(pair => '- ' + pair).join('\n')]
      : []),
    ...(opts.jaCues?.length
      ? ['[Japanese Pronoun & Address Cues]\n' + opts.jaCues.join('\n')]
      : []),
    ...(opts.chapterGlossary.length ? ['[Chapter recurring terms]\n' + opts.chapterGlossary.join('\n')] : []),
    ...(opts.guide ? ['[Ràng buộc xưng hô & thuật ngữ]:\n' + opts.guide] : []),
    ...(opts.correction ? ['[Correction]\nLần dịch trước bị lỗi cần sửa ngay: ' + opts.correction] : []),
  ].join('\n');
}
