import { type NormalizedBox, type PageState, type TargetLanguage } from '../types/domain.js';

export interface CharacterProfile {
  name: string;
  traits?: string;
}

export interface CharacterRelation {
  speaker: string;
  listener: string;
  selfPronoun: string;
  otherPronoun: string;
  note?: string;
}

export interface ChapterTurnRecord {
  page: number;
  sp?: string;
  to?: string;
  src: string;
  tr: string;
}

export interface ChapterPronounMemory {
  genre?: string;
  characters: CharacterProfile[];
  relations: CharacterRelation[];
  recentTurns: ChapterTurnRecord[];
}

export interface TranslationTerm {
  source: string;
  target: string;
}

export interface StructuredMemoryUpdate {
  characters: CharacterProfile[];
  relations: CharacterRelation[];
  terms: TranslationTerm[];
}

export interface StructuredApiExtraction extends StructuredMemoryUpdate {
  flatLines: Record<string, string>;
  speakers: Record<string, { sp?: string; to?: string }>;
  rawObj: Record<string, unknown>;
}

export interface GenrePronounPreset {
  readonly id: string;
  readonly viLabel: string;
  readonly enLabel: string;
  readonly rules: string;
}

export const QUICK_PRONOUN_PAIRS: readonly string[] = [
  'em – anh',
  'em – chị',
  'tớ – cậu',
  'tao – mày',
  'con – bố/mẹ',
  'cháu – chú/cô',
  'ta – ngươi',
  'thần – bệ hạ',
];

export const GENRE_PRONOUN_PRESETS: readonly GenrePronounPreset[] = [
  {
    id: 'school',
    viLabel: 'Học đường / Bạn bè',
    enLabel: 'School / Slice of Life',
    rules: [
      'Thể loại: Học đường. Bạn cùng lớp/bằng tuổi dùng "tớ – cậu" hoặc "mình – cậu"; bạn thân/suồng sã dùng "tao – mày".',
      'Khóa dưới gọi đàn anh/chị (senpai) là "anh / chị", tự xưng "em"; gọi thầy cô là "thầy / cô", xưng "em".',
      'Tránh dùng "bạn" hay "tôi" gượng gạo giữa học sinh thân thiết.',
    ].join('\n'),
  },
  {
    id: 'family',
    viLabel: 'Đời thường / Gia đình',
    enLabel: 'Family / Everyday',
    rules: [
      'Thể loại: Gia đình / Đời thường. Em gọi anh/chị ruột là "anh / chị", tự xưng "em"; anh/chị gọi lại là "em", tự xưng "anh / chị".',
      'Con cái xưng "con" – gọi "bố / mẹ"; cháu xưng "cháu" – gọi "ông / bà / chú / bác / cô / dì".',
    ].join('\n'),
  },
  {
    id: 'action',
    viLabel: 'Hành động / Shounen',
    enLabel: 'Action / Battle',
    rules: [
      'Thể loại: Hành động / Đối đầu. Kẻ địch hoặc đối thủ căng thẳng dùng "tao – mày" hoặc "ta – ngươi".',
      'Đồng đội bằng tuổi dùng "tớ – cậu" hoặc "tôi – cậu"; thuộc hạ gọi thủ lĩnh/đàn anh là "đại ca / anh / ngài", xưng "tôi / em".',
    ].join('\n'),
  },
  {
    id: 'wuxia',
    viLabel: 'Cổ trang / Tu tiên / Kiếm hiệp',
    enLabel: 'Wuxia / Xianxia / Historical',
    rules: [
      'Thể loại: Cổ trang / Tu tiên. Xưng hô dùng "ta – ngươi", "tại hạ – các hạ", "tiểu đệ / tiểu muội – sư huynh / sư tỷ / sư phụ".',
      'Bậc bề trên dùng "lão phu / bản tọa"; thần dân/cấp dưới dùng "thần / hạ thần" – "bệ hạ / điện hạ". Dùng Hán-Việt mượt, KHÔNG dùng "tôi / bạn / cậu".',
    ].join('\n'),
  },
  {
    id: 'isekai',
    viLabel: 'Quý tộc / Isekai / Fantasy',
    enLabel: 'Noble / Isekai / Fantasy',
    rules: [
      'Thể loại: Quý tộc / Isekai. Người hầu/kỵ sĩ gọi "tiểu thư / thiếu gia / công chúa / bệ hạ", tự xưng "tôi / thần".',
      'Quý tộc nói với kẻ dưới hoặc quái vật dùng "ta – ngươi"; bạn đồng hành dùng "tớ – cậu" hoặc "tôi – anh/cô".',
    ].join('\n'),
  },
];

export function createChapterMemory(genre?: string): ChapterPronounMemory {
  return {
    ...(genre ? { genre } : {}),
    characters: [],
    relations: [],
    recentTurns: [],
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function parseCharacterProfile(raw: unknown): CharacterProfile | null {
  if (typeof raw === 'string') {
    const cleaned = raw.trim();
    if (!cleaned) return null;
    const match = /^([^(:\n]{1,36}?)\s*(?:\(([^)]{1,60})\)|:\s*(.{1,60}))?$/u.exec(cleaned);
    if (!match) return { name: cleaned.slice(0, 36) };
    const name = match[1].trim();
    const traits = (match[2] ?? match[3])?.trim();
    return name ? (traits ? { name, traits } : { name }) : null;
  }
  if (!isPlainRecord(raw)) return null;
  const nameRaw = raw.name ?? raw.id ?? raw.char;
  if (typeof nameRaw !== 'string' || !nameRaw.trim()) return null;
  const traitsRaw = raw.traits ?? raw.role ?? raw.gender ?? raw.desc;
  const traits = typeof traitsRaw === 'string' && traitsRaw.trim() ? traitsRaw.trim().slice(0, 60) : undefined;
  return traits ? { name: nameRaw.trim().slice(0, 36), traits } : { name: nameRaw.trim().slice(0, 36) };
}

export function parseRelationEntry(raw: unknown): CharacterRelation | null {
  if (isPlainRecord(raw)) {
    const sp = raw.speaker ?? raw.sp ?? raw.from ?? raw.a;
    const to = raw.listener ?? raw.to ?? raw.b;
    const selfP = raw.selfPronoun ?? raw.self ?? raw.xung;
    const otherP = raw.otherPronoun ?? raw.other ?? raw.goi;
    if (
      typeof sp === 'string' &&
      typeof to === 'string' &&
      typeof selfP === 'string' &&
      typeof otherP === 'string' &&
      sp.trim() &&
      to.trim() &&
      selfP.trim() &&
      otherP.trim()
    ) {
      const note = typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim().slice(0, 60) : undefined;
      return {
        speaker: sp.trim().slice(0, 36),
        listener: to.trim().slice(0, 36),
        selfPronoun: selfP.trim().slice(0, 24),
        otherPronoun: otherP.trim().slice(0, 24),
        ...(note ? { note } : {}),
      };
    }
    return null;
  }
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim();
  if (!cleaned) return null;
  // Matches e.g. "Sora (em trai) -> Aoi (chị): em / chị" or "A ↔ B: tớ / cậu"
  const match = /^([^→↔\->:]+?)(?:\([^)]*\))?\s*(?:→|↔|<->|->|-)\s*([^:→↔\->]+?)(?:\([^)]*\))?\s*:\s*([^/\-,;|]+?)\s*(?:\/|-|,|–)\s*([^(\n;]{1,28})(.*)$/u.exec(cleaned);
  if (!match) return null;
  const speaker = match[1].trim().replace(/\(.*?\)/gu, '').trim().slice(0, 36);
  const listener = match[2].trim().replace(/\(.*?\)/gu, '').trim().slice(0, 36);
  const selfPronoun = match[3].trim().replace(/^["']|["']$/gu, '').slice(0, 24);
  const otherPronoun = match[4].trim().replace(/^["']|["']$/gu, '').slice(0, 24);
  if (!speaker || !listener || !selfPronoun || !otherPronoun) return null;
  const noteRaw = match[5]?.replace(/^[()\s;,-]+|[()\s]+$/gu, '').trim();
  return {
    speaker,
    listener,
    selfPronoun,
    otherPronoun,
    ...(noteRaw ? { note: noteRaw.slice(0, 60) } : {}),
  };
}

export function parseTranslationTerm(raw: unknown): TranslationTerm | null {
  if (!isPlainRecord(raw) || typeof raw.source !== 'string' || typeof raw.target !== 'string') return null;
  const source = raw.source.trim().slice(0, 80);
  const target = raw.target.trim().slice(0, 100);
  return source && target ? { source, target } : null;
}

/** Read only bounded, structured metadata; provider comments and raw dialogue are not series data. */
export function extractStructuredMemory(raw: Record<string, unknown>): StructuredMemoryUpdate {
  return {
    characters: Array.isArray(raw.characters)
      ? raw.characters.slice(0, 48).map(parseCharacterProfile).filter((c): c is CharacterProfile => Boolean(c))
      : [],
    relations: Array.isArray(raw.relations)
      ? raw.relations.slice(0, 72).map(parseRelationEntry).filter((r): r is CharacterRelation => Boolean(r))
      : [],
    terms: Array.isArray(raw.terms)
      ? raw.terms.slice(0, 64).map(parseTranslationTerm).filter((t): t is TranslationTerm => Boolean(t))
      : [],
  };
}

export function extractStructuredApiLines(raw: unknown): StructuredApiExtraction | null {
  if (!isPlainRecord(raw)) return null;
  const lineSource = isPlainRecord(raw.lines)
    ? raw.lines
    : isPlainRecord(raw.bubbles)
      ? raw.bubbles
      : raw;

  const flatLines: Record<string, string> = {};
  const speakers: Record<string, { sp?: string; to?: string }> = {};

  for (const [key, val] of Object.entries(lineSource)) {
    if (!/^B\d{2,4}$/i.test(key) && lineSource === raw) {
      if (key === 'characters' || key === 'relations' || key === 'terms' || key === 'lines' || key === 'notes' || key === 'genre') {
        continue;
      }
    }
    if (typeof val === 'string') {
      flatLines[key] = val;
    } else if (isPlainRecord(val)) {
      const trRaw = val.tr ?? val.translation ?? val.text;
      if (typeof trRaw === 'string') {
        flatLines[key] = trRaw;
        const sp = typeof val.sp === 'string' && val.sp.trim()
          ? val.sp.trim().slice(0, 36)
          : typeof val.speaker === 'string' && val.speaker.trim()
            ? val.speaker.trim().slice(0, 36)
            : undefined;
        const to = typeof val.to === 'string' && val.to.trim()
          ? val.to.trim().slice(0, 36)
          : typeof val.listener === 'string' && val.listener.trim()
            ? val.listener.trim().slice(0, 36)
            : undefined;
        if (sp || to) speakers[key] = { ...(sp ? { sp } : {}), ...(to ? { to } : {}) };
      }
    }
  }

  return { flatLines, speakers, ...extractStructuredMemory(raw), rawObj: raw };
}

export function mergeChapterMemory(
  memory: ChapterPronounMemory,
  update: {
    characters?: readonly CharacterProfile[];
    relations?: readonly CharacterRelation[];
    lines?: ReadonlyArray<{ sp?: string; to?: string; src: string; tr: string }>;
  },
  pageIndex = 0,
): void {
  if (update.characters?.length) {
    const byKey = new Map(memory.characters.map(c => [c.name.toLowerCase(), c]));
    for (const item of update.characters) {
      const key = item.name.trim().toLowerCase();
      if (!key) continue;
      const prev = byKey.get(key);
      if (!prev) {
        const entry = { name: item.name.trim(), ...(item.traits ? { traits: item.traits } : {}) };
        byKey.set(key, entry);
      } else if (item.traits && (!prev.traits || item.traits.length > prev.traits.length)) {
        prev.traits = item.traits;
      }
    }
    memory.characters = Array.from(byKey.values()).slice(-24);
  }

  if (update.relations?.length) {
    const relMap = new Map(
      memory.relations.map(r => [`${r.speaker.toLowerCase()}->${r.listener.toLowerCase()}`, r]),
    );
    for (const rel of update.relations) {
      const k = `${rel.speaker.trim().toLowerCase()}->${rel.listener.trim().toLowerCase()}`;
      if (!rel.speaker.trim() || !rel.listener.trim()) continue;
      relMap.delete(k);
      relMap.set(k, rel);
    }
    memory.relations = Array.from(relMap.values()).slice(-36);
  }

  if (update.lines?.length) {
    for (const line of update.lines) {
      const src = line.src.trim();
      const tr = line.tr.trim();
      if (!src || !tr) continue;
      memory.recentTurns.push({
        page: pageIndex + 1,
        ...(line.sp ? { sp: line.sp } : {}),
        ...(line.to ? { to: line.to } : {}),
        src: src.slice(0, 60),
        tr: tr.slice(0, 90),
      });
    }
    if (memory.recentTurns.length > 18) {
      memory.recentTurns = memory.recentTurns.slice(-18);
    }
  }
}

/** Reader can restore or translate pages out of order. Keep the session's append order
 * intact for the editor, but never present a later page as preceding dialogue. */
export function previousChapterPages(pages: readonly PageState[], pageIndex?: number): readonly PageState[] {
  if (pageIndex === undefined) return pages;
  if (pages.every((page, i) => (page.index ?? i) === i && i < pageIndex)) return pages;
  return pages.map((page, i) => ({ page, index: page.index ?? i }))
    .filter(item => item.index < pageIndex)
    .sort((a, b) => a.index - b.index)
    .map(item => item.page);
}

export function formatChapterMemoryPrompt(memory?: ChapterPronounMemory, language: TargetLanguage = 'vi', pageIndex?: number): string {
  if (!memory) return '';
  const en = language === 'en';
  const hasChars = memory.characters.length > 0;
  const hasRels = memory.relations.length > 0;
  // Turn records are one-based while pageIndex is zero-based.
  const turns = pageIndex === undefined ? memory.recentTurns
    : memory.recentTurns.filter(turn => turn.page <= pageIndex).sort((a, b) => a.page - b.page);
  const hasTurns = turns.length > 0;
  if (!hasChars && !hasRels && !hasTurns && !memory.genre) return '';

  const sections: string[] = ['[Character & Pronoun Memory (Cross-Page)]'];
  if (memory.genre) sections.push(`${en ? 'Genre' : 'Thể loại bối cảnh'}: ${memory.genre}`);
  if (hasChars) {
    sections.push(
      (en ? 'Known characters: ' : 'Nhân vật đã biết: ') +
        memory.characters.map(c => (c.traits ? `${c.name} (${c.traits})` : c.name)).join('; '),
    );
  }
  if (hasRels) {
    sections.push(en ? 'Established forms of address:' : 'Quan hệ xưng hô cố định:');
    for (const r of memory.relations) {
      sections.push(
        `- ${r.speaker} → ${r.listener}: ${en ? 'self' : 'tự xưng'} "${r.selfPronoun}", ${en ? 'addresses as' : 'gọi'} "${r.otherPronoun}"${r.note ? ` (${r.note})` : ''}`,
      );
    }
  }
  if (hasTurns) {
    sections.push(en ? 'Recent dialogue (keep roles and register consistent):' : 'Thoại gần nhất (giữ đúng vai & ngôi):');
    for (const t of turns.slice(-12)) {
      const tag = t.sp || t.to ? `[${t.sp || '?'} → ${t.to || '?'}] ` : '';
      sections.push(`- P${t.page} ${tag}${t.src} ⇒ ${t.tr}`);
    }
  }
  return sections.join('\n');
}

export function computeSomBadgeRect(
  box: NormalizedBox,
  width: number,
  height: number,
  badgeW: number,
  badgeH: number,
): { x: number; y: number } {
  const pxLeft = Math.round(box.left * width);
  const pxTop = Math.round(box.top * height);
  const rawX = Math.max(2, pxLeft - 2);
  const rawY = pxTop >= badgeH + 3 ? pxTop - badgeH - 2 : pxTop + 2;
  const x = Math.max(1, Math.min(Math.max(1, width - badgeW - 1), rawX));
  const y = Math.max(1, Math.min(Math.max(1, height - badgeH - 1), rawY));
  return { x, y };
}

function uint8ToBase64Local(bytes: Uint8Array): string {
  if (typeof Buffer === 'function') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Draw numbered Set-of-Mark (SoM) bounding boxes directly onto a downscaled JPEG page image
 * so multimodal models see exact characters, faces, and speech-bubble tails for each numbered box.
 */
export async function encodeAnnotatedPageForVision(
  image: Blob,
  boxes: ReadonlyArray<NormalizedBox>,
  maxSide = 1024,
): Promise<{ mimeType: 'image/jpeg'; base64: string; width: number; height: number } | null> {
  if (typeof createImageBitmap !== 'function') return null;
  let bitmap: ImageBitmap | undefined;
  let tmpCanvas: HTMLCanvasElement | OffscreenCanvas | undefined;
  try {
    bitmap = await createImageBitmap(image);
    if (!bitmap.width || !bitmap.height) return null;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;
    if (typeof OffscreenCanvas === 'function') {
      tmpCanvas = new OffscreenCanvas(width, height);
      ctx = tmpCanvas.getContext('2d');
    } else if (typeof document !== 'undefined') {
      const domCanvas = document.createElement('canvas');
      domCanvas.width = width;
      domCanvas.height = height;
      tmpCanvas = domCanvas;
      ctx = domCanvas.getContext('2d');
    }
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);

    const fontPx = Math.max(12, Math.min(18, Math.round(width / 46)));
    ctx.lineWidth = Math.max(1.5, width / 460);
    ctx.font = `700 ${fontPx}px sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';

    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      const left = Math.max(0, Math.min(width - 1, box.left * width));
      const top = Math.max(0, Math.min(height - 1, box.top * height));
      const bw = Math.max(4, Math.min(width - left, (box.right - box.left) * width));
      const bh = Math.max(4, Math.min(height - top, (box.bottom - box.top) * height));

      ctx.strokeStyle = 'rgba(220, 38, 38, 0.92)';
      ctx.strokeRect(left, top, bw, bh);

      const label = String(i + 1);
      const badgeW = Math.max(fontPx + 6, label.length * Math.round(fontPx * 0.65) + 8);
      const badgeH = fontPx + 5;
      const pos = computeSomBadgeRect(box, width, height, badgeW, badgeH);
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(pos.x, pos.y, badgeW, badgeH);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, pos.x + badgeW / 2, pos.y + badgeH / 2 + 0.5);
    }

    let outBlob: Blob | null = null;
    if (typeof OffscreenCanvas !== 'undefined' && tmpCanvas instanceof OffscreenCanvas) {
      outBlob = await tmpCanvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
    } else if (tmpCanvas && 'toBlob' in tmpCanvas) {
      outBlob = await new Promise<Blob | null>(resolve =>
        (tmpCanvas as HTMLCanvasElement).toBlob(resolve, 'image/jpeg', 0.8),
      );
    }
    if (!outBlob) return null;
    const bytes = new Uint8Array(await outBlob.arrayBuffer());
    if (!bytes.byteLength) return null;
    return { mimeType: 'image/jpeg', base64: uint8ToBase64Local(bytes), width, height };
  } catch {
    return null;
  } finally {
    bitmap?.close?.();
    if (tmpCanvas) {
      tmpCanvas.width = 0;
      tmpCanvas.height = 0;
    }
  }
}

export function appendPronounPairToGuide(
  guide: string,
  charA: string,
  charB: string,
  selfPronoun: string,
  otherPronoun: string,
  twoWay = false,
): string {
  const a = charA.trim().slice(0, 32);
  const b = charB.trim().slice(0, 32);
  const selfP = selfPronoun.trim().slice(0, 20);
  const otherP = otherPronoun.trim().slice(0, 20);
  if (!a || !b || !selfP || !otherP) return guide;

  const lines = guide
    .split(/\r?\n/u)
    .map(l => l.trim())
    .filter(Boolean);
  const candidates = [`Xưng hô: ${a} → ${b} (xưng "${selfP}", gọi "${otherP}")`];
  if (twoWay) {
    candidates.push(`Xưng hô: ${b} → ${a} (xưng "${otherP}", gọi "${selfP}")`);
  }
  const existingSet = new Set(lines.map(l => l.toLowerCase()));
  for (const row of candidates) {
    if (!existingSet.has(row.toLowerCase())) {
      lines.push(row);
      existingSet.add(row.toLowerCase());
    }
  }
  return lines.join('\n').slice(0, 1200);
}
