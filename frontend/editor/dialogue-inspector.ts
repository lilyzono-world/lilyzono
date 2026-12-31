import { localize, onUiLanguageChange, t, tf } from '../i18n.js';
import { QUICK_PRONOUN_PAIRS } from '../translation/pronoun-memory.js';
import { hasBlockGeometry, identifyBlocks, sceneBlock } from '../project/image-scene.js';
import { languageOfPage } from '../ocr/source-scripts.js';
import { freeTextOcrFlags } from '../quality/quality-check.js';
import { maybeById } from '../types/dom.js';
import { fontOptions, showDefaultFont } from './font-choices.js';
import {
  asNormalizedBox,
  type DialogueEntry,
  type EntryStyle,
  type FontRole,
  type HistorySnapshot,
  type HistoryState,
  type NormalizedBox,
  type PageHistory,
  type PageState,
  type SourceLanguage,
  type TextShape,
} from '../types/domain.js';
import {
  chosenDialogueFont,
  ENGLISH_DIALOGUE_FONT,
  ensureExtraFontsLoaded,
  inDialogueFont,
  installedDialogueFont,
  listAvailableFonts,
  MANGA_DIALOGUE_FONT,
  preparePresetFonts,
  VIETNAMESE_HANDWRITING_FONT,
  withDialogueFont,
} from '../lettering/preset-fonts.js';

const initialBox = asNormalizedBox({ left: 0.25, top: 0.4, right: 0.75, bottom: 0.6 });
const SOURCE_LABELS: Record<SourceLanguage, [string, string]> = {
  ja: ['dyn.inspector.srcJa', 'Chữ Nhật'],
  ko: ['dyn.inspector.srcKo', 'Chữ Hàn'],
  zh: ['dyn.inspector.srcZh', 'Chữ Trung'],
  en: ['dyn.inspector.srcEn', 'Chữ Anh'],
  auto: ['dyn.inspector.srcAuto', 'Chữ gốc'],
};
const labelDefs = {
  font: ['dyn.inspector.styleFont', 'Font của vùng'],
  size: ['dyn.inspector.styleSize', 'Cỡ chữ (px)'],
  leading: ['dyn.inspector.styleLeading', 'Giãn dòng'],
  fill: ['dyn.inspector.styleFill', 'Màu chữ'],
  align: ['dyn.inspector.styleAlign', 'Căn chữ'],
  stroke: ['dyn.inspector.styleStroke', 'Viền (px)'],
  strokeFill: ['dyn.inspector.styleStrokeFill', 'Màu viền'],
  bold: ['dyn.inspector.styleBold', 'Đậm'],
  italic: ['dyn.inspector.styleItalic', 'Nghiêng'],
  uppercase: ['dyn.inspector.styleUppercase', 'IN HOA'],
  letterSpacing: ['dyn.inspector.styleLetterSpacing', 'Giãn chữ (px)'],
  vertical: ['dyn.inspector.styleVertical', 'Chữ dọc'],
  fillEnd: ['dyn.inspector.styleFillEnd', 'Màu chuyển sắc'],
  curve: ['dyn.inspector.styleCurve', 'Uốn cong'],
  rotate: ['dyn.inspector.styleRotate', 'Xoay (°)'],
  shadow: ['dyn.inspector.styleShadow', 'Đổ bóng'],
} as const;

type KoharuPresetId = 'dialogue' | 'manga' | 'manga-vi' | 'thought' | 'narration' | 'shout' | 'dark' | 'sfx';

interface KoharuStylePreset {
  id: KoharuPresetId;
  i18nKey: string;
  viLabel: string;
  fontRole: FontRole;
  kind?: DialogueEntry['kind'];
  style: EntryStyle;
}

function rgbToHex(value: unknown, fallback: string): string {
  if (Array.isArray(value) && value.length >= 3) {
    const hex = value
      .slice(0, 3)
      .map(n => Math.max(0, Math.min(255, Math.round(Number(n) || 0))).toString(16).padStart(2, '0'))
      .join('');
    return `#${hex}`;
  }
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

function hexToRgb(hex: string): [number, number, number] | undefined {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return undefined;
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

/** The entry of the font list that opens the default font in Settings. No font has this name. */
const CHANGE_DEFAULT = '@default';

export const KOHARU_STYLE_PRESETS: readonly KoharuStylePreset[] = [
  {
    id: 'dialogue',
    i18nKey: 'dyn.inspector.presetDialogue',
    viLabel: 'Thoại',
    fontRole: 'normal',
    style: {
      font: MANGA_DIALOGUE_FONT,
      leading: undefined,
      bold: false,
      italic: false,
      uppercase: undefined,
      fill: [0, 0, 0],
      strokeFill: [255, 255, 255],
      stroke: 0,
      align: 'center',
      shadow: false,
      letterSpacing: 0,
    },
  },
  {
    id: 'manga',
    i18nKey: 'dyn.inspector.presetManga',
    viLabel: 'Thoại manga',
    fontRole: 'normal',
    style: {
      font: MANGA_DIALOGUE_FONT,
      leading: undefined,
      align: 'center',
      bold: false,
      italic: false,
      uppercase: undefined,
      stroke: 0,
      shadow: false,
      letterSpacing: 0,
      vertical: false,
      curve: 0,
      rotate: 0,
    },
  },
  {
    id: 'manga-vi',
    i18nKey: 'dyn.inspector.presetMangaVi',
    viLabel: 'Manga Việt',
    fontRole: 'normal',
    style: {
      mangaVi: true, font: MANGA_DIALOGUE_FONT, leading: undefined,
      uppercase: true, bold: false, italic: false, align: 'center',
      fill: [0, 0, 0], strokeFill: [255, 255, 255], stroke: 0,
      vertical: false, shadow: false, letterSpacing: 0, curve: 0, rotate: 0, fillEnd: undefined,
    },
  },
  {
    id: 'thought',
    i18nKey: 'dyn.inspector.presetThought',
    viLabel: 'Suy nghĩ',
    fontRole: 'thought',
    style: {
      font: 'Lora',
      bold: false,
      italic: true,
      uppercase: false,
      fill: [30, 41, 59],
      strokeFill: [255, 255, 255],
      stroke: 0,
      align: 'center',
      shadow: false,
      letterSpacing: 0,
    },
  },
  {
    id: 'narration',
    i18nKey: 'dyn.inspector.presetNarration',
    viLabel: 'Tường thuật',
    fontRole: 'square',
    style: {
      font: 'Be Vietnam Pro',
      bold: false,
      italic: false,
      uppercase: false,
      fill: [15, 23, 42],
      strokeFill: [255, 255, 255],
      stroke: 0,
      align: 'left',
      shadow: false,
      letterSpacing: 0,
    },
  },
  {
    id: 'shout',
    i18nKey: 'dyn.inspector.presetShout',
    viLabel: 'Hét / Nhấn',
    fontRole: 'sfx',
    style: {
      font: 'Bangers',
      bold: true,
      italic: false,
      uppercase: true,
      fill: [0, 0, 0],
      strokeFill: [255, 255, 255],
      stroke: 3,
      align: 'center',
      shadow: false,
      letterSpacing: 0.5,
    },
  },
  {
    id: 'dark',
    i18nKey: 'dyn.inspector.presetDark',
    viLabel: 'Nền tối',
    fontRole: 'normal',
    style: {
      font: 'Be Vietnam Pro',
      bold: true,
      italic: false,
      uppercase: false,
      fill: [255, 255, 255],
      strokeFill: [0, 0, 0],
      stroke: 3,
      align: 'center',
      shadow: true,
      letterSpacing: 0,
    },
  },
  {
    id: 'sfx',
    i18nKey: 'dyn.inspector.presetSfx',
    viLabel: 'SFX',
    fontRole: 'sfx',
    kind: 'free_text',
    style: {
      font: 'Bangers',
      bold: true,
      italic: false,
      uppercase: true,
      fill: [220, 38, 38],
      strokeFill: [255, 255, 255],
      stroke: 4,
      align: 'center',
      shadow: true,
      letterSpacing: 1,
    },
  },
];

interface CustomStylePreset {
  id: string;
  name: string;
  fontRole?: FontRole;
  style: EntryStyle;
}

const CUSTOM_PRESETS_STORAGE_KEY = 'lilyzono.custom.presets';
const MAX_CUSTOM_PRESETS = 12;

export function loadCustomStylePresets(): CustomStylePreset[] {
  try {
    const raw = globalThis.localStorage?.getItem?.(CUSTOM_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is CustomStylePreset =>
          Boolean(item && typeof item.id === 'string' && typeof item.name === 'string' && item.style && typeof item.style === 'object'),
      )
      .slice(0, MAX_CUSTOM_PRESETS);
  } catch {
    return [];
  }
}

function writeCustomStylePresets(list: ReadonlyArray<CustomStylePreset>): CustomStylePreset[] {
  const trimmed = list.slice(0, MAX_CUSTOM_PRESETS);
  try {
    globalThis.localStorage?.setItem?.(CUSTOM_PRESETS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {}
  return trimmed;
}

export function saveCustomStylePreset(
  name: string,
  style: EntryStyle,
  fontRole?: FontRole,
): CustomStylePreset[] {
  const cleanName = name.trim().slice(0, 24);
  if (!cleanName) return loadCustomStylePresets();
  const existing = loadCustomStylePresets().filter(item => item.name.toLowerCase() !== cleanName.toLowerCase());
  const nextItem: CustomStylePreset = {
    id: `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    ...(fontRole ? { fontRole } : {}),
    style: { ...style },
  };
  return writeCustomStylePresets([nextItem, ...existing]);
}

export function deleteCustomStylePreset(id: string): CustomStylePreset[] {
  const next = loadCustomStylePresets().filter(item => item.id !== id);
  return writeCustomStylePresets(next);
}

type StyleKey = keyof typeof labelDefs;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text: string, action: string): HTMLButtonElement {
  const node = element('button', text);
  node.dataset.action = action;
  node.type = 'button';
  node.className = 'btn btn-secondary';
  return node;
}

function field(label: string, control: HTMLElement): HTMLLabelElement {
  const wrap = element('label');
  wrap.className = 'field';
  const caption = element('span', label);
  caption.className = 'field-label';
  wrap.append(caption, control);
  return wrap;
}

export type LineField = 'translation' | 'ja' | 'unplaced';

/** New text for one line of a page. */
export interface LineEdit {
  field: LineField;
  /** Position among the page's lines, or among the lines without a box for `unplaced`. */
  index: number;
  text: string;
}

export interface DialogueInspectorHandle {
  wrapper: HTMLDivElement;
  /** Font, size, colour and alignment of the selected line. */
  styleBar: HTMLDivElement;
  statusLine: HTMLParagraphElement;
  /** Selects a line, or none with -1. */
  choose(next: number, focus?: boolean, open?: boolean): void;
  /** Selects part of a line's text, once `choose` has shown the line. */
  selectText(field: Exclude<LineField, 'unplaced'>, start: number, end: number): void;
  add(room: NormalizedBox, text?: string, unplacedIndex?: number): void;
  duplicateSelected(): boolean;
  action(name: 'remove' | 'undo' | 'redo'): boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  applyBatchStyle(style: EntryStyle, font: string): void;
  /** Changes several lines as one step. Steps with the same group on other pages are undone with it. */
  editLines(edits: ReadonlyArray<LineEdit>, label: string, group?: string): void;
  /**
   * Undoes or redoes a group if it is the step in turn on this page: `moved` when that changed a line here, `later`
   * when the group changed lines here but newer edits keep it in place.
   */
  travelGroup(name: 'undo' | 'redo', group: string): 'moved' | 'later' | undefined;
  /** Puts the lines that have one font in another, as one step. False when there are none. */
  replaceFont(from: string, to: string): boolean;
  applyTranslations(translations: ReadonlyArray<string>, label?: string): void;
  applySources(sources: ReadonlyArray<{ id: string; text: string }>): void;
  /** Shows the page number again after pages were moved or removed. */
  renumber(): void;
  /** Names the font that "automatic" stands for, after the page was drawn again. */
  showAutomaticFont(): void;
  setExternalHover(i: number): void;
  setEntryTranslation(i: number, text: string): void;
  nudgeSize(delta: number): void;
  resetAutoSize(): void;
  applyPreset(presetId: string): boolean;
  toggleVisibility(i: number): void;
  retranslateSelected(): void;
  readonly entries: DialogueEntry[];
  readonly unplaced: string[];
  readonly font: string;
  readonly selected: number;
  readonly history: PageHistory;
  changeRoom(i: number, room: NormalizedBox, size?: number): void;
}

export function createDialogueInspector(
  page: PageState,
  {
    onChange,
    onSelect,
    notify,
    onRetranslateEntry,
    onHover,
    onApplyChapterStyle,
    onGroupTravel,
    onAutoContrast,
    onAutoContrastPage,
    closed,
  }: {
    onChange: () => void;
    onSelect: (open: boolean) => void;
    notify: (message: string, error?: boolean) => void;
    onRetranslateEntry?: (entry: DialogueEntry, extraInstruction?: string) => Promise<string>;
    onHover?: (index: number) => void;
    onApplyChapterStyle?: (style: EntryStyle, font: string) => number;
    /** Undo or redo reached a step made on several pages. Calls `travelGroup` on each of them, this one included. */
    onGroupTravel?: (name: 'undo' | 'redo', group: string) => void;
    onAutoContrast?: (entry: DialogueEntry) => Promise<{ dark: boolean; luma: number } | null>;
    onAutoContrastPage?: () => Promise<Array<{ dark: boolean; luma: number }> | null>;
    /** Aborted when the page is closed, so that nothing outside of it keeps it in memory. */
    closed?: AbortSignal;
  },
): DialogueInspectorHandle {
  let state: HistoryState = {
    entries: page.entries,
    unplaced: page.unplaced ?? [],
    font: page.font || 'Arial',
  };
  let index = state.entries.length ? 0 : -1;
  const past: HistorySnapshot[] = page.history?.past.slice() ?? [];
  const future: HistorySnapshot[] = page.history?.future.slice() ?? [];
  let revision = page.history?.current ?? t('dyn.inspector.initialRev', 'Bản ban đầu');
  let revisionGroup = page.history?.currentGroup;
  let lastEdit: { key: string; time: number } | undefined;
  const wrapper = element('div');
  wrapper.className = 'local-typeset-edits dialogue-inspector';
  const toolbar = element('div');
  toolbar.className = 'dialogue-actions';
  const addButton = button(t('dyn.inspector.add', 'Thêm vùng chữ'), 'dialogue_add');
  const undoButton = button(t('dyn.inspector.undo', 'Hoàn tác'), 'dialogue_undo');
  const redoButton = button(t('dyn.inspector.redo', 'Làm lại'), 'dialogue_redo');
  toolbar.append(addButton, undoButton, redoButton);
  const list = element('ol');
  list.className = 'dialogue-list';
  list.setAttribute('aria-label', t('dyn.inspector.listAria', 'Lớp thoại'));
  const details = element('section');
  details.className = 'dialogue-properties';
  const headRow = element('div');
  headRow.className = 'dialogue-head-row';
  const heading = element('h3');
  const coordsBadge = element('small');
  coordsBadge.className = 'dialogue-coords';
  headRow.append(heading, coordsBadge);
  const sourceLang = languageOfPage(page.sourceLang, page.entries);
  const sourceLabelKey = SOURCE_LABELS[sourceLang];
  const retranslateBubble = onRetranslateEntry ? button(t('dyn.inspector.retranslate', 'Dịch lại'), 'dialogue_retranslate') : null;
  const pronounSelect = onRetranslateEntry ? element('select') : null;
  const retranslatePronounBtn = onRetranslateEntry
    ? button(t('dyn.inspector.retranslatePronoun', 'Đổi xưng hô'), 'retranslate_pronoun')
    : null;
  if (pronounSelect && retranslatePronounBtn) {
    pronounSelect.className = 'pronoun-quick-select';
    pronounSelect.setAttribute('aria-label', localize('Chọn cặp xưng hô dịch lại'));
    pronounSelect.append(...QUICK_PRONOUN_PAIRS.map(pair => new Option(pair, pair)));
    retranslatePronounBtn.className = 'btn btn-ghost btn-sm';
  }
  const duplicateBtn = button(t('dyn.inspector.duplicate', 'Nhân bản'), 'dialogue_duplicate');
  const visibility = button(t('dyn.inspector.hide', 'Ẩn chữ'), 'dialogue_visibility');
  const remove = button(t('dyn.inspector.remove', 'Xóa vùng'), 'dialogue_remove');
  const controls = element('div');
  controls.className = 'dialogue-actions';
  controls.append(...(retranslateBubble ? [retranslateBubble] : []), duplicateBtn, visibility, remove);
  const pronounRetranslateRow = pronounSelect && retranslatePronounBtn ? element('div') : null;
  if (pronounRetranslateRow && pronounSelect && retranslatePronounBtn) {
    pronounRetranslateRow.className = 'pronoun-retranslate-row';
    pronounRetranslateRow.append(pronounSelect, retranslatePronounBtn);
  }

  const typography = element('div');
  typography.className = 'dialogue-typography';
  const styleInputs = {} as Record<StyleKey, HTMLInputElement | HTMLSelectElement>;
  const pageFont = element('input');
  const fontQuickSelect = element('select');
  fontQuickSelect.className = 'font-quick-select';
  fontQuickSelect.setAttribute('aria-label', localize('Chọn nhanh font'));
  const syncFontChoices = (): void => {
    const fonts = listAvailableFonts();
    const datalistId = 'lilyzono-font-datalist';
    let datalist = maybeById<HTMLDataListElement>(datalistId);
    if (!datalist && typeof document.body?.appendChild === 'function') {
      datalist = element('datalist');
      datalist.id = datalistId;
      document.body.appendChild(datalist);
    }
    if (datalist) {
      datalist.replaceChildren(
        ...fonts.map(({ family }) => {
          const opt = element('option');
          opt.value = family;
          return opt;
        }),
      );
    }
    const previous = styleInputs.font?.value.trim() ?? '';
    fontQuickSelect.replaceChildren(
      new Option(t('dyn.inspector.fontAutoPage', 'Theo trang (tự động)'), ''),
      ...fontOptions(),
      new Option(t('dyn.inspector.changeDefaultFont', 'Đổi font mặc định…'), CHANGE_DEFAULT),
    );
    if (previous && fonts.some(item => item.family === previous)) {
      fontQuickSelect.value = previous;
    } else {
      fontQuickSelect.value = '';
    }
    showAutomaticFont();
  };
  const showAutomaticFont = (): void => {
    const fallback = page.language === 'vi' ? VIETNAMESE_HANDWRITING_FONT : ENGLISH_DIALOGUE_FONT;
    pageFont.placeholder = tf('dyn.inspector.fontAuto', 'Tự động: {font}', { font: chosenDialogueFont() ?? installedDialogueFont() ?? fallback });
    const automatic = fontQuickSelect.options?.[0];
    if (!automatic) return;
    const entry = state.entries[index];
    const own = entry?.style?.font?.trim();
    const drawn = !own || own === MANGA_DIALOGUE_FONT ? page.drawnFonts?.[index] : undefined;
    const missing = (entry?.fontRole ?? 'normal') === 'normal' && !chosenDialogueFont() && !installedDialogueFont()
      && drawn === fallback;
    automatic.textContent = !drawn
      ? t('dyn.inspector.fontAutoPage', 'Theo trang (tự động)')
      : missing
        ? tf('dyn.inspector.fontAutoMissing', 'Tự động: {font} (máy chưa có 000 WildWords)', { font: drawn })
        : tf('dyn.inspector.fontAuto', 'Tự động: {font}', { font: drawn });
    fontQuickSelect.title = automatic.textContent;
    if (styleInputs.font) (styleInputs.font as HTMLInputElement).placeholder = drawn ?? '';
  };
  const stepSize = (delta: number): void => {
    const current = state.entries[index];
    if (!current) return;
    const raw = current.style?.size;
    const base = typeof raw === 'number' && Number.isFinite(raw) ? raw : 18;
    const next = Math.min(300, Math.max(5, Math.round(base + delta)));
    const inputEl = styleInputs.size as HTMLInputElement;
    inputEl.value = String(next);
    replace(
      index,
      { style: { ...current.style, size: next } },
      { keepFields: true, merge: `${index}:size` },
    );
  };
  const resetAutoSize = (): void => {
    const current = state.entries[index];
    if (!current) return;
    const inputEl = styleInputs.size as HTMLInputElement;
    if (inputEl) inputEl.value = '';
    const nextStyle: EntryStyle = { ...current.style };
    delete nextStyle.size;
    replace(index, { style: nextStyle }, { keepFields: true, label: 'Cỡ chữ tự động' });
  };
  const presetStrip = element('div');
  presetStrip.className = 'koharu-style-presets';
  const presetSelect = element('select');
  presetSelect.className = 'text-style-preset';
  // The presets for plain dialogue follow the default font.
  const presetStyle = ({ style }: KoharuStylePreset): EntryStyle =>
    style.font === MANGA_DIALOGUE_FONT ? inDialogueFont(style) : style;
  const applyPreset = (presetId: string): boolean => {
    const preset = KOHARU_STYLE_PRESETS.find(item => item.id === presetId);
    const current = state.entries[index];
    if (!preset || !current) return false;
    ensureExtraFontsLoaded();
    const nextStyle: EntryStyle = { ...current.style, ...presetStyle(preset) };
    if (!preset.style.mangaVi) delete nextStyle.mangaVi;
    replace(
      index,
      {
        fontRole: preset.fontRole,
        ...(preset.kind ? { kind: preset.kind } : {}),
        style: nextStyle,
      },
      { label: `Mẫu ${t(preset.i18nKey, preset.viLabel)}` },
    );
    return true;
  };
  const customPresetWrap = element('span');
  customPresetWrap.className = 'koharu-custom-presets';
  const savePresetBtn = button(t('dyn.inspector.presetSave', '+ Lưu mẫu'), 'preset_save');
  savePresetBtn.className = 'btn btn-ghost btn-sm koharu-preset-btn koharu-preset-save';
  const savePresetForm = element('div');
  savePresetForm.className = 'custom-preset-form';
  savePresetForm.hidden = true;
  const savePresetInput = element('input');
  savePresetInput.type = 'text';
  savePresetInput.maxLength = 24;
  savePresetInput.placeholder = t('dyn.inspector.presetSaveName', 'Tên mẫu kiểu…');
  const savePresetConfirm = button(t('dyn.inspector.presetSaveOk', 'Lưu'), 'preset_save_confirm');
  savePresetConfirm.className = 'btn btn-primary btn-sm';
  savePresetForm.append(savePresetInput, savePresetConfirm);
  const applyCustomPreset = (id: string): void => {
    const preset = loadCustomStylePresets().find(item => item.id === id);
    const current = state.entries[index];
    if (!preset || !current) return;
    ensureExtraFontsLoaded();
    replace(
      index,
      {
        ...(preset.fontRole ? { fontRole: preset.fontRole } : {}),
        style: { ...current.style, ...preset.style },
      },
      { label: `Mẫu ${preset.name}` },
    );
  };
  const renderPresetChoices = (): void => {
    const prompt = new Option(t('dyn.inspector.presetPrompt', 'Kiểu chữ'), '');
    prompt.disabled = true;
    presetSelect.replaceChildren(
      prompt,
      ...KOHARU_STYLE_PRESETS.map(preset => new Option(t(preset.i18nKey, preset.viLabel), preset.id)),
      ...loadCustomStylePresets().map(preset => new Option(preset.name, `custom:${preset.id}`)),
    );
  };
  /** A preset is shown as chosen only while the line still has every value it set. */
  const matchPreset = (entry: DialogueEntry | undefined): string => {
    if (!entry) return '';
    const matches = (style: EntryStyle, role?: FontRole): boolean =>
      (!role || (entry.fontRole ?? 'normal') === role) &&
      (Object.keys(style) as Array<keyof EntryStyle>).every(key =>
        JSON.stringify(style[key]) === JSON.stringify(entry.style?.[key]));
    const custom = loadCustomStylePresets().find(preset => matches(preset.style, preset.fontRole));
    if (custom) return `custom:${custom.id}`;
    return KOHARU_STYLE_PRESETS.find(preset => matches(presetStyle(preset), preset.fontRole))?.id ?? '';
  };
  presetSelect.addEventListener('change', () => {
    const id = presetSelect.value;
    if (id.startsWith('custom:')) applyCustomPreset(id.slice('custom:'.length));
    else applyPreset(id);
  });
  const renderCustomPresets = (): void => {
    renderPresetChoices();
    presetSelect.value = matchPreset(state.entries[index]);
    const customList = loadCustomStylePresets();
    const chips = customList.map(preset => {
      const chip = element('span');
      chip.className = 'koharu-custom-preset-chip';
      const applyBtn = button(preset.name, 'preset_custom');
      applyBtn.className = 'btn btn-ghost btn-sm koharu-preset-btn';
      applyBtn.dataset.customPreset = preset.id;
      applyBtn.addEventListener('click', () => applyCustomPreset(preset.id));
      const delBtn = button('×', 'preset_delete');
      delBtn.className = 'btn btn-ghost btn-sm koharu-preset-del';
      delBtn.setAttribute('aria-label', `Xóa mẫu ${preset.name}`);
      delBtn.addEventListener('click', () => {
        deleteCustomStylePreset(preset.id);
        renderCustomPresets();
      });
      chip.append(applyBtn, delBtn);
      return chip;
    });
    customPresetWrap.replaceChildren(...chips);
  };
  renderCustomPresets();
  savePresetBtn.addEventListener('click', () => {
    savePresetForm.hidden = !savePresetForm.hidden;
    if (!savePresetForm.hidden) {
      savePresetInput.value = '';
      savePresetInput.focus?.();
    }
  });
  const submitCustomPreset = (): void => {
    const current = state.entries[index];
    const name = savePresetInput.value.trim();
    if (!current || !name) return;
    saveCustomStylePreset(name, current.style ?? {}, current.fontRole);
    savePresetForm.hidden = true;
    savePresetInput.value = '';
    renderCustomPresets();
    notify(tf('dyn.inspector.presetSaved', 'Đã lưu mẫu "{name}".', { name }));
  };
  savePresetConfirm.addEventListener('click', submitCustomPreset);
  savePresetInput.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      submitCustomPreset();
    } else if (ev.key === 'Escape') {
      savePresetForm.hidden = true;
    }
  });
  presetStrip.append(customPresetWrap, savePresetBtn, savePresetForm);

  const applyContrastStyle = (base: EntryStyle | undefined, dark: boolean): EntryStyle =>
    dark
      ? { ...base, fill: [255, 255, 255], strokeFill: [0, 0, 0], stroke: 3, shadow: true }
      : { ...base, fill: [0, 0, 0], strokeFill: [255, 255, 255], stroke: 0, shadow: false };

  const runAutoContrast = onAutoContrast;
  const autoContrastBtn = runAutoContrast
    ? button(t('dyn.inspector.autoContrast', 'Tự cân màu nền'), 'typography_contrast')
    : null;
  if (autoContrastBtn && runAutoContrast) {
    autoContrastBtn.className = 'btn btn-ghost btn-sm koharu-contrast-btn';
    autoContrastBtn.addEventListener('click', () => {
      const targetIndex = index;
      const current = state.entries[targetIndex];
      if (!current) return;
      autoContrastBtn.disabled = true;
      void runAutoContrast(current)
        .then(res => {
          if (!res || index !== targetIndex || !state.entries[targetIndex]) return;
          replace(
            targetIndex,
            { style: applyContrastStyle(state.entries[targetIndex].style, res.dark) },
            { label: 'Tự cân màu nền' },
          );
        })
        .catch(error => notify(error instanceof Error ? error.message : String(error), true))
        .finally(() => {
          autoContrastBtn.disabled = false;
        });
    });
  }
  let fillEndToggle: HTMLInputElement | undefined;

  const styleLabels = new Map<StyleKey, HTMLElement>();
  // These are laid out in the style bar itself, the rest in its "more" panel.
  const barKeys = new Set<StyleKey>([
    'size', 'leading', 'bold', 'italic', 'uppercase', 'fill', 'strokeFill', 'stroke', 'vertical', 'align', 'letterSpacing',
  ]);
  for (const [key, [i18nKey, viLabel]] of Object.entries(labelDefs) as Array<[StyleKey, readonly [string, string]]>) {
    const label = t(i18nKey, viLabel);
    const control = key === 'align' ? element('select') : element('input');
    if (key === 'align') {
      (control as HTMLSelectElement).append(
        new Option(localize('Trái'), 'left'),
        new Option(localize('Giữa'), 'center'),
        new Option(localize('Phải'), 'right'),
      );
    } else {
      const input = control as HTMLInputElement;
      if (key === 'fill' || key === 'strokeFill' || key === 'fillEnd') input.type = 'color';
      if (key === 'bold' || key === 'italic' || key === 'shadow' || key === 'uppercase' || key === 'vertical') {
        input.type = 'checkbox';
      }
      if (key === 'font') {
        input.type = 'text';
        input.maxLength = 150;
        input.setAttribute('list', 'lilyzono-font-datalist');
      }
      const limits = (
        {
          size: [5, 300, 1],
          leading: [1, 2.5, 0.01],
          stroke: [0, 24, 0.5],
          letterSpacing: [-4, 20, 0.5],
          curve: [-100, 100, 5],
          rotate: [-45, 45, 1],
        } as Partial<Record<StyleKey, [number, number, number]>>
      )[key];
      if (limits) {
        input.type = 'number';
        input.min = String(limits[0]);
        input.max = String(limits[1]);
        input.step = String(limits[2]);
        input.placeholder = key === 'leading' ? '1.19' : key === 'letterSpacing' || key === 'curve' ? '0' : key === 'size' || key === 'stroke' ? '–' : localize('Tự động');
      }
    }
    styleInputs[key] = control;
    if (barKeys.has(key)) continue;
    if (key === 'font') {
      const wrap = field(label, control);
      styleLabels.set(key, wrap.firstElementChild as HTMLElement);
      typography.append(wrap);
    } else if (key === 'fillEnd') {
      const gradRow = element('div');
      gradRow.className = 'gradient-field';
      fillEndToggle = element('input');
      fillEndToggle.type = 'checkbox';
      fillEndToggle.className = 'gradient-toggle';
      fillEndToggle.setAttribute('aria-label', t('dyn.inspector.gradientToggle', 'Bật màu chuyển sắc'));
      gradRow.append(fillEndToggle, control);
      const wrap = field(label, gradRow);
      styleLabels.set(key, wrap.firstElementChild as HTMLElement);
      typography.append(wrap);
    } else {
      const wrap = field(label, control);
      styleLabels.set(key, wrap.firstElementChild as HTMLElement);
      typography.append(wrap);
    }
  }
  const titled: Array<[HTMLElement, readonly [string, string]]> = [];
  /** Icon-only controls carry their name in the tooltip and for screen readers. */
  const named = <T extends HTMLElement>(node: T, label: readonly [string, string]): T => {
    titled.push([node, label]);
    return node;
  };
  const group = (className: string, ...items: HTMLElement[]): HTMLDivElement => {
    const node = element('div');
    node.className = `text-style-group ${className}`;
    node.append(...items);
    return node;
  };
  const glyph = (className: string, text = ''): HTMLSpanElement => {
    const node = element('span', text);
    node.className = className;
    node.setAttribute('aria-hidden', 'true');
    return node;
  };
  const barField = (key: StyleKey, className: string, ...before: HTMLElement[]): HTMLLabelElement => {
    const wrap = element('label');
    wrap.className = className;
    wrap.append(...before, named(styleInputs[key], labelDefs[key]));
    return wrap;
  };
  const toggle = (key: StyleKey, className: string, text: string): HTMLLabelElement => {
    const wrap = element('label');
    wrap.className = 'text-style-toggle';
    wrap.append(named(styleInputs[key], labelDefs[key]), glyph(className, text));
    return wrap;
  };
  const minus = button('−', 'typography_size_step');
  const plus = button('+', 'typography_size_step');
  minus.className = plus.className = 'size-step';
  minus.addEventListener('click', () => stepSize(-2));
  plus.addEventListener('click', () => stepSize(2));
  named(minus, ['dyn.inline.sizeMinus', 'Giảm cỡ chữ']);
  named(plus, ['dyn.inline.sizePlus', 'Tăng cỡ chữ']);
  const sizeAutoBtn = button('Auto', 'typography_size_auto');
  sizeAutoBtn.className = 'size-auto';
  sizeAutoBtn.addEventListener('click', resetAutoSize);
  named(sizeAutoBtn, ['dyn.inspector.sizeAutoTitle', 'Đặt lại cỡ chữ tự động vừa khung']);
  const alignButtons = (['left', 'center', 'right'] as const).map((value, i) => {
    const btn = button('', 'typography_align');
    btn.className = 'text-style-align';
    btn.dataset.align = value;
    btn.append(glyph('align-icon'));
    btn.addEventListener('click', () => {
      replace(
        index,
        { style: { ...state.entries[index]?.style, align: value } },
        { merge: `${index}:align` },
      );
    });
    return named(btn, (
      [['dyn.inspector.alignLeft', 'Căn trái'], ['dyn.inspector.alignCenter', 'Căn giữa'], ['dyn.inspector.alignRight', 'Căn phải']] as const
    )[i]);
  });
  const moreBtn = button('⋯', 'typography_more');
  moreBtn.className = 'text-style-more-btn';
  named(moreBtn, ['dyn.inspector.advTypography', 'Kiểu chữ nâng cao']);
  const hideBtn = button('', 'typography_visibility');
  hideBtn.append(glyph('hide-icon'));
  hideBtn.addEventListener('click', () => toggleVisibility(index));
  const more = element('div');
  more.className = 'text-style-more';
  const setMoreOpen = (open: boolean): void => {
    more.hidden = !open;
    moreBtn.setAttribute('aria-expanded', String(open));
  };
  setMoreOpen(false);
  moreBtn.addEventListener('click', () => setMoreOpen(Boolean(more.hidden)));
  named(presetSelect, ['dyn.inspector.presetPrompt', 'Kiểu chữ']);
  named(fontQuickSelect, labelDefs.font);
  const row = (...groups: HTMLElement[]): HTMLDivElement => {
    const node = element('div');
    node.className = 'text-style-row';
    node.append(...groups);
    return node;
  };
  const rows = [
    row(group('is-preset', glyph('preset-icon', '¶'), presetSelect), group('is-font', fontQuickSelect)),
    row(
      group('size-stepper', minus, barField('size', 'text-style-number'), plus, sizeAutoBtn),
      group('is-leading', barField('leading', 'text-style-number', glyph('number-icon', '↕'))),
    ),
    row(
      group('is-emphasis', toggle('bold', 'is-bold', 'B'), toggle('italic', 'is-italic', 'I'), toggle('uppercase', '', 'TT')),
      group('is-vertical', toggle('vertical', 'vertical-icon', 'T↓')),
      group('is-align', ...alignButtons),
      group('is-hide', hideBtn),
    ),
    row(
      group('is-color',
        barField('fill', 'text-style-color is-fill', glyph('color-icon', 'T')),
        barField('strokeFill', 'text-style-color is-outline', glyph('color-icon', 'T')),
        barField('stroke', 'text-style-number')),
      group('is-tracking', barField('letterSpacing', 'text-style-number', glyph('number-icon', '↔'))),
      group('is-more', moreBtn),
    ),
  ];
  const styleBar = element('div');
  styleBar.className = 'text-style-bar';
  styleBar.setAttribute('role', 'group');
  named(styleBar, ['dyn.inspector.styleBar', 'Chỉnh kiểu chữ']);
  styleBar.append(...rows, more);
  styleBar.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !more.hidden) {
      event.stopPropagation();
      setMoreOpen(false);
      moreBtn.focus();
    }
  });
  if (autoContrastBtn) typography.append(autoContrastBtn);
  function syncStyleBar(): void {
    const entry = state.entries[index];
    presetSelect.value = matchPreset(entry);
    if (fontQuickSelect.style) fontQuickSelect.style.fontFamily = fontQuickSelect.value ? `"${fontQuickSelect.value.replace(/["\\\r\n]/g, '')}", sans-serif` : '';
    const align = entry?.style?.align ?? 'center';
    for (const btn of alignButtons) btn.setAttribute('aria-pressed', String(btn.dataset.align === align));
    sizeAutoBtn.setAttribute('aria-pressed', String(Boolean(entry) && entry.style?.size === undefined));
    const hidden = entry?.visible === false;
    hideBtn.setAttribute('aria-pressed', String(hidden));
    hideBtn.title = hidden ? t('dyn.inspector.show', 'Hiện chữ') : t('dyn.inspector.hide', 'Ẩn chữ');
    hideBtn.setAttribute('aria-label', hideBtn.title);
  }
  function syncStyleBarLabels(): void {
    for (const [node, [key, viLabel]] of titled) {
      node.title = t(key, viLabel);
      node.setAttribute('aria-label', node.title);
    }
  }
  syncStyleBarLabels();
  const shape = element('select');
  shape.append(
    new Option(t('dyn.inspector.shapeAuto', 'Tự động'), ''),
    new Option(t('dyn.inspector.shapeBlock', 'Chữ nhật'), 'block'),
    new Option(t('dyn.inspector.shapeEllipse', 'Elip'), 'ellipse'),
    new Option(t('dyn.inspector.shapeDiamond', 'Hình thoi'), 'diamond'),
  );
  const shapeField = field(t('dyn.inspector.shapeLabel', 'Dáng chữ'), shape);
  typography.append(shapeField);
  const applyPageStyle = button(t('dyn.inspector.applyPageStyle', 'Áp dụng kiểu cho cả trang'), 'typography_apply_page');
  applyPageStyle.className = 'btn btn-secondary dialogue-apply-page';
  typography.append(applyPageStyle);
  const runBatchContrast = onAutoContrastPage;
  const batchContrastBtn = runBatchContrast
    ? button(t('dyn.inspector.batchContrast', 'Tự cân màu cả trang'), 'batch_contrast')
    : null;
  if (batchContrastBtn && runBatchContrast) {
    batchContrastBtn.className = 'btn btn-secondary dialogue-apply-page';
    batchContrastBtn.addEventListener('click', () => {
      if (!state.entries.length) return;
      batchContrastBtn.disabled = true;
      void runBatchContrast()
        .then(results => {
          if (!results || !results.length) return;
          const nextEntries = state.entries.map((entry, idx) => {
            const res = results[idx];
            return res ? { ...entry, style: applyContrastStyle(entry.style, res.dark) } : entry;
          });
          commit({ ...state, entries: nextEntries }, index, {
            label: 'Tự cân màu cả trang',
          });
          notify(
            tf('dyn.inspector.batchContrastDone', 'Đã tự cân màu nền cho {count} khung thoại.', {
              count: nextEntries.length,
            }),
          );
        })
        .catch(error => notify(error instanceof Error ? error.message : String(error), true))
        .finally(() => {
          batchContrastBtn.disabled = false;
        });
    });
    typography.append(batchContrastBtn);
  }
  const applyChapterStyleBtn = onApplyChapterStyle
    ? button(t('dyn.inspector.applyChapter', 'Áp dụng cả chương'), 'dialogue_apply_all')
    : null;
  if (applyChapterStyleBtn) {
    applyChapterStyleBtn.className = 'btn btn-secondary dialogue-apply-page';
    typography.append(applyChapterStyleBtn);
  }
  const role = element('select');
  role.append(
    new Option(t('dyn.inspector.roleNormal', 'Thoại thường'), 'normal'),
    new Option(t('dyn.inspector.roleThought', 'Suy nghĩ'), 'thought'),
    new Option(t('dyn.inspector.roleSquare', 'Ô vuông'), 'square'),
    new Option(t('dyn.inspector.roleSfx', 'SFX'), 'sfx'),
  );
  const roleField = field(t('dyn.inspector.roleLabel', 'Loại chữ'), role);
  more.append(roleField, typography, presetStrip);
  details.append(headRow, controls, ...(pronounRetranslateRow ? [pronounRetranslateRow] : []));
  const defaults = element('details');
  defaults.className = 'inline-details';
  pageFont.type = 'text';
  pageFont.maxLength = 150;
  pageFont.setAttribute('list', 'lilyzono-font-datalist');
  const defaultsSummary = element('summary', t('dyn.inspector.pageDefaults', 'Kiểu mặc định của trang'));
  const pageFontField = field(t('dyn.inspector.pageFont', 'Font cả trang'), pageFont);
  defaults.append(defaultsSummary, pageFontField);
  const remaining = element('details');
  remaining.className = 'dialogue-unplaced';
  const statusLine = element('p');
  statusLine.className = 'local-typeset-status';
  statusLine.setAttribute('role', 'status');
  const history = element('details');
  history.className = 'inline-details dialogue-history';
  const historyList = element('ol');
  const historyToggle = element('summary', t('dyn.inspector.editHistory', 'Lịch sử chỉnh sửa'));
  history.append(historyToggle, historyList);
  // The tab is the style of the selected line over the list of lines. Page tools stay behind one closed row.
  const tools = element('details');
  tools.className = 'dialogue-tools';
  const toolsSummary = element('summary', t('dyn.inspector.tools', 'Công cụ'));
  tools.append(toolsSummary, toolbar, details, defaults, history);
  const pageTitle = element('h3');
  pageTitle.className = 'dialogue-page';
  wrapper.append(styleBar, pageTitle, statusLine, list, remaining, tools);

  function syncInspectorUiLabels(): void {
    addButton.textContent = t('dyn.inspector.add', 'Thêm vùng chữ');
    undoButton.textContent = t('dyn.inspector.undo', 'Hoàn tác');
    redoButton.textContent = t('dyn.inspector.redo', 'Làm lại');
    if (retranslateBubble) retranslateBubble.textContent = t('dyn.inspector.retranslate', 'Dịch lại');
    if (retranslatePronounBtn) retranslatePronounBtn.textContent = t('dyn.inspector.retranslatePronoun', 'Đổi xưng hô');
    duplicateBtn.textContent = t('dyn.inspector.duplicate', 'Nhân bản');
    remove.textContent = t('dyn.inspector.remove', 'Xóa vùng');
    if (applyChapterStyleBtn) applyChapterStyleBtn.textContent = t('dyn.inspector.applyChapter', 'Áp dụng cả chương');
    list.setAttribute('aria-label', t('dyn.inspector.listAria', 'Lớp thoại'));
    toolsSummary.textContent = t('dyn.inspector.tools', 'Công cụ');
    (roleField.firstElementChild as HTMLElement).textContent = t('dyn.inspector.roleLabel', 'Loại chữ');
    (shapeField.firstElementChild as HTMLElement).textContent = t('dyn.inspector.shapeLabel', 'Dáng chữ');
    (pageFontField.firstElementChild as HTMLElement).textContent = t('dyn.inspector.pageFont', 'Font cả trang');
    defaultsSummary.textContent = t('dyn.inspector.pageDefaults', 'Kiểu mặc định của trang');
    historyToggle.textContent = t('dyn.inspector.editHistory', 'Lịch sử chỉnh sửa');
    applyPageStyle.textContent = t('dyn.inspector.applyPageStyle', 'Áp dụng kiểu cho cả trang');
    for (const [key, captionEl] of styleLabels) {
      const [i18nKey, viLabel] = labelDefs[key];
      captionEl.textContent = t(i18nKey, viLabel);
    }
    renderPresetChoices();
    syncStyleBar();
    syncStyleBarLabels();
    savePresetBtn.textContent = t('dyn.inspector.presetSave', '+ Lưu mẫu');
    savePresetInput.placeholder = t('dyn.inspector.presetSaveName', 'Tên mẫu kiểu…');
    savePresetConfirm.textContent = t('dyn.inspector.presetSaveOk', 'Lưu');
    if (autoContrastBtn) autoContrastBtn.textContent = t('dyn.inspector.autoContrast', 'Tự cân màu nền');
    if (batchContrastBtn) batchContrastBtn.textContent = t('dyn.inspector.batchContrast', 'Tự cân màu cả trang');
    const shapeKeys = ['shapeAuto', 'shapeBlock', 'shapeEllipse', 'shapeDiamond'] as const;
    const shapeVi = ['Tự động', 'Chữ nhật', 'Elip', 'Hình thoi'] as const;
    shapeKeys.forEach((k, idx) => {
      if (shape.options?.[idx]) shape.options[idx].textContent = t(`dyn.inspector.${k}`, shapeVi[idx]);
    });
    const roleKeys = ['roleNormal', 'roleThought', 'roleSquare', 'roleSfx'] as const;
    const roleVi = ['Thoại thường', 'Suy nghĩ', 'Ô vuông', 'SFX'] as const;
    roleKeys.forEach((k, idx) => {
      if (role.options?.[idx]) role.options[idx].textContent = t(`dyn.inspector.${k}`, roleVi[idx]);
    });
    showAutomaticFont();
  }
  onUiLanguageChange(() => {
    syncFontChoices();
    syncInspectorUiLabels();
    renderList();
    renderFields();
    renderRemaining();
    renderHistory();
  }, closed);

  function snapshot(): HistorySnapshot {
    return { state, index, label: revision, ...(revisionGroup ? { group: revisionGroup } : {}) };
  }

  let mounted = false;

  function renderHistory(): void {
    if (mounted) {
      const dockEdit = maybeById('dock-edit');
      if (dockEdit) {
        dockEdit.textContent = state.entries.length
          ? tf('dyn.inspector.dockDialogueCount', 'Thoại ({count})', { count: state.entries.length })
          : t('dyn.inspector.dockDialogue', 'Thoại');
      }
    }
    undoButton.disabled = !past.length;
    redoButton.disabled = !future.length;
    const timeline = [...past, snapshot(), ...future.slice().reverse()];
    historyList.replaceChildren(
      ...timeline.map(({ label }, step) => {
        const row = element('li');
        if (step === past.length) {
          row.textContent = localize(label);
          row.setAttribute('aria-current', 'step');
        } else {
          const restore = button(localize(label), 'dialogue_restore');
          restore.addEventListener('click', () => {
            past.splice(0, past.length, ...timeline.slice(0, step));
            future.splice(0, future.length, ...timeline.slice(step + 1).reverse());
            restoreSnapshot(timeline[step]);
            history.querySelector('summary')?.focus();
          });
          row.append(restore);
        }
        return row;
      }),
    );
  }

  function restoreSnapshot(next: HistorySnapshot): void {
    const before = index;
    const deselected = before < 0 && state.entries.length > 0;
    ({ state, index, label: revision, group: revisionGroup } = next);
    // Whether a line is selected is not part of a step: undoing one neither selects nor deselects.
    if (deselected) index = -1;
    else if (index < 0) index = Math.min(before, state.entries.length - 1);
    if (page.scene) state = { ...state, entries: identifyBlocks(state.entries.map(entry => entry.id ? entry : {
      ...entry, id: page.scene!.blocks.find(block => hasBlockGeometry(block, entry))?.id,
    })) };
    lastEdit = undefined;
    renderList();
    renderFields();
    renderRemaining();
    renderHistory();
    onChange();
  }

  interface LineRow {
    row: HTMLLIElement;
    pick: HTMLButtonElement;
    label: HTMLElement;
    show: HTMLButtonElement;
    source: HTMLTextAreaElement;
    translation: HTMLTextAreaElement;
  }
  let lines: LineRow[] = [];

  function createLine(i: number): LineRow {
    const row = element('li');
    const pick = element('button');
    pick.type = 'button';
    pick.className = 'dialogue-number';
    const label = element('small');
    label.className = 'dialogue-line-label';
    const show = button('', 'dialogue_show');
    show.className = 'btn btn-secondary btn-sm dialogue-show';
    show.addEventListener('click', () => {
      toggleVisibility(i);
      pick.focus();
    });
    const source = element('textarea');
    source.className = 'dialogue-source';
    source.lang = sourceLang === 'auto' ? '' : sourceLang;
    const translation = element('textarea');
    translation.className = 'dialogue-translation';
    translation.lang = page.language;
    for (const [key, input] of [['translation', translation], ['ja', source]] as const) {
      input.rows = 1;
      input.addEventListener('focus', () => {
        if (i !== index) choose(i, false, false);
      });
      input.addEventListener('input', () => {
        index = i;
        replace(
          i,
          { [key]: input.value },
          {
            merge: `${i}:${key}`,
            keepFields: true,
            label: key === 'ja' ? 'Sửa chữ Nhật' : 'Sửa bản dịch',
          },
        );
      });
    }
    row.addEventListener('pointerenter', () => onHover?.(i));
    row.addEventListener('pointerleave', () => onHover?.(-1));
    pick.addEventListener('click', () => {
      choose(i);
      pick.focus();
    });
    row.append(pick, label, show, source, translation);
    return { row, pick, label, show, source, translation };
  }

  // Rows are updated in place so that typing keeps the caret and the focus.
  function renderList(): void {
    pageTitle.hidden = page.index === undefined;
    pageTitle.textContent = tf('layers.pageShort', 'Trang {num}', { num: (page.index ?? 0) + 1 });
    if (lines.length !== state.entries.length) {
      lines = state.entries.map((_, i) => createLine(i));
      list.replaceChildren(...lines.map(line => line.row));
    }
    const flags = page.ocr && sourceLang === 'ja' &&
      state.entries.some(entry => entry.kind === 'free_text') ? freeTextOcrFlags(state.entries) : [];
    for (const [i, entry] of state.entries.entries()) {
      const { row, pick, label, show, source, translation } = lines[i];
      const number = tf('dyn.inspector.boxNum', 'Vùng {num}', { num: i + 1 });
      const effect = entry.kind === 'free_text' || entry.fontRole === 'sfx';
      const review = flags[i] ? t('dyn.inspector.reviewOcr', 'Đối chiếu với ảnh trước khi dịch') : '';
      row.className = [
        review ? 'needs-ocr-review' : '',
        effect ? 'is-effect' : '', i === index ? 'is-selected' : '', entry.visible === false ? 'is-hidden' : '',
      ].filter(Boolean).join(' ');
      pick.textContent = String(i + 1);
      pick.setAttribute('aria-label', number);
      pick.setAttribute('aria-pressed', String(i === index));
      label.textContent = [
        effect ? t('dyn.inspector.effect', 'Chữ hiệu ứng') : '',
        entry.visible === false ? t('dyn.inspector.hiddenTag', 'Ẩn') : '',
        review,
      ].filter(Boolean).join(' · ');
      label.hidden = !label.textContent;
      show.hidden = entry.visible !== false;
      show.textContent = t('dyn.inspector.show', 'Hiện chữ');
      show.setAttribute('aria-label', `${number}: ${show.textContent}`);
      source.hidden = !page.ocr && !entry.ja;
      source.placeholder = t('dyn.inspector.unreadOcr', 'Chưa đọc được chữ');
      translation.placeholder = t('dyn.inspector.translation', 'Bản dịch');
      const sourceLabel = `${number}: ${t(sourceLabelKey[0], sourceLabelKey[1])}`;
      source.setAttribute('aria-label', review ? `${sourceLabel}. ${review}` : sourceLabel);
      translation.setAttribute('aria-label', `${number}: ${translation.placeholder}`);
      if (source.value !== entry.ja) source.value = entry.ja;
      if (translation.value !== entry.translation) translation.value = entry.translation;
    }
  }

  function renderFields(): void {
    const entry = state.entries[index];
    details.hidden = !entry;
    // A page font of Arial means that every kind of text has a font of its own.
    pageFont.value = state.font === 'Arial' ? '' : state.font;
    showAutomaticFont();
    if (!entry) return;
    heading.textContent = tf('dyn.inspector.boxNum', 'Vùng {num}', { num: index + 1 });
    if (entry.room) {
      const rw = Math.round((entry.room.right - entry.room.left) * 100);
      const rh = Math.round((entry.room.bottom - entry.room.top) * 100);
      coordsBadge.textContent = `${rw}×${rh}%`;
    } else {
      coordsBadge.textContent = '';
    }
    shape.value = entry.shape ?? '';
    role.value = entry.fontRole ?? 'normal';
    visibility.textContent = entry.visible === false
      ? t('dyn.inspector.show', 'Hiện chữ')
      : t('dyn.inspector.hide', 'Ẩn chữ');
    if (retranslateBubble) retranslateBubble.disabled = !entry.ja?.trim();
    if (retranslatePronounBtn) retranslatePronounBtn.disabled = !entry.ja?.trim();
    for (const [key, input] of Object.entries(styleInputs) as Array<
      [StyleKey, HTMLInputElement | HTMLSelectElement]
    >) {
      const value = entry.style?.[key];
      if (input.type === 'checkbox') {
        (input as HTMLInputElement).checked = Boolean(value);
      } else if (input.type === 'color') {
        if (key === 'fillEnd') {
          const enabled = Array.isArray(value) && value.length >= 3;
          if (fillEndToggle) fillEndToggle.checked = enabled;
          input.disabled = !enabled;
          input.value = rgbToHex(value, '#f97316');
        } else {
          input.value = rgbToHex(value, key === 'strokeFill' ? '#ffffff' : '#000000');
        }
      } else {
        const defaultsMap: Partial<Record<StyleKey, string>> = {
          fill: '#000000',
          strokeFill: '#ffffff',
          align: 'center',
        };
        input.value = value !== undefined ? String(value) : defaultsMap[key] ?? '';
        if (key === 'font') {
          const wanted = input.value.trim();
          fontQuickSelect.value =
            wanted && Array.from(fontQuickSelect.options ?? []).some(opt => opt.value === wanted)
              ? wanted
              : '';
        }
      }
    }
  }

  function renderRemaining(): void {
    remaining.hidden = !state.unplaced.length;
    const summary = element(
      'summary',
      tf('dyn.inspector.unplacedCount', 'Câu chưa gán ({count})', { count: state.unplaced.length }),
    );
    const choices = state.unplaced.map((text, i) => {
      const place = button(text, 'dialogue_place_unused');
      place.addEventListener('click', () => add(initialBox, text, i));
      return place;
    });
    remaining.replaceChildren(summary, ...choices);
  }

  interface CommitOptions {
    merge?: string;
    keepFields?: boolean;
    label?: string;
    group?: string;
  }

  function commit(
    next: HistoryState,
    selection = index,
    { merge, keepFields, label = 'Chỉnh kiểu chữ', group }: CommitOptions = {},
  ): void {
    const newEdit = !merge || lastEdit?.key !== merge || Date.now() - lastEdit.time > 750;
    if (newEdit) {
      past.push(snapshot());
      if (past.length > 50) past.shift();
    }
    lastEdit = merge ? { key: merge, time: Date.now() } : undefined;
    future.length = 0;
    state = next;
    index = selection;
    revision = label;
    revisionGroup = group;
    renderList();
    if (!keepFields) renderFields();
    syncStyleBar();
    renderHistory();
    onChange();
  }

  function replace(i: number, patch: Partial<DialogueEntry>, options?: CommitOptions): void {
    const current = state.entries[i];
    if (!current) return;
    const entries = state.entries.slice();
    entries[i] = { ...current, ...patch };
    commit({ ...state, entries }, index, options);
  }

  function toggleVisibility(i: number): void {
    replace(i, { visible: state.entries[i]?.visible === false }, { label: 'Đổi hiển thị chữ' });
  }

  function choose(next: number, focus = false, open = true): void {
    const changed = index !== next;
    index = next;
    lastEdit = undefined;
    renderList();
    if (changed) renderFields();
    onSelect(open);
    const line = lines[index];
    if (!line) return;
    if (focus) line.translation.focus();
    // Only inside the Studio side panel: elsewhere this would scroll the page itself.
    if (changed && wrapper.closest?.('#dock-edit-panel')) line.row.scrollIntoView({ block: 'nearest' });
  }

  function add(room: NormalizedBox, text = '', unplacedIndex?: number): void {
    if (state.entries.length >= 1000) {
      notify('Trang này đã có tối đa 1.000 vùng chữ.', true);
      return;
    }
    const entry: DialogueEntry = {
      id: crypto.randomUUID(),
      manual: true,
      ja: '',
      translation: text,
      room,
      source: room,
      kind: 'dialogue',
      fontRole: 'normal',
    };
    const entries = [...state.entries, entry];
    const unplaced =
      unplacedIndex === undefined
        ? state.unplaced
        : state.unplaced.filter((_, i) => i !== unplacedIndex);
    commit({ ...state, entries, unplaced }, entries.length - 1, {
      label: 'Thêm vùng chữ',
    });
    renderRemaining();
    onSelect(true);
    if (unplacedIndex !== undefined) lines[index]?.translation.focus();
  }

  function action(name: 'remove' | 'undo' | 'redo'): boolean {
    if (name === 'remove') {
      const entry = state.entries[index];
      if (!entry) return false;
      const entries = state.entries.filter((_, i) => i !== index);
      const unplaced =
        page.script && entry.translation.trim()
          ? [...state.unplaced, entry.translation]
          : state.unplaced;
      commit({ ...state, entries, unplaced }, Math.min(index, entries.length - 1), {
        label: 'Xóa vùng chữ',
      });
      renderRemaining();
      return true;
    }
    const group = groupInTurn(name);
    if (!group || !onGroupTravel) return step(name);
    onGroupTravel(name, group);
    return true;
  }

  function step(name: 'undo' | 'redo'): boolean {
    const [from, to] = name === 'undo' ? [past, future] : [future, past];
    if (!from.length) return false;
    to.push(snapshot());
    restoreSnapshot(from.pop()!);
    return true;
  }

  /** The group of the step that undo or redo would take next. */
  function groupInTurn(name: 'undo' | 'redo'): string | undefined {
    return name === 'undo' ? revisionGroup : future.at(-1)?.group;
  }

  const lineTexts = ({ entries, unplaced }: HistoryState): string =>
    JSON.stringify([entries.map(entry => [entry.ja, entry.translation]), unplaced]);

  for (const [key, input] of Object.entries(styleInputs) as Array<
    [StyleKey, HTMLInputElement | HTMLSelectElement]
  >) {
    const eventType = ['text', 'number', 'color'].includes(input.type) ? 'input' : 'change';
    input.addEventListener(eventType, () => {
      if (!input.checkValidity()) return;
      const value =
        input.type === 'checkbox'
          ? (input as HTMLInputElement).checked
          : input.type === 'color'
            ? hexToRgb(input.value)
            : input.type === 'number'
              ? input.value
                ? (input as HTMLInputElement).valueAsNumber
                : undefined
              : input.value.trim() || undefined;
      if (key === 'fillEnd' && fillEndToggle && !fillEndToggle.checked) {
        fillEndToggle.checked = true;
        input.disabled = false;
      }
      const nextStyle: EntryStyle = { ...state.entries[index]?.style, [key]: value };
      if (key === 'font') {
        const wanted = typeof value === 'string' ? value : '';
        fontQuickSelect.value =
          wanted && Array.from(fontQuickSelect.options ?? []).some(opt => opt.value === wanted)
            ? wanted
            : '';
      }
      replace(
        index,
        { style: nextStyle },
        {
          keepFields: true,
          merge: `${index}:${key}`,
        },
      );
    });
  }
  fillEndToggle?.addEventListener('change', () => {
    const colorInput = styleInputs.fillEnd as HTMLInputElement | undefined;
    if (!colorInput || !fillEndToggle) return;
    const enabled = fillEndToggle.checked;
    colorInput.disabled = !enabled;
    const nextStyle: EntryStyle = { ...state.entries[index]?.style };
    if (enabled) nextStyle.fillEnd = hexToRgb(colorInput.value) ?? [249, 115, 22];
    else delete nextStyle.fillEnd;
    replace(index, { style: nextStyle }, { keepFields: true, merge: `${index}:fillEnd` });
  });
  fontQuickSelect.addEventListener('change', () => {
    if (fontQuickSelect.value === CHANGE_DEFAULT) {
      renderFields();
      showDefaultFont();
      return;
    }
    const selectedFont = fontQuickSelect.value.trim();
    styleInputs.font.value = selectedFont;
    replace(
      index,
      { style: { ...state.entries[index]?.style, font: selectedFont || undefined } },
      { keepFields: true, merge: `${index}:font` },
    );
  });
  document.addEventListener?.('lilyzono:preset-fonts', syncFontChoices, { signal: closed });
  syncFontChoices();
  pageFont.addEventListener('input', () =>
    commit(
      { ...state, font: pageFont.value },
      index,
      { merge: 'page-font', keepFields: true },
    ),
  );
  role.addEventListener('change', async () => {
    const selected = index;
    const target = state.entries[selected];
    const value = role.value as FontRole;
    try {
      const definitions = await preparePresetFonts();
      const match = definitions.find(item => item.role === value);
      if (match && index === selected && state.entries[selected] === target && role.value === value) {
        // Keep the requested family even on a phone that has not imported it yet.
        // Only the renderer may substitute a temporary fallback.
        replace(
          selected,
          {
            fontRole: value,
            kind: value === 'sfx' ? 'free_text' : target.kind,
            style: { ...(value === 'normal' ? inDialogueFont(target.style ?? {}) : { ...target.style, font: match.family }), italic: value === 'thought' },
          },
        );
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), true);
    }
  });
  const batchStyleKeys: Array<keyof EntryStyle> = [
    'font',
    'fill',
    'align',
    'stroke',
    'strokeFill',
    'bold',
    'italic',
    'uppercase',
    'mangaVi',
    'letterSpacing',
    'vertical',
    'fillEnd',
    'curve',
    'rotate',
    'shadow',
  ];
  const applyBatchStyle = (sourceStyle: EntryStyle, targetFont: string): void => {
    const entries = state.entries.map(entry => {
      const nextStyle: EntryStyle = { ...entry.style };
      if (sourceStyle.mangaVi) nextStyle.leading = sourceStyle.leading;
      for (const key of batchStyleKeys) {
        const value = sourceStyle[key];
        if (value === undefined) delete nextStyle[key];
        else (nextStyle as Record<string, unknown>)[key] = value;
      }
      return { ...entry, style: nextStyle };
    });
    commit(
      { ...state, font: targetFont || state.font, entries },
      index,
      { label: 'Áp dụng kiểu hàng loạt' },
    );
  };
  applyPageStyle.addEventListener('click', () => {
    const source = state.entries[index];
    if (!source || state.entries.length < 2) {
      notify(state.entries.length < 2 ? 'Trang chỉ có một thoại.' : 'Chưa chọn thoại.');
      return;
    }
    const sourceStyle = source.style ?? {};
    const entries = state.entries.map((entry, idx) => {
      if (idx === index) return entry;
      const nextStyle: EntryStyle = { ...entry.style };
      if (sourceStyle.mangaVi) nextStyle.leading = sourceStyle.leading;
      for (const key of batchStyleKeys) {
        const value = sourceStyle[key];
        if (value === undefined) delete nextStyle[key];
        else (nextStyle as Record<string, unknown>)[key] = value;
      }
      return { ...entry, style: nextStyle };
    });
    commit(
      { ...state, entries },
      index,
      { label: 'Áp dụng kiểu cho cả trang' },
    );
    notify(`Đã áp dụng kiểu chữ cho ${entries.length} thoại trên trang.`);
  });
  applyChapterStyleBtn?.addEventListener('click', () => {
    const source = state.entries[index];
    if (!source || !onApplyChapterStyle) return;
    const count = onApplyChapterStyle(source.style ?? {}, state.font);
    notify(
      tf('dyn.inspector.appliedChapter', 'Đã áp dụng kiểu chữ cho {count} trang.', { count }),
    );
  });
  const duplicateSelected = (): boolean => {
    const cur = state.entries[index];
    if (!cur || state.entries.length >= 1000) return false;
    const shift = 0.03;
    const rw = Math.max(0.04, cur.room.right - cur.room.left);
    const rh = Math.max(0.04, cur.room.bottom - cur.room.top);
    const left = Math.min(1 - rw, Math.max(0, cur.room.left + shift));
    const top = Math.min(1 - rh, Math.max(0, cur.room.top + shift));
    const room = asNormalizedBox({ left, top, right: left + rw, bottom: top + rh });
    const clone: DialogueEntry = {
      ...cur,
      id: crypto.randomUUID(),
      manual: true,
      roomEdited: true,
      room,
      source: room,
      style: cur.style ? { ...cur.style } : undefined,
    };
    const nextIdx = index + 1;
    const entries = [...state.entries.slice(0, nextIdx), clone, ...state.entries.slice(nextIdx)];
    commit({ ...state, entries }, nextIdx, {
      label: 'Nhân bản vùng chữ',
    });
    onSelect(true);
    return true;
  };
  duplicateBtn.addEventListener('click', () => duplicateSelected());
  shape.addEventListener('change', () =>
    replace(index, { shape: (shape.value || undefined) as TextShape | undefined }),
  );
  visibility.addEventListener('click', () => toggleVisibility(index));
  addButton.addEventListener('click', () => {
    add(initialBox);
    lines[index]?.translation.focus();
  });
  undoButton.addEventListener('click', () => action('undo'));
  redoButton.addEventListener('click', () => action('redo'));
  remove.addEventListener('click', () => action('remove'));
  const runBubbleRetranslate = (extraInstruction?: string): void => {
    const selected = index;
    const target = state.entries[selected];
    if (!target || !onRetranslateEntry || !target.ja?.trim() || sceneBlock(page.scene, target)?.locked) {
      notify('Vùng này chưa có chữ nguồn để dịch lại.', true);
      return;
    }
    if (retranslateBubble) retranslateBubble.disabled = true;
    if (retranslatePronounBtn) retranslatePronounBtn.disabled = true;
    void onRetranslateEntry(target, extraInstruction)
      .then(nextText => {
        if (state.entries[selected] === target && !sceneBlock(page.scene, target)?.locked && nextText.trim()) {
          replace(selected, { translation: nextText }, { label: 'Dịch lại thoại' });
          notify('Đã dịch lại thoại.');
        }
      })
      .catch(error => notify(error instanceof Error ? error.message : String(error), true))
      .finally(() => {
        const noSrc = !state.entries[index]?.ja?.trim();
        if (retranslateBubble) retranslateBubble.disabled = noSrc;
        if (retranslatePronounBtn) retranslatePronounBtn.disabled = noSrc;
      });
  };
  retranslateBubble?.addEventListener('click', () => runBubbleRetranslate());
  retranslatePronounBtn?.addEventListener('click', () => {
    const pair = pronounSelect?.value || QUICK_PRONOUN_PAIRS[0];
    runBubbleRetranslate(`BẮT BUỘC dịch lại câu này theo cặp xưng hô: ${pair}.`);
  });
  renderHistory();
  renderList();
  renderFields();
  renderRemaining();
  mounted = true;
  return {
    wrapper,
    styleBar,
    statusLine,
    choose,
    add,
    duplicateSelected,
    action,
    applyBatchStyle,
    selectText(field, start, end) {
      const line = lines[index];
      const input = field === 'ja' ? line?.source : line?.translation;
      input?.focus();
      input?.setSelectionRange?.(start, end);
    },
    editLines(edits, label, group) {
      const entries = state.entries.slice();
      const unplaced = state.unplaced.slice();
      for (const { field, index: i, text } of edits) {
        if (field === 'unplaced') unplaced[i] = text;
        else entries[i] = { ...entries[i], [field]: text };
      }
      commit({ ...state, entries, unplaced }, index, { label, group });
      renderRemaining();
    },
    replaceFont(from, to) {
      const entries = withDialogueFont(state.entries, from, to);
      if (!entries) return false;
      commit({ ...state, entries }, index, { label: 'Đổi font mặc định' });
      return true;
    },
    travelGroup(name, group) {
      if (groupInTurn(name) === group) {
        const before = lineTexts(state);
        step(name);
        return lineTexts(state) === before ? undefined : 'moved';
      }
      const at = past.findIndex(item => item.group === group);
      return name === 'undo' && at > 0 && lineTexts(past[at].state) !== lineTexts(past[at - 1].state) ? 'later' : undefined;
    },
    setExternalHover(hoverIndex) {
      for (const [i, { pick }] of lines.entries()) {
        pick.classList?.toggle?.('is-hovered', hoverIndex >= 0 && i === hoverIndex);
      }
    },
    setEntryTranslation(i, text) {
      if (i < 0 || !state.entries[i]) return;
      replace(
        i,
        { translation: text },
        {
          merge: `${i}:translation`,
          keepFields: true,
          label: 'Sửa bản dịch',
        },
      );
    },
    nudgeSize(delta) {
      stepSize(delta);
    },
    resetAutoSize,
    applyPreset,
    toggleVisibility,
    retranslateSelected() {
      retranslateBubble?.click();
    },
    applyTranslations(translations, label = 'Dịch lại trang') {
      const nextEntries = state.entries.map((entry, i) => {
        if (sceneBlock(page.scene, entry)?.locked) return entry;
        const nextText = translations[i];
        return typeof nextText === 'string' && nextText.trim() ? { ...entry, translation: nextText } : entry;
      });
      commit({ ...state, entries: nextEntries }, index, { label });
    },
    applySources(sources) {
      const texts = new Map(sources.map(source => [source.id, source.text]));
      const entries = state.entries.map(entry => texts.has(entry.id!) && !sceneBlock(page.scene, entry)?.locked
        ? { ...entry, ja: texts.get(entry.id!)! } : entry);
      commit({ ...state, entries }, index, { label: 'Đọc lại chữ gốc' });
    },
    renumber: renderList,
    showAutomaticFont,
    get entries() {
      return state.entries;
    },
    get unplaced() {
      return state.unplaced;
    },
    get font() {
      return state.font.trim() || 'Arial';
    },
    get selected() {
      return index;
    },
    get canUndo() {
      return past.length > 0;
    },
    get canRedo() {
      return future.length > 0;
    },
    get history() {
      return {
        past: past.slice(), future: future.slice(), current: revision,
        ...(revisionGroup ? { currentGroup: revisionGroup } : {}),
      };
    },
    changeRoom(i, room, size) {
      replace(i, { room, roomEdited: true, ...(size !== undefined ? { style: { ...state.entries[i]?.style, size } } : {}) }, { label: 'Chỉnh khung chữ' });
    },
  };
}
