// Runs in the page of lettering_containment.browser.cts: renders each fixture and
// compares every changed pixel with an independently drawn balloon interior.
import { renderPage } from '../../frontend/local-typeset/lettering.ts';
import { require2d } from '../../frontend/types/dom.ts';
import {
  asNormalizedBox,
  type DialogueEntry,
  type EntryStyle,
  type NormalizedBox,
  type PsdExportLayer,
  type TargetLanguage,
} from '../../frontend/types/domain.ts';

declare global {
  interface Window {
    renderDone: Promise<PageResult>;
  }
}

interface FixtureResult {
  name: string;
  changed: number;
  outside: number;
  previewMismatch: number;
  layerMismatch: number;
  overflow: number[];
}

type PageResult = { ok: true; results: FixtureResult[] } | { ok: false; error: string; stack?: string };

interface Fixture {
  name: string;
  language: TargetLanguage;
  text: string;
  kind: 'narrow' | 'polygon' | 'dark' | 'shared' | 'ellipse';
  manga?: boolean;
  style?: EntryStyle;
  overflow?: boolean;
}

const WIDTH = 400;
const HEIGHT = 380;

const fixtures: Fixture[] = [
  { name: 'Thoại manga · bóng cao', language: 'vi', text: 'Người nặng hơn lúc nãy… đi lại khó khăn quá…', kind: 'narrow', manga: true },
  { name: 'English · narrow balloon', language: 'en', text: 'Please wait for me. We will all find our way back home together!', kind: 'narrow' },
  { name: 'Español · narrow balloon', language: 'es', text: '¡Increíblemente, todavía llegamos a tiempo! ¿Vámonos?', kind: 'narrow' },
  { name: 'Français · narrow balloon', language: 'fr', text: 'Quoi ? C’est complètement impossible ! Où est passée Élodie ?', kind: 'narrow' },
  { name: 'Deutsch · narrow balloon', language: 'de', text: 'Unglaublich! Wir schaffen es glücklicherweise noch rechtzeitig.', kind: 'narrow' },
  { name: 'Bóng lệch · căn phải, chữ nghiêng', language: 'vi', text: 'Ấy, đừng vội! Chờ tớ đi cùng với nhé!', kind: 'polygon', style: { italic: true, align: 'right', stroke: 2 } },
  { name: 'Chữ trắng · nền đen', language: 'vi', text: 'Đêm nay, mọi chuyện sẽ được giải quyết. Đừng rời khỏi nơi này!', kind: 'dark', style: { fill: [255, 255, 255] } },
  { name: 'Hai câu · chung bóng thoại', language: 'en', text: 'Do you think everyone will be fine?', kind: 'shared' },
  { name: 'Cỡ chữ không vừa · giữ nguyên ảnh', language: 'vi', text: 'KHÔNG ĐƯỢC TRÀN KHỎI BÓNG', kind: 'ellipse', style: { size: 150, stroke: 20 }, overflow: true },
  { name: 'Dấu tiếng Việt · lớp PSD', language: 'vi', text: 'Ấy, chờ tớ!', kind: 'ellipse', style: { size: 45, leading: 1, italic: true } },
];

const box = (left: number, top: number, right: number, bottom: number): NormalizedBox =>
  asNormalizedBox({ left: left / WIDTH, top: top / HEIGHT, right: right / WIDTH, bottom: bottom / HEIGHT });

const create = (): HTMLCanvasElement =>
  Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT });

const pixels = (context: CanvasRenderingContext2D): Uint8ClampedArray =>
  context.getImageData(0, 0, WIDTH, HEIGHT).data;

function balloon(kind: Fixture['kind']): { shape: Path2D; bounds: NormalizedBox } {
  const shape = new Path2D();
  if (kind === 'polygon') {
    shape.moveTo(60, 30);
    for (const [x, y] of [[330, 70], [350, 250], [250, 320], [100, 290], [25, 150]]) shape.lineTo(x, y);
    shape.closePath();
    return { shape, bounds: box(25, 30, 350, 320) };
  }
  if (kind === 'dark') {
    shape.roundRect(40, 35, 320, 310, 20);
    return { shape, bounds: box(40, 35, 360, 345) };
  }
  if (kind === 'narrow') {
    shape.ellipse(200, 190, 75, 165, 0, 0, Math.PI * 2);
    return { shape, bounds: box(125, 25, 275, 355) };
  }
  shape.ellipse(200, 190, 165, 160, 0, 0, Math.PI * 2);
  return { shape, bounds: box(35, 30, 365, 350) };
}

function assertText(actual: string, expected: string): void {
  if (actual.replace(/\s+/g, ' ') !== expected) throw new Error(`Unexpected text in PSD layer: ${actual}`);
}

function checkMangaLayer(fixture: Fixture, entry: DialogueEntry, layers: PsdExportLayer[]): void {
  const info = layers.find(layer => layer.name === 'Thoại Lilyzono')?.children?.[0]?.text;
  const family = info?.style.font.name;
  if (info && family === 'ShantellSans-SemiBold') {
    if (![...document.fonts].some(face => face.family.replace(/"/g, '') === 'Shantell Sans' && face.status === 'loaded')) {
      throw new Error('Shantell Sans did not load');
    }
    assertText(info.text, fixture.text.toLocaleUpperCase('vi'));
  } else if (info && family === '000WildWords2TB-Roman') {
    assertText(info.text, fixture.text);
  } else {
    throw new Error(`Unexpected Vietnamese manga font: ${family}`);
  }
  if (Math.abs(info.style.leading / info.style.fontSize - 1.28) > 0.001) throw new Error('Unexpected manga line spacing');
  if (entry.style || entry.translation !== fixture.text) throw new Error('Rendering changed the editable dialogue');
}

function drawLayers(context: CanvasRenderingContext2D, layers: PsdExportLayer[]): void {
  for (const layer of layers) {
    if (layer.visible === false) continue;
    if (layer.children) drawLayers(context, layer.children);
    else if (layer.canvas) context.drawImage(layer.canvas, layer.offsetX || 0, layer.offsetY || 0);
  }
}

async function check(fixture: Fixture): Promise<{ result: FixtureResult; preview: HTMLCanvasElement }> {
  const raw = create();
  const ctx = require2d(raw);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const { shape, bounds } = balloon(fixture.kind);
  ctx.fillStyle = fixture.kind === 'dark' ? '#000' : '#fff';
  ctx.fill(shape);
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 4;
  ctx.stroke(shape);
  const guard = require2d(create());
  guard.fill(shape);
  guard.globalCompositeOperation = 'destination-out';
  guard.lineWidth = 6;
  guard.stroke(shape);

  const image = await new Promise<Blob>((resolve, reject) =>
    raw.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Could not encode the fixture'))), 'image/png'));
  const entry: DialogueEntry = {
    kind: 'dialogue', ja: 'みんなで帰ろう', translation: fixture.text,
    source: box(155, 140, 245, 240), room: bounds, balloon: bounds, style: fixture.style,
  };
  const entries: DialogueEntry[] = fixture.kind === 'shared'
    ? [
        { ...entry, source: box(95, 140, 145, 240), room: asNormalizedBox({ ...bounds, right: 0.5 }) },
        { ...entry, source: box(255, 140, 305, 240), room: asNormalizedBox({ ...bounds, left: 0.5 }), translation: 'Yes, everyone will be fine!' },
      ]
    : [entry];
  const input = { image, entries, language: fixture.language };
  const png = await renderPage(input, 'Arial');
  const psd = await renderPage(input, 'Arial', true);
  if (!psd.children) throw new Error('The layered render has no layers');
  const before = pixels(ctx);
  const after = pixels(require2d(png.preview));
  const layered = pixels(require2d(psd.preview));
  if (fixture.manga) checkMangaLayer(fixture, entry, psd.children);

  const composite = require2d(create());
  drawLayers(composite, psd.children);
  const layerPixels = pixels(composite);
  const interior = pixels(guard);
  const differs = (a: Uint8ClampedArray, b: Uint8ClampedArray, i: number): boolean =>
    a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2];
  const result: FixtureResult = {
    name: fixture.name, changed: 0, outside: 0, previewMismatch: 0, layerMismatch: 0, overflow: png.overflow,
  };
  for (let i = 0; i < after.length; i += 4) {
    if (differs(after, before, i)) {
      result.changed++;
      if (interior[i + 3] !== 255) result.outside++;
    }
    if (differs(after, layered, i)) result.previewMismatch++;
    if (Math.max(...[0, 1, 2].map(channel => Math.abs(after[i + channel] - layerPixels[i + channel]))) > 2) result.layerMismatch++;
  }
  const lettered = fixture.overflow
    ? !result.changed && png.overflow.join() === '1'
    : result.changed > 0 && !png.overflow.length;
  if (result.outside || result.previewMismatch || result.layerMismatch || !lettered) throw new Error(JSON.stringify(result));
  return { result, preview: png.preview };
}

async function run(): Promise<PageResult> {
  const results: FixtureResult[] = [];
  for (const fixture of fixtures) {
    const { result, preview } = await check(fixture);
    const title = document.createElement('h2');
    title.textContent = fixture.name;
    const article = document.createElement('article');
    article.append(title, preview);
    document.querySelector('main')?.append(article);
    results.push(result);
  }
  return { ok: true, results };
}

window.renderDone = run()
  .catch((error: unknown): PageResult => ({
    ok: false, error: String(error), stack: error instanceof Error ? error.stack : undefined,
  }))
  .then(result => {
    const output = document.querySelector('#result');
    if (output) output.textContent = JSON.stringify(result);
    return result;
  });
