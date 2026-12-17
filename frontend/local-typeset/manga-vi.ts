import { VI_COMPOUNDS } from './vi-compounds.js';

// Keep the page fitter in charge of geometry. Only move breaks between whole
// words at the fitted size, retaining the row count and the original ink budget.
const weakEnd = new Set('của với và từ để vì mà những các một đang sẽ đã khi nếu cho tại về được rất là cái bị phải'.split(' '));
const joined = new Set([
  'có thể', 'không thể', 'không phải', 'cô ấy', 'anh ấy', 'bọn họ', 'chúng ta', 'chúng tôi',
  'tất cả', 'mọi người', 'bao giờ', 'tại sao', 'thế nào', 'như vậy', 'làm sao', 'cái gì',
  'bản thân', 'sẵn sàng', 'từ bỏ', 'nỗi đau', 'cuộc sống', 'yên bình', 'cố gắng', 'bất cứ',
  'chiến đấu', 'sức mạnh', 'lựa chọn', 'chăm chỉ', 'cần mẫn', 'mong muốn', 'thế kỷ', 'lễ hội',
  'nóng bừng', 'rượu giả', 'hôm nay', 'bây giờ', 'lúc nãy', 'tiểu thư', 'ở đây', 'hay là',
  'thế kia', 'thế thì', 'có lẽ', 'không biết', 'được không', 'đừng lo', 'xin lỗi', 'cảm ơn',
]);

function breakCost(a: string, b: string): number {
  if (/^[,.;:!?…%”)\]]/u.test(b) || /[(“\[]$/u.test(a)) return 20;
  if (/[.!?…,:;]$/u.test(a)) return -0.16;
  const pair = `${a} ${b.replace(/[,.;:!?…]+$/u, '')}`;
  if (joined.has(pair) || VI_COMPOUNDS.has(pair)) return 1.6;
  if (a === 'là' && b !== 'gì') return 0.12;
  return weakEnd.has(a) ? 0.65 : 0;
}

export function balanceMangaVi(
  text: string, lines: string[], measure: (s: string) => number, available: number,
  rowWidths?: readonly number[],
): string[] {
  const count = lines.length;
  if (count < 2 || count > 18 || /[\r\n]/.test(text) || !Number.isFinite(available) || available <= 0) return lines;
  const words = text.trim().split(/\s+/u);
  const n = words.length;
  if (n <= count || n > 72 || words.join(' ') !== lines.join(' ')) return lines;
  const lower = words.map(w => w.toLocaleLowerCase('vi'));
  const widths = lines.map(measure);
  if (rowWidths && (rowWidths.length !== count || rowWidths.some(w => !Number.isFinite(w) || w <= 0))) return lines;
  const cap = Math.min(available, Math.max(...(rowWidths ?? widths)));
  if (!(cap > 0)) return lines;
  const mean = widths.reduce((sum, w) => sum + w, 0) / count;
  // Taper the ends without wasting the wider center of an oval. The measured
  // row limits below always take priority over this visual preference.
  const profile = lines.map((_, row) => count <= 2 ? 1 :
    1 - 0.38 * ((2 * row + 1 - count) / (count - 1)) ** 2);
  const scale = mean * count / profile.reduce((sum, value) => sum + value, 0);
  const spans = words.map((_, start) => {
    const options: Array<{ end: number; width: number }> = [];
    for (let end = start + 1; end <= n; end++) {
      const width = measure(words.slice(start, end).join(' '));
      if (width > cap + 0.01) break;
      options.push({ end, width });
    }
    return options;
  });
  const prev = Array.from({ length: count }, () => new Int16Array(n + 1).fill(-1));
  let costs = new Float64Array(n + 1).fill(Infinity);
  costs[0] = 0;
  for (let row = 0; row < count; row++) {
    const next = new Float64Array(n + 1).fill(Infinity);
    const limit = rowWidths?.[row] ?? cap;
    const target = Math.min(limit, profile[row] * scale);
    for (let start = row; start < n; start++) {
      if (!Number.isFinite(costs[start])) continue;
      for (const { end, width } of spans[start]) {
        if (n - end < count - row - 1) break;
        if (width > limit) continue;
        const cut = end < n ? breakCost(lower[end - 1], lower[end]) : 0;
        const orphan = end === n && end === start + 1 && width < mean * 0.55 && !/[!?…]|\.{2,}/u.test(words[start]) ? 1.25 : 0;
        const score = costs[start] + 3 * ((width - target) / cap) ** 2 + cut + orphan;
        if (score < next[end]) { next[end] = score; prev[row][end] = start; }
      }
    }
    costs = next;
  }
  if (!Number.isFinite(costs[n])) return lines;
  const result: string[] = [];
  for (let row = count - 1, end = n; row >= 0; row--) {
    const start = prev[row][end];
    result.unshift(words.slice(start, end).join(' '));
    end = start;
  }
  return result;
}
