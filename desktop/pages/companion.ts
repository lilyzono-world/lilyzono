// The companion (src/companion.rs): shows how the translation is going and
// chooses, pauses and ends it. The app follows the window and draws over it.
interface Mood {
  name: 'idle' | 'scroll' | 'reading' | 'translating' | 'done' | 'empty' | 'paused' | 'error' | 'closed' | '';
  note: string;
  mode?: string;
  stats?: string;
  scanning?: boolean;
  paused?: boolean;
  count?: number;
  pages?: number;
  issue?: string;
  away: boolean;
  following: boolean;
  original: boolean;
  window: { id: number; title: string } | null;
}
interface OpenWindow { id: number; title: string; app: string }
type Corner = [number, number];
type View = 'menu' | 'choose' | 'region';

const THUMBNAIL = 320;
const PREVIEW = 1200;
const WHOLE: [Corner, Corner] = [[0, 0], [1, 1]];
const words = (viText: string, enText: string): string => (vi ? viText : enText);

let mood: Mood = { name: '', note: '', away: false, following: false, original: false, window: null };

// ── The character ──────────────────────────────────────────────────────────
const pet = byId('pet') as HTMLButtonElement;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
let playing = '';
let timer = 0;
let shots = 0;

function play(name: string): void {
  const picture = new Image();
  picture.alt = '';
  picture.draggable = false;
  // Another address starts an animation from its first frame.
  picture.src = `/pet/${name}.webp?${++shots}`;
  const shot = shots;
  picture.onload = () => {
    if (shot !== shots) return;
    if (!calm) {
      pet.replaceChildren(picture);
      return;
    }
    const still = document.createElement('canvas');
    still.width = picture.naturalWidth;
    still.height = picture.naturalHeight;
    still.getContext('2d')!.drawImage(picture, 0, 0);
    pet.replaceChildren(still);
  };
}

/** Plays `once` for that many milliseconds, if given, and then `name` for as long as it lasts. */
function act(name: string, once?: [string, number]): void {
  if (playing === name + (once?.[0] ?? '')) return;
  playing = name + (once?.[0] ?? '');
  clearTimeout(timer);
  play(once?.[0] ?? name);
  if (once) timer = setTimeout(() => play(name), once[1]);
}

/** A step that takes longer than this, such as a model's first download, says what it is doing. */
const SLOW = 8000;
let slow = false;
let slowTimer = 0;

function showScan(): void {
  const { paused, issue, count = 0, pages = 0 } = mood;
  const messages: Record<string, string> = {
    gap: words('Thiếu đoạn nối. Cuộn ngược một chút rồi tiếp tục.', 'Missing overlap. Scroll back a little, then resume.'),
    size: words('Kích thước cửa sổ đã đổi. Khôi phục kích thước hoặc kết thúc.', 'Window resized. Restore its size or finish.'),
    limit: words('Đã đến giới hạn chụp.', 'Capture limit reached.'),
    closed: words('Cửa sổ đã đóng.', 'Window closed.'),
    error: words('Không chụp được. Kiểm tra cửa sổ và dung lượng đĩa.', 'Capture failed. Check the window and disk space.'),
    stalled: words('Không thấy ảnh mới. Kiểm tra cuối chương hoặc cuộn bằng tay.', 'No new image. Check for the end or scroll manually.'),
  };
  byId('status').textContent = paused ? words('Tạm dừng', 'Paused') : words('Đang quét…', 'Scanning…');
  byId('scan-progress').textContent = words(`${count} lần chụp · ${pages} trang đã cắt`, `${count} captures · ${pages} pages cut`);
  byId('scan-note').textContent = mood.away ? words('Truyện đang bị che', 'The comic is covered')
    : messages[issue ?? ''] || words('Bấm Kết thúc ở cuối chương để mở trong Studio.', 'Finish at the end of the chapter to open in Studio.');
  byId('scan-toggle').textContent = paused ? words('Tiếp tục', 'Resume') : words('Tạm dừng', 'Pause');
  (byId('scan-finish') as HTMLButtonElement).disabled = !count && !pages;
  pet.ariaLabel = pet.title = byId('scan-toggle').textContent;
  byId('note').hidden = true;
  byId('pill').dataset.tone = issue ? 'bad' : 'busy';
  act(paused ? 'paused' : 'reading');
}

function showMood(): void {
  byId('scan-controls').hidden = !mood.scanning;
  if (mood.scanning) return showScan();
  byId('stats').hidden = !mood.stats;
  byId('stats').textContent = mood.stats ?? '';
  const { name, note, following, away } = mood;
  const hidden = following && away;
  const texts: Record<string, string> = {
    scroll: words('Chờ dừng lướt…', 'Waiting for a stop…'),
    reading: words('Đang đọc chữ…', 'Reading text…'),
    translating: words('Đang dịch…', 'Translating…'),
    done: words('Đã dịch', 'Translated'),
    empty: words('Không thấy lời thoại', 'No dialogue here'),
    paused: words('Tạm dừng', 'Paused'),
    error: words('Gặp lỗi', 'Something failed'),
    closed: words('Cửa sổ đã đóng', 'Window closed'),
  };
  const text = hidden
    ? words('Truyện đang bị che', 'The comic is covered')
    : texts[name] || words('Chọn cửa sổ', 'Choose a window');
  byId('status').textContent = text;
  byId('pill').dataset.tone = hidden ? ''
    : name === 'error' ? 'bad'
    : name === 'done' ? 'good'
    : name === 'reading' || name === 'translating' ? 'busy' : '';
  byId('note').hidden = hidden || !note || (name !== 'error' && !slow);
  byId('note').textContent = note;

  if (hidden || name === 'paused') act('paused');
  else if (name === 'reading') act('reading', ['new-page', 1500]);
  else if (name === 'done') act('idle', ['done', 1400]);
  else if (name === 'translating' || name === 'error' || name === 'scroll') act(name);
  else act('idle');

  pet.ariaLabel = mood.following ? words('Tạm dừng dịch', 'Pause translating')
    : mood.window ? words('Tiếp tục dịch', 'Go on translating')
    : words('Chọn cửa sổ đang mở truyện', 'Choose the window showing the comic');
  pet.title = pet.ariaLabel;
  byId('title').textContent = mood.window?.title ?? 'Lilyzono';
  byId('pause').textContent = mood.following ? pet.ariaLabel : words('Tiếp tục dịch', 'Go on translating');
  byId('pause').hidden = byId('again').hidden = !mood.window;
  byId('original').hidden = !mood.following;
  byId('original').textContent = mood.original ? words('Xem bản dịch', 'Show the translation') : words('Xem bản gốc', 'Show the original');
}

/** Called by src/companion.rs whenever something changed. */
function setMood(next: Mood): void {
  if (next.name !== mood.name) {
    slow = false;
    clearTimeout(slowTimer);
    slowTimer = setTimeout(() => {
      slow = true;
      showMood();
    }, SLOW);
  }
  mood = next;
  showMood();
}

// ── Asking the app ─────────────────────────────────────────────────────────
async function ask(method: 'GET' | 'POST', path: string): Promise<Response> {
  const response = await fetch(path, { method });
  if (!response.ok) throw new Error(await response.text());
  return response;
}

async function pictureOf(id: number, max: number, canvas: HTMLCanvasElement): Promise<ImageData> {
  const response = await ask('GET', `/picture?id=${id}&max=${max}`);
  const [width, height] = ['X-Width', 'X-Height'].map(name => Number(response.headers.get(name)));
  const data = new ImageData(new Uint8ClampedArray(await response.arrayBuffer()), width, height);
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.putImageData(data, 0, 0);
  return data;
}

// ── The panel ──────────────────────────────────────────────────────────────
/** Changes whenever the panel shows something else, so late answers are dropped. */
let turn = 0;

function open(view?: View): number {
  for (const name of ['menu', 'choose', 'region']) byId(name).hidden = name !== view;
  byId('pill').ariaExpanded = String(Boolean(view));
  return ++turn;
}

async function chooseWindow(reason = ''): Promise<void> {
  const current = open('choose');
  const list = byId('windows');
  const none = byId('none');
  const tell = (text: string): void => {
    none.textContent = text;
    none.hidden = !text;
  };
  list.replaceChildren();
  tell(reason);
  let windows: OpenWindow[];
  try {
    windows = await (await ask('GET', '/list')).json();
  } catch {
    if (current === turn) tell(words('Không đọc được danh sách cửa sổ. Đóng bảng này rồi thử lại.', 'Could not list the open windows. Close this panel and try again.'));
    return;
  }
  if (current !== turn) return;
  if (!windows.length) {
    tell(words('Chưa thấy cửa sổ nào khác đang mở. Mở truyện rồi thử lại.', 'No other open window found. Open the comic and try again.'));
    return;
  }
  const pictures = windows.map(entry => {
    const item = document.createElement('button');
    const canvas = document.createElement('canvas');
    const name = document.createElement('span');
    name.textContent = entry.title;
    item.title = entry.app ? `${entry.title} · ${entry.app}` : entry.title;
    item.append(canvas, name);
    item.onclick = () => void chooseArea(entry.id);
    list.append(item);
    return [entry.id, canvas] as const;
  });
  (list.firstElementChild as HTMLElement).focus();
  for (const [id, canvas] of pictures) {
    await pictureOf(id, THUMBNAIL, canvas).catch(() => undefined);
    if (current !== turn) return;
  }
}

let chapter = false;
const captureMode = byId('capture-mode') as HTMLSelectElement;
const limit = byId('scan-limit') as HTMLInputElement;
function chooseMode(scan: boolean): void {
  chapter = scan;
  byId('scan').setAttribute('aria-pressed', String(scan));
  byId('live').setAttribute('aria-pressed', String(!scan));
  byId('mode-help').textContent = scan
    ? words('Mở đầu chương. Chỉ chụp vùng đã chọn, không gọi API dịch.', 'Start at the top. Capture only the selected area without calling a translation API.')
    : words('Lướt đến đâu, bản dịch hiện ngay trên cửa sổ đó.', 'Scroll to read the translation over your comic.');
  byId('live-settings').hidden = scan;
  byId('scan-settings').hidden = !scan;
  byId('area-title').textContent = scan ? words('Vùng quét', 'Capture area') : words('Vùng dịch', 'Area to translate');
  byId('start').textContent = scan ? words('Bắt đầu quét', 'Start scan') : words('Bắt đầu dịch', 'Start translating');
  byId('spread-row').hidden = captureMode.value !== 'paged';
  byId('scan-hint').textContent = captureMode.value === 'auto'
    ? words('Cửa sổ này sẽ tự cuộn. Bấm Kết thúc trước khi sang chương khác.', 'This window will scroll automatically. Finish before the next chapter.')
    : captureMode.value === 'manual'
      ? words('Cuộn chậm, giữ lại một phần ảnh cũ và dừng sau mỗi lần cuộn.', 'Scroll slowly with some overlap and pause after each scroll.')
      : words('Lật từng trang và chờ số lần chụp tăng trước khi lật tiếp.', 'Turn one page at a time. Wait for the capture count before turning again.');
}
byId('live').onclick = () => chooseMode(false);
byId('scan').onclick = () => chooseMode(true);
captureMode.onchange = () => chooseMode(chapter);
chooseMode(false);

const preview = byId('preview') as HTMLCanvasElement;
let picture: ImageData | undefined;
let target = 0;
let area = WHOLE;
let anchor: Corner | undefined;

const gone = (): Promise<void> =>
  chooseWindow(words('Cửa sổ đó đã đóng hoặc không chụp được. Chọn cửa sổ khác.', 'That window was closed or could not be captured. Choose another one.'));

async function chooseArea(id: number): Promise<void> {
  const current = ++turn;
  try {
    const taken = await pictureOf(id, PREVIEW, preview);
    if (current !== turn) return;
    [picture, target, area] = [taken, id, WHOLE];
    drawArea();
    open('region');
    byId('start').focus();
  } catch {
    if (current === turn) void gone();
  }
}

function drawArea(): void {
  if (!picture) return;
  const { width, height } = preview;
  const brush = preview.getContext('2d')!;
  brush.putImageData(picture, 0, 0);
  const [[ax, ay], [bx, by]] = area;
  const left = Math.min(ax, bx) * width, top = Math.min(ay, by) * height;
  const w = Math.abs(bx - ax) * width, h = Math.abs(by - ay) * height;
  brush.fillStyle = 'rgba(0, 0, 0, .58)';
  brush.beginPath();
  brush.rect(0, 0, width, height);
  brush.rect(left, top, w, h);
  brush.fill('evenodd');
  brush.strokeStyle = '#7cdcff';
  brush.lineWidth = Math.max(2, width / 200);
  brush.strokeRect(left, top, w, h);
}

function corner(event: PointerEvent): Corner {
  const box = preview.getBoundingClientRect();
  const within = (value: number): number => Math.min(1, Math.max(0, value));
  return [within((event.clientX - box.left) / box.width), within((event.clientY - box.top) / box.height)];
}
preview.onpointerdown = event => {
  if (!event.isPrimary || event.button !== 0) return;
  preview.setPointerCapture(event.pointerId);
  anchor = corner(event);
};
preview.onpointermove = event => {
  if (!anchor || !event.isPrimary) return;
  area = [anchor, corner(event)];
  drawArea();
};
preview.onpointerup = event => {
  if (!anchor || !event.isPrimary) return;
  const [x, y] = corner(event);
  // A click without a drag goes back to the whole window.
  area = Math.abs(x - anchor[0]) < 0.02 || Math.abs(y - anchor[1]) < 0.02 ? WHOLE : [anchor, [x, y]];
  anchor = undefined;
  drawArea();
};
preview.onpointercancel = () => { anchor = undefined; };

byId('start').onclick = async () => {
  if (chapter && !limit.reportValidity()) return;
  const [[x0, y0], [x1, y1]] = area;
  const mode = chapter ? captureMode.value : (byId('quality') as HTMLSelectElement).value;
  const spread = mode === 'paged' ? (byId('spread') as HTMLSelectElement).value : 'keep';
  const current = open();
  const query = `id=${target}&x0=${x0}&y0=${y0}&x1=${x1}&y1=${y1}&mode=${mode}&limit=${chapter ? limit.valueAsNumber : 60}&split=${Number(spread !== 'keep')}&rtl=${Number(spread === 'rtl')}`;
  await ask('POST', `/follow?${query}`)
    .catch(() => { if (current === turn) void gone(); });
};
byId('back').onclick = () => void chooseWindow();
byId('other').onclick = () => void chooseWindow();
byId('again').onclick = () => { if (mood.window) void chooseArea(mood.window.id); };

// ── Pausing ────────────────────────────────────────────────────────────────
async function scanCommand(command: 'pause' | 'resume' | 'finish' | 'cancel'): Promise<void> {
  if (!mood.scanning) return;
  try {
    await ask('POST', `/scan-${command}`);
  } catch {
    byId('scan-note').textContent = words('Chưa thực hiện được. Kiểm tra cửa sổ rồi thử lại.', 'Could not complete that action. Check the window and retry.');
  }
}
byId('scan-toggle').onclick = () => void toggle();
byId('scan-finish').onclick = () => void scanCommand('finish');
byId('scan-cancel').onclick = () => void scanCommand('cancel');
async function toggle(): Promise<void> {
  if (mood.scanning) return scanCommand(mood.paused ? 'resume' : 'pause');
  if (!mood.window) {
    void chooseWindow();
    return;
  }
  const current = open();
  await ask('POST', mood.following ? '/pause' : '/resume').catch(() => { if (current === turn) void gone(); });
}
byId('pause').onclick = () => void toggle();
byId('original').onclick = () => {
  open();
  void ask('POST', `/original?on=${Number(!mood.original)}`);
};

/** Opens what there is to do now. Also called by src/companion.rs. */
function greet(): void {
  if (mood.scanning) return;
  if (mood.window) open('menu');
  else void chooseWindow();
}
byId('pill').onclick = () => { if (byId('menu').hidden) greet(); else open(); };
document.addEventListener('contextmenu', () => greet());
for (const shut of document.querySelectorAll<HTMLElement>('.shut')) {
  shut.ariaLabel = words('Đóng', 'Close');
  shut.onclick = () => open();
}
document.addEventListener('keydown', event => { if (event.key === 'Escape') open(); });
window.addEventListener('blur', () => { if (!byId('menu').hidden) open(); });

// A click pauses or goes on; moving with the button down carries the companion.
let grip: { x: number; y: number } | undefined;
let dragged = false;
pet.onpointerdown = event => {
  dragged = false;
  grip = event.button === 0 ? { x: event.screenX, y: event.screenY } : undefined;
};
pet.onpointermove = event => {
  if (!grip || !(event.buttons & 1) || Math.hypot(event.screenX - grip.x, event.screenY - grip.y) < 5) return;
  grip = undefined;
  dragged = true;
  send('drag');
};
pet.onclick = () => { if (!dragged) void toggle(); };

// The window is as large as what it shows.
const whole = byId('companion');
new ResizeObserver(() => {
  const { width, height } = whole.getBoundingClientRect();
  send(`size ${Math.ceil(width)} ${Math.ceil(height)}`);
}).observe(whole);

showMood();
void ask('GET', '/mood').then(async reply => {
  setMood(await reply.json());
  greet();
});
