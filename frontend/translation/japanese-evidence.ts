import { type DialogueKind, type OcrEvidenceRead } from '../types/domain.js';

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const JAPANESE_TEXT = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々〆ー]+$/u;
const HAN_ONLY = /^[\p{Script=Han}々]+$/u;
const KANA_RUN = /^[ァ-ヺ]{2,6}ー*$/u;

function reading(text: string, kind: DialogueKind): string {
  const normalized = text.normalize('NFKC').replace(/[\p{P}\p{Z}\s〜~♪♡]+/gu, '');
  const content =
    kind === 'dialogue'
      ? normalized
          .replace(/\p{Nd}+/gu, '')
          .replace(/(?<=[\p{Script=Hiragana}\p{Script=Katakana}]{4})[A-Z]$/u, '')
      : normalized;
  if (!JAPANESE_TEXT.test(content)) return '';
  return content
    .replace(/[ぁ-ゖ]/g, char => String.fromCharCode(char.charCodeAt(0) + 0x60))
    .replace(/([ァ-ヺ])\1{2,}/gu, '$1$1');
}

function balloonPunctuation(text: string): string {
  const value = text.normalize('NFKC').replace(/\s/gu, '').replace(/[⋯⋮]/gu, '...').replace(/・/gu, '.');
  if (!/^(?:\.{2,}[!?]*|[!?]{1,4})$/u.test(value)) return '';
  return value.replace(/\.{2,}/gu, '…');
}

function sharedPairs(a: string, b: string): number {
  const pairs = new Map<string, number>();
  for (let i = 1; i < a.length; i++) {
    const pair = a.slice(i - 1, i + 1);
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  let count = 0;
  for (let i = 1; i < b.length; i++) {
    const pair = b.slice(i - 1, i + 1);
    const available = pairs.get(pair);
    if (!available) continue;
    pairs.set(pair, available - 1);
    count++;
  }
  return count;
}

// Scene captions and handwritten balloons often keep the same words across
// OCR views while disagreeing on individual glyphs or line breaks.
export function corroboratedJapanesePhrase(reads: ReadonlyArray<OcrEvidenceRead>): boolean {
  const phrases = reads.flatMap(({ text, confidence }) => {
    const value = reading(text, 'dialogue');
    return confidence >= 0.59 && value.length >= 6 && KANA.test(value) ? [{ value, confidence }] : [];
  });
  return phrases.some(({ value: a, confidence }, index) =>
    phrases.slice(index + 1).some(({ value: b, confidence: other }) => {
      if (Math.max(confidence, other) < 0.73) return false;
      const shared = sharedPairs(a, b);
      return shared >= 3 && shared >= 0.42 * (Math.max(a.length, b.length) - 1);
    }),
  );
}

export function corroboratedJapaneseBlock(reads: ReadonlyArray<OcrEvidenceRead>, score: number): boolean {
  if (
    score >= 0.80 &&
    reads.filter(({ text, confidence }) => {
      const value = reading(text, 'dialogue');
      return confidence >= 0.55 && value.length >= 6 && (value.match(/[ァ-ヺ]/gu)?.length ?? 0) >= 3;
    }).length >= 2
  ) {
    return true;
  }
  // Two detectors agree on the box. For stylized text, require two actual
  // katakana readings with a shared stem even if individual letters differ.
  if (score < 0.32) return false;
  const readings = reads
    .filter(({ text, confidence }) => confidence >= 0.28 && /[ァ-ヺ]{3}/u.test(text.normalize('NFKC')))
    .map(({ text, confidence }) => ({ text: reading(text, 'free_text'), confidence }))
    .filter(({ text }) => KANA_RUN.test(text));
  return readings.some((a, index) =>
    readings
      .slice(index + 1)
      .some(
        b =>
          Math.max(a.confidence, b.confidence) >= 0.36 &&
          a.text.slice(0, 2) === b.text.slice(0, 2) &&
          sharedPairs(a.text, b.text) >= 2,
      ),
  );
}

export function confirmedSceneJapanese(
  reads: ReadonlyArray<OcrEvidenceRead>,
  {
    japanesePage = false,
    support = 0,
    matched = false,
    isolatedEffect = false,
    sfx = false,
  }: { japanesePage?: boolean; support?: number; matched?: boolean; isolatedEffect?: boolean; sfx?: boolean } = {},
): boolean {
  const candidates = reads.flatMap(({ text, confidence }) => {
    const value = reading(text, 'free_text').replace(/^ー+/u, '');
    const content = value.replace(/[ッー]+$/u, '') || value;
    return content
      ? [{ content, confidence, length: value.length, extended: /[〜～~ー]/u.test(text) }]
      : [];
  });
  for (const [index, a] of candidates.entries()) {
    for (const b of candidates.slice(index + 1)) {
      const weak = Math.min(a.confidence, b.confidence);
      const strong = Math.max(a.confidence, b.confidence);
      if (
        a.content === b.content &&
        japanesePage &&
        HAN_ONLY.test(a.content) &&
        weak >= (a.content.length > 1 ? 0.87 : 0.97)
      ) {
        return true;
      }
      if (!KANA.test(a.content) || !KANA.test(b.content)) continue;
      if (a.content === b.content) {
        if (Math.min(a.length, b.length) > 1 && weak >= 0.61 && strong >= 0.69) return true;
        if ((support >= 0.55 || (matched && support >= 0.29)) && weak >= 0.88 && strong >= 0.95) return true;
        if (a.extended && b.extended && (support >= 0.42 || (matched && support >= 0.31)) && weak >= 0.74) {
          return true;
        }
        if (
          matched &&
          isolatedEffect &&
          support >= 0.60 &&
          Math.min(a.length, b.length) > 1 &&
          weak >= 0.51 &&
          strong >= 0.67
        ) {
          return true;
        }
        if (japanesePage && matched && isolatedEffect && support >= 0.29 && weak >= 0.60 && strong >= 0.66) {
          return true;
        }
        if (
          japanesePage &&
          matched &&
          sfx &&
          support >= 0.75 &&
          Math.min(a.length, b.length) >= 2 &&
          weak >= 0.30 &&
          strong >= 0.40
        ) {
          return true;
        }
      }
      if (a.content.length >= 7 && b.content.length >= 7 && weak >= 0.52 && strong >= 0.62) {
        const shared = sharedPairs(a.content, b.content);
        if (shared >= 5 && shared >= 0.34 * (Math.max(a.content.length, b.content.length) - 1)) return true;
      }
    }
  }
  if (japanesePage && matched && support >= 0.42 && candidates.length >= 3) {
    const [first] = candidates;
    if (
      first.content.length === 1 &&
      KANA.test(first.content) &&
      candidates.every(candidate => candidate.content === first.content) &&
      candidates.filter(candidate => candidate.confidence >= 0.50).length >= 2 &&
      candidates.some(candidate => candidate.confidence >= 0.75)
    ) {
      return true;
    }
  }
  // A second detector independently located the same lettering. One clear
  // repeated kana sequence can suffice when tight crops clipped the outlines.
  return (
    japanesePage &&
    matched &&
    support >= 0.45 &&
    candidates.some(
      ({ content, confidence }) =>
        confidence >= 0.60 &&
        /^[ァ-ヺ]{4,}$/u.test(content) &&
        content.slice(0, 2) === content.slice(2, 4),
    )
  );
}

export function confirmedJapanese(
  reads: ReadonlyArray<OcrEvidenceRead>,
  kind: DialogueKind,
  {
    separated = false,
    japanesePage = false,
    detected = false,
    inBalloon = false,
  }: { separated?: boolean; japanesePage?: boolean; detected?: boolean; inBalloon?: boolean } = {},
): boolean {
  if (kind === 'dialogue' && japanesePage && inBalloon) {
    const punctuation = reads
      .filter(({ confidence }) => confidence >= 0.85)
      .map(({ text }) => balloonPunctuation(text))
      .filter(Boolean);
    if (new Set(punctuation).size < punctuation.length) return true;
  }
  const candidates = reads.map(({ text, confidence }) => ({
    text: reading(text, kind),
    confidence,
    katakana: /[ァ-ヺ]{2}/u.test(text.normalize('NFKC')),
  }));
  const separatedEvidence =
    separated &&
    candidates.length === 3 &&
    candidates.every(({ text }) => KANA_RUN.test(text)) &&
    candidates.some(({ confidence }) => confidence >= 0.50);
  for (const [index, a] of candidates.entries()) {
    if (!a.text) continue;
    for (const b of candidates.slice(index + 1)) {
      if (!b.text) continue;
      const weakest = Math.min(a.confidence, b.confidence);
      const strongest = Math.max(a.confidence, b.confidence);
      // A stable han-only reading needs a separate, kana-bearing region on
      // the page to provide Japanese context.
      if (
        japanesePage &&
        a.text === b.text &&
        HAN_ONLY.test(a.text) &&
        (weakest >= (a.text.length === 1 ? 0.97 : 0.90) ||
          (detected && a.text.length > 1 && weakest >= 0.80 && strongest >= 0.94))
      ) {
        return true;
      }
      const aCore = a.text.replace(/[ッー]+$/u, '');
      const bCore = b.text.replace(/[ッー]+$/u, '');
      if (!KANA.test(aCore) || !KANA.test(bCore)) continue;
      if (kind === 'dialogue' && aCore === bCore && weakest >= 0.55) return true;
      if (kind !== 'free_text') continue;
      if (
        aCore === bCore &&
        (Math.min(a.text.length, b.text.length) === 1
          ? weakest >= 0.90
          : weakest >= 0.46 && strongest >= 0.80)
      ) {
        return true;
      }
      // The crop can read different kana sequences while still showing that
      // the underlying effect is kana lettering.
      if (weakest >= 0.46 && strongest >= 0.90 && [a.text, b.text].every(text => KANA_RUN.test(text))) {
        return true;
      }
      if (
        detected &&
        japanesePage &&
        weakest >= 0.64 &&
        strongest >= 0.72 &&
        [a.text, b.text].every(text => KANA_RUN.test(text)) &&
        a.text.slice(0, 2) === b.text.slice(0, 2)
      ) {
        return true;
      }
      // A cut that separated detached marks can read more weakly. Require a
      // shared katakana prefix in two views before cleaning that part alone.
      if (
        separatedEvidence &&
        a.katakana &&
        b.katakana &&
        weakest >= 0.25 &&
        strongest >= 0.40 &&
        a.text.slice(0, 2) === b.text.slice(0, 2)
      ) {
        return true;
      }
    }
  }
  return (
    kind === 'free_text' &&
    detected &&
    japanesePage &&
    candidates.some(
      ({ text, confidence }) =>
        /^[ァ-ヺ]{1,3}ッ$/u.test(text) && KANA.test(text.slice(0, -1)) && confidence >= 0.82,
    )
  );
}

export function corroboratedOutlinedJapanese(
  reads: ReadonlyArray<OcrEvidenceRead>,
  isolated: OcrEvidenceRead,
  contrast: OcrEvidenceRead,
): boolean {
  if (!isolated.confidence) return false;
  const text = reading(contrast.text, 'free_text');
  if (KANA_RUN.test(text) && KANA.test(text.replace(/[ッー]+$/u, '')) && contrast.confidence >= 0.52) {
    return true;
  }
  const candidates = [...reads, isolated]
    .filter(({ confidence }) => confidence >= 0.46)
    .map(({ text: value }) => reading(value, 'free_text'))
    .filter(value => KANA_RUN.test(value) && KANA.test(value.replace(/[ッー]+$/u, '')));
  return new Set(candidates).size < candidates.length;
}

// Used only with a layout detection, Japanese page context, and an isolated
// light-ink component mask. It verifies script rather than exact transcription.
export function confirmedWhiteJapanese(reads: ReadonlyArray<OcrEvidenceRead>): boolean {
  const candidates = reads
    .filter(({ text, confidence }) => confidence >= 0.40 && !/[A-Za-z0-9一-龯]/u.test(text))
    .map(({ text }) => text.replace(/[\p{P}\p{S}\s]/gu, ''))
    .filter(text => /^[ぁ-ゖァ-ヺー]{3,}$/u.test(text) && new Set(text).size >= 3);
  if (candidates.length < 3) return false;
  return candidates.some((a, i) =>
    candidates.slice(i + 1).some(b => {
      for (let j = 0; j < a.length - 2; j++) if (b.includes(a.slice(j, j + 3))) return true;
      return false;
    }),
  );
}

// Preserve an unverified mixed numeral/Japanese caption as a whole when
// OCR views share a numeric anchor, even if another numeral changes script.
export function numericCaptionEvidence(reads: ReadonlyArray<OcrEvidenceRead>): boolean {
  const candidates = reads.flatMap(({ text, confidence }) => {
    const value = text.normalize('NFKC');
    const digits = value.match(/[0-9]+/g);
    const letters = value.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu);
    return confidence >= 0.35 && digits && letters && letters.length >= 4 ? [{ digits, confidence }] : [];
  });
  return candidates.some((a, index) =>
    candidates
      .slice(index + 1)
      .some(b => Math.max(a.confidence, b.confidence) >= 0.60 && a.digits.some(value => b.digits.includes(value))),
  );
}
