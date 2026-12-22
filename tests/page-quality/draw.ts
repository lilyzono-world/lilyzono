// Draws the pages of the quality check. Runs in a browser: see README.md in this folder.
// Each page is drawn twice, with and without its text, so the true picture behind every letter is known.

export const WIDTH = 1200;
export const HEIGHT = 1700;
export const FONTS = 'https://fonts.googleapis.com/css2?family=Shippori+Antique&family=Dela+Gothic+One&family=Yomogi&family=Noto+Sans+JP:wght@500;900';

type Kind = 'balloon' | 'caption' | 'free' | 'effect';
type Box = [left: number, top: number, right: number, bottom: number];
export interface Line { text: string; kind: Kind; box: Box }

interface Text {
  text: string;
  kind: Kind;
  /** Right edge of the first column (vertical) or left edge (horizontal), and the top. */
  x: number;
  y: number;
  size: number;
  font?: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  /** Extra thickness of the letters, for a font that is thinner than a pen. */
  pen?: number;
  horizontal?: boolean;
  rotate?: number;
}

interface Page { name: string; art(ctx: CanvasRenderingContext2D, random: () => number): void; texts: Text[] }

const ANTIQUE = '"Shippori Antique"';
const HEAVY = '"Dela Gothic One"';
const HAND = '"Yomogi"';
const SANS = '"Noto Sans JP"';

/** mulberry32: the same page on every run. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function panel(ctx: CanvasRenderingContext2D, [left, top, right, bottom]: Box, draw: () => void): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, right - left, bottom - top);
  ctx.clip();
  draw();
  ctx.restore();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#000';
  ctx.strokeRect(left, top, right - left, bottom - top);
}

/** Printed grey: dots on a 45 degree grid. `radius` may change over the area. */
function dots(ctx: CanvasRenderingContext2D, [left, top, right, bottom]: Box, step: number, radius: (x: number, y: number) => number): void {
  ctx.fillStyle = '#000';
  ctx.beginPath();
  for (let row = 0, y = top; y < bottom; row++, y += step / 2) {
    for (let x = left + (row % 2 ? step / 2 : 0); x < right; x += step) {
      const r = radius((x - left) / (right - left), (y - top) / (bottom - top));
      if (r > 0.2) { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, Math.PI * 2); }
    }
  }
  ctx.fill();
}

function stroke(ctx: CanvasRenderingContext2D, points: Array<[number, number]>, width = 3): void {
  ctx.lineWidth = width;
  ctx.strokeStyle = '#000';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.stroke();
}

function hatch(ctx: CanvasRenderingContext2D, [left, top, right, bottom]: Box, gap: number, slope: number, random: () => number): void {
  for (let x = left - (bottom - top); x < right; x += gap) {
    const shift = random() * gap * 0.4;
    stroke(ctx, [[x + shift, bottom], [x + shift + (bottom - top) * slope, top]], 1 + random() * 1.4);
  }
}

function speedLines(ctx: CanvasRenderingContext2D, x: number, y: number, inner: number, random: () => number): void {
  ctx.fillStyle = '#000';
  for (let i = 0; i < 170; i++) {
    const angle = random() * Math.PI * 2, from = inner * (0.8 + random() * 0.6), width = 0.004 + random() * 0.012;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(angle) * from, y + Math.sin(angle) * from);
    ctx.lineTo(x + Math.cos(angle - width) * 1500, y + Math.sin(angle - width) * 1500);
    ctx.lineTo(x + Math.cos(angle + width) * 1500, y + Math.sin(angle + width) * 1500);
    ctx.fill();
  }
}

function person(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number, dark: boolean): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#000';
  ctx.fillStyle = dark ? '#000' : '#fff';
  ctx.beginPath(); ctx.moveTo(-120, 330); ctx.quadraticCurveTo(-115, 130, 0, 120); ctx.quadraticCurveTo(115, 130, 120, 330); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.ellipse(0, 40, 72, 88, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  // Hair with a jagged fringe.
  ctx.fillStyle = dark ? '#fff' : '#111';
  ctx.beginPath(); ctx.moveTo(-82, 50); ctx.quadraticCurveTo(-90, -75, 0, -80); ctx.quadraticCurveTo(90, -75, 82, 50);
  for (const [px, py] of [[60, 0], [44, 24], [26, -6], [6, 22], [-14, -8], [-34, 22], [-54, -2]]) ctx.lineTo(px, py);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#000';
  for (const side of [-1, 1]) { ctx.beginPath(); ctx.ellipse(side * 28, 46, 8, 13, 0, 0, Math.PI * 2); ctx.fill(); }
  ctx.beginPath(); ctx.moveTo(-14, 90); ctx.quadraticCurveTo(0, 98, 16, 88); ctx.stroke();
  ctx.restore();
}

function balloon(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, tail?: [number, number]): void {
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 4;
  if (tail) {
    ctx.beginPath(); ctx.moveTo(x - 22, y + ry * 0.7); ctx.lineTo(...tail); ctx.lineTo(x + 24, y + ry * 0.7); ctx.closePath(); ctx.fill(); ctx.stroke();
  }
  ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  if (tail) {
    ctx.beginPath(); ctx.moveTo(x - 20, y + ry * 0.66); ctx.lineTo(x + (tail[0] - x) * 0.3, y + ry + 4); ctx.lineTo(x + 22, y + ry * 0.66); ctx.closePath(); ctx.fill();
  }
}

function burst(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, random: () => number): void {
  ctx.beginPath();
  for (let i = 0; i < 44; i++) {
    const angle = (i / 44) * Math.PI * 2, reach = i % 2 ? 1 : 1.18 + random() * 0.16;
    ctx[i ? 'lineTo' : 'moveTo'](x + Math.cos(angle) * rx * reach, y + Math.sin(angle) * ry * reach);
  }
  ctx.closePath();
  ctx.fillStyle = '#fff'; ctx.fill();
  ctx.strokeStyle = '#000'; ctx.lineWidth = 4; ctx.stroke();
}

function box(ctx: CanvasRenderingContext2D, [left, top, right, bottom]: Box, fill: string): void {
  ctx.fillStyle = fill;
  ctx.fillRect(left, top, right - left, bottom - top);
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#000';
  ctx.strokeRect(left, top, right - left, bottom - top);
}

function bricks(ctx: CanvasRenderingContext2D, [left, top, right, bottom]: Box): void {
  for (let row = 0, y = top; y < bottom; row++, y += 34) {
    stroke(ctx, [[left, y], [right, y]], 2);
    for (let x = left + (row % 2 ? 40 : 0); x < right; x += 80) stroke(ctx, [[x, y], [x, y + 34]], 2);
  }
}

export const PAGES: Page[] = [
  {
    // White balloons over plain drawings: what most pages have most of.
    name: 'balloons',
    art(ctx, random) {
      panel(ctx, [50, 50, 1150, 560], () => {
        hatch(ctx, [50, 50, 420, 560], 13, 0.5, random);
        person(ctx, 600, 230, 1, false);
        balloon(ctx, 960, 235, 120, 155, [760, 400]);
        balloon(ctx, 235, 250, 112, 150, [470, 380]);
      });
      panel(ctx, [50, 590, 580, 1120], () => {
        dots(ctx, [50, 590, 580, 1120], 11, (_, y) => 1 + y * 3.2);
        person(ctx, 215, 850, 0.95, true);
        balloon(ctx, 445, 790, 98, 145, [300, 960]);
      });
      panel(ctx, [610, 590, 1150, 1120], () => {
        bricks(ctx, [610, 590, 1150, 1120]);
        person(ctx, 900, 860, 0.9, false);
        balloon(ctx, 1050, 750, 82, 125);
        balloon(ctx, 715, 770, 82, 130, [830, 940]);
      });
      panel(ctx, [50, 1150, 1150, 1650], () => {
        for (let i = 0; i < 14; i++) stroke(ctx, [[50, 1500 + i * 12], [1150, 1470 + i * 14]], 1 + random() * 2);
        person(ctx, 330, 1340, 1.05, false);
        person(ctx, 820, 1350, 0.9, true);
        balloon(ctx, 1035, 1310, 95, 135, [930, 1470]);
        balloon(ctx, 580, 1300, 98, 128, [420, 1440]);
      });
    },
    texts: [
      { text: 'もうこんな\n時間だ。', kind: 'balloon', x: 1015, y: 135, size: 42 },
      { text: '急がないと\n間に合わない！', kind: 'balloon', x: 286, y: 128, size: 38 },
      { text: 'ちょっと\n待ってくれ。', kind: 'balloon', x: 492, y: 678, size: 38 },
      { text: 'どうした\nの？', kind: 'balloon', x: 1094, y: 676, size: 36 },
      { text: '財布を\n忘れた。', kind: 'balloon', x: 758, y: 698, size: 36 },
      { text: 'またか…\n仕方ない\nなあ。', kind: 'balloon', x: 1096, y: 1224, size: 36 },
      { text: '本当に\nごめん！', kind: 'balloon', x: 626, y: 1220, size: 38 },
    ],
  },
  {
    // Words printed on grey tone, on black and in boxes.
    name: 'tones',
    art(ctx, random) {
      panel(ctx, [50, 50, 1150, 600], () => {
        dots(ctx, [50, 50, 1150, 600], 10, (x, y) => 1.1 + (x + y) * 1.5);
        person(ctx, 560, 300, 0.95, false);
        box(ctx, [920, 90, 1110, 400], '#fff');
      });
      panel(ctx, [50, 630, 700, 1130], () => {
        ctx.fillStyle = '#0a0a0a'; ctx.fillRect(50, 630, 650, 500);
        ctx.fillStyle = '#fff';
        for (let i = 0; i < 90; i++) { ctx.beginPath(); ctx.arc(50 + random() * 650, 630 + random() * 500, 0.8 + random() * 2, 0, Math.PI * 2); ctx.fill(); }
        person(ctx, 240, 880, 0.85, false);
      });
      panel(ctx, [730, 630, 1150, 1130], () => {
        dots(ctx, [730, 630, 1150, 1130], 9, () => 2.1);
        hatch(ctx, [730, 900, 1150, 1130], 16, 0.7, random);
      });
      panel(ctx, [50, 1160, 1150, 1650], () => {
        dots(ctx, [50, 1160, 1150, 1650], 12, (_, y) => 4.4 - y * 3.6);
        person(ctx, 880, 1370, 1, true);
        box(ctx, [90, 1190, 560, 1270], '#fff');
        box(ctx, [90, 1540, 620, 1616], '#111');
      });
    },
    texts: [
      { text: '翌朝、町は\n静まり返って\nいた。', kind: 'caption', x: 1084, y: 112, size: 40, font: SANS },
      { text: '誰もいない', kind: 'free', x: 230, y: 120, size: 58, font: ANTIQUE, stroke: '#fff', strokeWidth: 12 },
      { text: '夢を見て\nいたのか', kind: 'free', x: 610, y: 690, size: 48, fill: '#fff' },
      { text: 'あの日の約束', kind: 'free', x: 985, y: 690, size: 52, font: ANTIQUE, stroke: '#fff', strokeWidth: 12 },
      { text: '三年後　東京駅', kind: 'caption', x: 116, y: 1206, size: 46, font: SANS, horizontal: true },
      { text: '物語はここから始まる', kind: 'caption', x: 112, y: 1554, size: 44, font: SANS, horizontal: true, fill: '#fff' },
    ],
  },
  {
    // Drawn sounds over speed lines and hatching, with shouted dialogue.
    name: 'effects',
    art(ctx, random) {
      panel(ctx, [50, 50, 1150, 720], () => {
        speedLines(ctx, 600, 400, 250, random);
        person(ctx, 600, 330, 1.15, false);
        burst(ctx, 985, 270, 105, 140, random);
      });
      panel(ctx, [50, 750, 560, 1230], () => {
        hatch(ctx, [50, 750, 560, 1230], 12, 0.9, random);
        hatch(ctx, [50, 990, 560, 1230], 12, -0.9, random);
        balloon(ctx, 440, 920, 84, 128);
      });
      panel(ctx, [590, 750, 1150, 1230], () => {
        dots(ctx, [590, 750, 1150, 1230], 10, (x) => 0.6 + x * 3.4);
        person(ctx, 860, 1010, 0.9, true);
      });
      panel(ctx, [50, 1260, 1150, 1650], () => {
        speedLines(ctx, 480, 1450, 190, random);
        person(ctx, 480, 1420, 0.9, false);
        burst(ctx, 960, 1440, 112, 130, random);
      });
    },
    texts: [
      { text: 'ドドドド', kind: 'effect', x: 260, y: 100, size: 120, font: HEAVY, stroke: '#fff', strokeWidth: 16, rotate: -6 },
      { text: '逃げろ\nーっ！！', kind: 'balloon', x: 1040, y: 172, size: 46, font: SANS },
      { text: 'バキッ', kind: 'effect', x: 90, y: 1040, size: 108, font: HEAVY, stroke: '#fff', strokeWidth: 16, horizontal: true, rotate: -8 },
      { text: '何の音\nだ！？', kind: 'balloon', x: 484, y: 836, size: 40 },
      { text: 'ゴゴゴ', kind: 'effect', x: 1120, y: 800, size: 104, font: HEAVY, stroke: '#fff', strokeWidth: 14, rotate: 5 },
      { text: '来るぞ！\n伏せろ！', kind: 'balloon', x: 1014, y: 1346, size: 44, font: SANS },
      { text: 'ザッ', kind: 'effect', x: 150, y: 1330, size: 100, font: HEAVY, fill: '#fff', stroke: '#000', strokeWidth: 12, horizontal: true },
    ],
  },
  {
    // Small handwriting, and drawings that look like text but are not.
    name: 'small',
    art(ctx, random) {
      panel(ctx, [50, 50, 700, 640], () => {
        person(ctx, 300, 290, 1.1, false);
        balloon(ctx, 575, 235, 92, 140, [440, 390]);
        // Strain marks and the circles that trail from a thought.
        for (let i = 0; i < 6; i++) stroke(ctx, [[120 + i * 9, 180 - i * 6], [96 + i * 6, 130 - i * 8]], 4);
        for (const [x, y, r] of [[470, 520, 20], [505, 565, 14], [532, 600, 9]]) { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.lineWidth = 4; ctx.strokeStyle = '#000'; ctx.stroke(); }
      });
      panel(ctx, [730, 50, 1150, 640], () => {
        // Stairs and a railing.
        for (let i = 0; i < 14; i++) { stroke(ctx, [[760 + i * 26, 610 - i * 30], [786 + i * 26, 610 - i * 30], [786 + i * 26, 580 - i * 30]], 5); stroke(ctx, [[773 + i * 26, 605 - i * 30], [773 + i * 26, 520 - i * 30]], 3); }
      });
      panel(ctx, [50, 670, 1150, 1160], () => {
        bricks(ctx, [50, 670, 520, 1160]);
        // A window with blinds and a shelf of books.
        for (let i = 0; i < 20; i++) stroke(ctx, [[600, 720 + i * 16], [820, 720 + i * 16]], 5);
        for (let x = 870; x < 1100;) { const w = 14 + random() * 20, h = 120 + random() * 60; ctx.lineWidth = 4; ctx.strokeRect(x, 1000 - h, w, h); x += w + 4; }
        person(ctx, 330, 900, 0.95, true);
        balloon(ctx, 470, 850, 78, 120);
      });
      panel(ctx, [50, 1190, 1150, 1650], () => {
        dots(ctx, [50, 1190, 1150, 1650], 11, (x) => 2.6 - x * 2);
        person(ctx, 700, 1390, 1, false);
        balloon(ctx, 1010, 1370, 92, 132, [840, 1500]);
      });
    },
    texts: [
      { text: '今日は\nここまで\nにしよう。', kind: 'balloon', x: 634, y: 146, size: 36 },
      { text: 'ふう', kind: 'free', x: 190, y: 420, size: 46, font: HAND, stroke: '#000', strokeWidth: 2.5 },
      { text: 'ねむい', kind: 'free', x: 1115, y: 470, size: 44, font: HAND, stroke: '#000', strokeWidth: 2.5 },
      { text: 'お茶でも\n飲む？', kind: 'balloon', x: 512, y: 776, size: 34 },
      { text: 'ぐう〜', kind: 'free', x: 690, y: 1080, size: 46, font: HAND, stroke: '#000', strokeWidth: 2.5, horizontal: true },
      { text: 'お腹\nすいた…', kind: 'balloon', x: 1052, y: 1290, size: 36 },
      { text: 'てへっ', kind: 'free', x: 550, y: 1240, size: 50, stroke: '#fff', strokeWidth: 10 },
    ],
  },
  {
    // Handwritten notes with a white edge across the outlines of balloons.
    name: 'notes',
    art(ctx, random) {
      panel(ctx, [50, 50, 620, 620], () => {
        dots(ctx, [50, 50, 620, 620], 9, () => 2);
        balloon(ctx, 215, 260, 118, 160);
        balloon(ctx, 470, 380, 104, 150, [330, 560]);
      });
      panel(ctx, [650, 50, 1150, 620], () => {
        hatch(ctx, [650, 50, 1150, 620], 14, 0.6, random);
        balloon(ctx, 800, 250, 110, 150);
        balloon(ctx, 1030, 420, 90, 130);
      });
      panel(ctx, [50, 650, 700, 1130], () => {
        person(ctx, 380, 850, 0.95, true);
        balloon(ctx, 170, 850, 96, 140, [290, 1030]);
        // Cut by the frame, and open on the side of the speaker: neither may be closed.
        balloon(ctx, 690, 800, 110, 140);
      });
      panel(ctx, [730, 650, 1150, 1130], () => {
        dots(ctx, [730, 650, 1150, 1130], 11, (_, y) => 1 + y * 3);
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.ellipse(940, 880, 120, 160, 0, 0, Math.PI * 2); ctx.fill();
        ctx.lineWidth = 4; ctx.strokeStyle = '#000';
        ctx.beginPath(); ctx.ellipse(940, 880, 120, 160, 0, 0.35 * Math.PI, 2.2 * Math.PI); ctx.stroke();
      });
      panel(ctx, [50, 1160, 1150, 1650], () => {
        dots(ctx, [50, 1160, 1150, 1650], 10, (x) => 3.2 - x * 2.2);
        balloon(ctx, 250, 1390, 130, 165);
        person(ctx, 580, 1390, 0.95, false);
        balloon(ctx, 930, 1390, 140, 170, [720, 1560]);
      });
    },
    texts: [
      { text: 'どこに\n行くの？', kind: 'balloon', x: 258, y: 165, size: 40 },
      { text: 'えっ', kind: 'free', x: 312, y: 108, size: 38, font: HAND, stroke: '#fff', strokeWidth: 14, pen: 2 },
      { text: 'ちょっと\nそこまで。', kind: 'balloon', x: 512, y: 285, size: 38 },
      { text: 'にやにや', kind: 'free', x: 384, y: 372, size: 34, font: HAND, stroke: '#fff', strokeWidth: 14, pen: 2 },
      { text: '本当に\n大丈夫？', kind: 'balloon', x: 842, y: 160, size: 38 },
      { text: 'じー…', kind: 'free', x: 836, y: 384, size: 40, font: HAND, stroke: '#fff', strokeWidth: 14, pen: 2, horizontal: true },
      { text: '平気\nだよ。', kind: 'balloon', x: 1066, y: 350, size: 38 },
      { text: 'もう遅い\nから。', kind: 'balloon', x: 210, y: 762, size: 36 },
      { text: 'はぁ', kind: 'free', x: 270, y: 704, size: 40, font: HAND, stroke: '#fff', strokeWidth: 14, pen: 2 },
      { text: '待って', kind: 'balloon', x: 646, y: 742, size: 40 },
      { text: 'まだ\nいたの？', kind: 'balloon', x: 982, y: 790, size: 40 },
      { text: 'びくっ', kind: 'free', x: 838, y: 752, size: 38, font: HAND, stroke: '#fff', strokeWidth: 14, pen: 2 },
      { text: '帰りたく\nないんだ。', kind: 'balloon', x: 292, y: 1290, size: 42 },
      { text: 'ぼそっ', kind: 'free', x: 344, y: 1450, size: 40, font: HAND, stroke: '#fff', strokeWidth: 14, pen: 2 },
      { text: 'それなら\n一緒に\n行こう。', kind: 'balloon', x: 994, y: 1290, size: 42 },
      { text: 'ぽんっ', kind: 'free', x: 820, y: 1494, size: 38, font: HAND, stroke: '#fff', strokeWidth: 14, pen: 2, horizontal: true },
    ],
  },
];

const TURNED = new Set('ー〜…—');
const CORNER = new Set('。、');

function letters(ctx: CanvasRenderingContext2D, text: Text): void {
  const { x, y, size, font = ANTIQUE, fill = '#000', stroke: edge, strokeWidth = 0, pen = 0, horizontal, rotate = 0 } = text;
  ctx.save();
  ctx.font = `${font === SANS ? 900 : 400} ${size}px ${font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.translate(x, y);
  ctx.rotate((rotate * Math.PI) / 180);
  const draw = (char: string, cx: number, cy: number): void => {
    ctx.save();
    ctx.translate(cx, cy);
    if (!horizontal && TURNED.has(char)) ctx.rotate(Math.PI / 2);
    if (!horizontal && CORNER.has(char)) ctx.translate(size * 0.6, -size * 0.6);
    if (edge) { ctx.lineWidth = strokeWidth; ctx.strokeStyle = edge; ctx.strokeText(char, 0, 0); }
    ctx.fillStyle = fill;
    ctx.fillText(char, 0, 0);
    if (pen) { ctx.lineWidth = pen; ctx.strokeStyle = fill; ctx.strokeText(char, 0, 0); }
    ctx.restore();
  };
  // Every edge first, so that one letter's edge does not cover its neighbour.
  text.text.split('\n').forEach((line, column) => [...line].forEach((char, row) => {
    if (horizontal) draw(char, size * (row + 0.5), size * (column * 1.35 + 0.5));
    else draw(char, -size * (column * 1.35 + 0.5), size * (row * 1.04 + 0.5));
  }));
  ctx.restore();
}

function canvas(): CanvasRenderingContext2D {
  const element = document.createElement('canvas');
  element.width = WIDTH;
  element.height = HEIGHT;
  const ctx = element.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('No canvas');
  return ctx;
}

/** Both pictures of a page, and the box that each text covers, taken from the pixels it changed. */
export function drawPage(page: Page, seed: number): { raw: HTMLCanvasElement; art: HTMLCanvasElement; lines: Line[] } {
  const art = canvas();
  art.fillStyle = '#fff';
  art.fillRect(0, 0, WIDTH, HEIGHT);
  page.art(art, randomFrom(seed));
  const raw = canvas();
  raw.drawImage(art.canvas, 0, 0);
  const lines = page.texts.map((text): Line => {
    const before = raw.getImageData(0, 0, WIDTH, HEIGHT).data;
    letters(raw, text);
    const after = raw.getImageData(0, 0, WIDTH, HEIGHT).data;
    const box: Box = [WIDTH, HEIGHT, 0, 0];
    for (let y = 0, i = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++, i += 4) {
        if (before[i] === after[i]) continue;
        box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x + 1); box[3] = Math.max(box[3], y + 1);
      }
    }
    return { text: text.text, kind: text.kind, box };
  });
  return { raw: raw.canvas, art: art.canvas, lines };
}

export async function loadFonts(): Promise<void> {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = FONTS;
  await new Promise((resolve, reject) => { link.onload = resolve; link.onerror = reject; document.head.append(link); });
  for (const page of PAGES) {
    for (const { text, font = ANTIQUE } of page.texts) {
      const loaded = await document.fonts.load(`${font === SANS ? 900 : 400} 40px ${font}`, text);
      if (!loaded.length) throw new Error(`Font not loaded: ${font}`);
    }
  }
}
