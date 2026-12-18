import { pageJson, requireEditorCore } from '../local-typeset/wasm.js';
import { type NormalizedBox, type PageState, type TargetLanguage } from '../types/domain.js';
import { TranslationJsonOp } from '../types/wasm-translation.js';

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

export function parseCharacterProfile(raw: unknown): CharacterProfile | null {
  return pageJson(requireEditorCore(), TranslationJsonOp.PRONOUN_PARSE, {
    kind: 'character',
    raw,
  }).result as CharacterProfile | null;
}

export function parseRelationEntry(raw: unknown): CharacterRelation | null {
  return pageJson(requireEditorCore(), TranslationJsonOp.PRONOUN_PARSE, {
    kind: 'relation',
    raw,
  }).result as CharacterRelation | null;
}

export function parseTranslationTerm(raw: unknown): TranslationTerm | null {
  return pageJson(requireEditorCore(), TranslationJsonOp.PRONOUN_PARSE, {
    kind: 'term',
    raw,
  }).result as TranslationTerm | null;
}

/** Read only bounded, structured metadata; provider comments and raw dialogue are not series data. */
export function extractStructuredMemory(raw: Record<string, unknown>): StructuredMemoryUpdate {
  return pageJson(requireEditorCore(), TranslationJsonOp.PRONOUN_PARSE, {
    kind: 'structured_memory',
    raw,
  }).result as StructuredMemoryUpdate;
}

export function extractStructuredApiLines(raw: unknown): StructuredApiExtraction | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const parsed = pageJson(requireEditorCore(), TranslationJsonOp.PRONOUN_PARSE, {
    kind: 'structured_api_lines',
    raw,
  }).result as Omit<StructuredApiExtraction, 'rawObj'> | null;
  return parsed ? { ...parsed, rawObj: raw as Record<string, unknown> } : null;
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
  const next = pageJson(requireEditorCore(), TranslationJsonOp.PRONOUN_MERGE_MEMORY, {
    memory,
    characters: update.characters ? [...update.characters] : [],
    relations: update.relations ? [...update.relations] : [],
    lines: update.lines ? [...update.lines] : [],
    pageIndex,
  });
  memory.characters = next.characters as CharacterProfile[];
  memory.relations = next.relations as CharacterRelation[];
  memory.recentTurns = next.recentTurns as ChapterTurnRecord[];
}

/** Reader can restore or translate pages out of order. Keep the session's append order
 * intact for the editor, but never present a later page as preceding dialogue. */
export function previousChapterPages(pages: readonly PageState[], pageIndex?: number): readonly PageState[] {
  if (pageIndex === undefined) return pages;
  const order = pageJson(requireEditorCore(), TranslationJsonOp.PRONOUN_PREV_PAGES, {
    indices: pages.map(page => page.index ?? null),
    pageIndex,
  }).order;
  return order ? order.map(i => pages[i]) : pages;
}

export function formatChapterMemoryPrompt(
  memory?: ChapterPronounMemory,
  language: TargetLanguage = 'vi',
  pageIndex?: number,
): string {
  if (!memory) return '';
  return pageJson(requireEditorCore(), TranslationJsonOp.PRONOUN_FORMAT_PROMPT, {
    memory,
    language,
    ...(pageIndex !== undefined ? { pageIndex } : {}),
  }).prompt;
}

export function computeSomBadgeRect(
  box: NormalizedBox,
  width: number,
  height: number,
  badgeW: number,
  badgeH: number,
): { x: number; y: number } {
  return pageJson(requireEditorCore(), TranslationJsonOp.PRONOUN_SOM_BADGE, {
    box,
    width,
    height,
    badgeW,
    badgeH,
  });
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
  return pageJson(requireEditorCore(), TranslationJsonOp.PRONOUN_APPEND_GUIDE, {
    guide,
    charA,
    charB,
    selfPronoun,
    otherPronoun,
    twoWay,
  }).guide;
}
