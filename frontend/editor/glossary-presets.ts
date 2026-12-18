import { editorCore } from '../local-typeset/wasm.js';
import { trackFeatureUse } from '../analytics.js';
import { onUiLanguageChange, t, tf } from '../i18n.js';
import { setStatus } from '../status.js';
import { GENRE_PRONOUN_PRESETS, appendPronounPairToGuide } from '../translation/pronoun-memory.js';
import { maybeById } from '../types/dom.js';
import { editorState as state } from './state.js';

const STORAGE_KEY = 'lilyzono.glossary.presets';
const GUIDE_IDS = [
  'free-guide',
  'api-guide',
  'local-guide',
  'jvr-guide',
  'raw-translation-guide',
] as const;

export interface GlossaryPreset {
  id: string;
  name: string;
  content: string;
  updatedAt: number;
}

let onPresetsChanged: (() => void) | null = null;

/** Notifies mounted glossary UI selects to refresh from localStorage. */
export function refreshGlossaryPresetsUi(): void {
  onPresetsChanged?.();
}

function writePresets(presets: ReadonlyArray<GlossaryPreset>): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(presets));
  } catch {
    // LocalStorage may be unavailable or full in restricted environments.
  }
}

export function loadGlossaryPresets(): GlossaryPreset[] {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is GlossaryPreset =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          typeof item.name === 'string' &&
          typeof item.content === 'string',
      )
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch {
    return [];
  }
}

export function saveGlossaryPreset(name: string, content: string): GlossaryPreset {
  const cleanName = name.trim().slice(0, 60);
  const cleanContent = content.trim();
  if (!cleanName) throw new Error(t('dyn.glossary.needName', 'Nhập tên bộ truyện trước khi lưu.'));
  if (!cleanContent) {
    throw new Error(t('dyn.glossary.needContent', 'Nhập ít nhất một dòng xưng hô / tên riêng trước khi lưu.'));
  }
  const presets = loadGlossaryPresets();
  const normalized = cleanName.toLowerCase();
  const existing = presets.find(item => item.name.trim().toLowerCase() === normalized);
  const entry: GlossaryPreset = existing
    ? { ...existing, name: cleanName, content: cleanContent, updatedAt: Date.now() }
    : {
        id: `glossary-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        content: cleanContent,
        updatedAt: Date.now(),
      };
  const next = [entry, ...presets.filter(item => item.id !== entry.id)].slice(0, 50);
  writePresets(next);
  return entry;
}

/** Finds a saved glossary preset matching the given series name (case-insensitive). */
export function findGlossaryPresetByName(seriesName: string): GlossaryPreset | undefined {
  const normalized = seriesName.trim().toLowerCase();
  if (!normalized) return undefined;
  return loadGlossaryPresets().find(item => item.name.trim().toLowerCase() === normalized);
}

/** Merges imported glossary presets into localStorage using last-write-wins per series name. */
export function mergeGlossaryPresets(incoming: ReadonlyArray<GlossaryPreset>): number {
  const presets = loadGlossaryPresets();
  const byName = new Map<string, GlossaryPreset>();
  for (const item of presets) {
    byName.set(item.name.trim().toLowerCase(), item);
  }
  let merged = 0;
  for (const raw of incoming) {
    const cleanName = typeof raw?.name === 'string' ? raw.name.trim().slice(0, 60) : '';
    const cleanContent = typeof raw?.content === 'string' ? raw.content.trim() : '';
    if (!cleanName || !cleanContent) continue;
    const key = cleanName.toLowerCase();
    const existing = byName.get(key);
    const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
      ? raw.updatedAt
      : Date.now();
    if (!existing || updatedAt > (existing.updatedAt || 0)) {
      const id = existing?.id || (typeof raw.id === 'string' && raw.id.trim()) ||
        `glossary-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      byName.set(key, { id, name: cleanName, content: cleanContent, updatedAt });
      merged++;
    }
  }
  if (merged > 0) {
    const next = Array.from(byName.values())
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 50);
    writePresets(next);
    refreshGlossaryPresetsUi();
  }
  return merged;
}

export function deleteGlossaryPreset(id: string): GlossaryPreset[] {
  const next = loadGlossaryPresets().filter(item => item.id !== id);
  writePresets(next);
  return next;
}

function activeGuideContent(): string {
  const current = maybeById<HTMLTextAreaElement>(`${state.translationMode}-guide`)?.value.trim();
  if (current) return current;
  for (const id of GUIDE_IDS) {
    const value = maybeById<HTMLTextAreaElement>(id)?.value.trim();
    if (value) return value;
  }
  return '';
}

/** Writes the glossary guide string into all translation guide inputs across Reader & Studio. */
export function applyGlossaryToInputs(content: string): void {
  for (const id of GUIDE_IDS) {
    const input = maybeById<HTMLTextAreaElement>(id);
    if (input) input.value = content;
  }
}

export function setupGlossaryPresets(): void {
  const select = maybeById<HTMLSelectElement>('glossary-preset-select');
  const saveOpenBtn = maybeById<HTMLButtonElement>('glossary-save-open');
  const deleteBtn = maybeById<HTMLButtonElement>('glossary-delete-btn');
  const saveRow = maybeById('glossary-save-row');
  const nameInput = maybeById<HTMLInputElement>('glossary-name-input');
  const saveConfirmBtn = maybeById<HTMLButtonElement>('glossary-save-confirm');
  const saveCancelBtn = maybeById<HTMLButtonElement>('glossary-save-cancel');
  if (!select || !saveOpenBtn || !deleteBtn || !saveRow || !nameInput || !saveConfirmBtn || !saveCancelBtn) {
    return;
  }

  function renderOptions(selectedId = select!.value): void {
    const presets = loadGlossaryPresets();
    select!.replaceChildren(
      new Option(t('dyn.glossary.placeholder', 'Sổ tay xưng hô theo bộ truyện…'), ''),
      ...presets.map(preset => new Option(preset.name, preset.id)),
    );
    if (selectedId && presets.some(item => item.id === selectedId)) {
      select!.value = selectedId;
      deleteBtn!.hidden = false;
    } else {
      select!.value = '';
      deleteBtn!.hidden = true;
    }
  }

  select.addEventListener('change', () => {
    const id = select.value;
    deleteBtn.hidden = !id;
    if (!id) return;
    const match = loadGlossaryPresets().find(item => item.id === id);
    if (!match) return;
    applyGlossaryToInputs(match.content);
    setStatus(tf('dyn.glossary.loaded', 'Đã nạp sổ tay xưng hô "{name}".', { name: match.name }));
    trackFeatureUse('glossary_apply');
  });

  saveOpenBtn.addEventListener('click', () => {
    const existing = loadGlossaryPresets().find(item => item.id === select.value);
    if (existing && !nameInput.value.trim()) nameInput.value = existing.name;
    saveRow.hidden = false;
    nameInput.focus();
  });

  saveCancelBtn.addEventListener('click', () => {
    saveRow.hidden = true;
  });

  const handleSave = (): void => {
    try {
      const saved = saveGlossaryPreset(nameInput.value, activeGuideContent());
      saveRow.hidden = true;
      nameInput.value = '';
      renderOptions(saved.id);
      setStatus(tf('dyn.glossary.saved', 'Đã lưu sổ tay "{name}".', { name: saved.name }));
      trackFeatureUse('glossary_save');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), true);
    }
  };

  saveConfirmBtn.addEventListener('click', handleSave);
  nameInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      handleSave();
    } else if (event.key === 'Escape') {
      saveRow.hidden = true;
    }
  });

  deleteBtn.addEventListener('click', () => {
    const id = select.value;
    if (!id) return;
    deleteGlossaryPreset(id);
    renderOptions('');
    setStatus(t('dyn.glossary.deleted', 'Đã xóa sổ tay xưng hô.'));
    trackFeatureUse('glossary_delete');
  });

  onPresetsChanged = () => renderOptions(select.value);

  const genreSelect = maybeById<HTMLSelectElement>('pronoun-genre-select');
  const genreApplyBtn = maybeById<HTMLButtonElement>('pronoun-genre-apply');
  const charAInput = maybeById<HTMLInputElement>('pronoun-char-a');
  const charBInput = maybeById<HTMLInputElement>('pronoun-char-b');
  const selfInput = maybeById<HTMLInputElement>('pronoun-self');
  const otherInput = maybeById<HTMLInputElement>('pronoun-other');
  const twoWayInput = maybeById<HTMLInputElement>('pronoun-two-way');
  const pairAddBtn = maybeById<HTMLButtonElement>('pronoun-pair-add');

  const renderGenreOptions = (): void => {
    if (!genreSelect) return;
    const prev = genreSelect.value;
    const isEn = typeof document !== 'undefined' && document.documentElement?.lang === 'en';
    genreSelect.replaceChildren(
      ...GENRE_PRONOUN_PRESETS.map(p => new Option(isEn ? p.enLabel : p.viLabel, p.id)),
    );
    if (prev && GENRE_PRONOUN_PRESETS.some(p => p.id === prev)) genreSelect.value = prev;
  };
  renderGenreOptions();

  genreApplyBtn?.addEventListener('click', () => {
    const picked = GENRE_PRONOUN_PRESETS.find(p => p.id === genreSelect?.value) ?? GENRE_PRONOUN_PRESETS[0];
    const current = activeGuideContent();
    const lines = current
      .split(/\r?\n/u)
      .map(l => l.trim())
      .filter(l => l && !l.startsWith('Thể loại:'));
    const next = [picked.rules, ...lines].join('\n').slice(0, 1200);
    applyGlossaryToInputs(next);
    setStatus(tf('dyn.glossary.genreApplied', 'Đã nạp quy tắc xưng hô thể loại "{name}".', { name: picked.viLabel }));
    trackFeatureUse('pronoun_genre_apply');
  });

  pairAddBtn?.addEventListener('click', async () => {
    if (!charAInput || !charBInput || !selfInput || !otherInput) return;
    pairAddBtn.disabled = true;
    try {
      await editorCore();
    } catch {
      setStatus(t('dyn.glossary.coreFailed', 'Chưa tải được lõi xử lý. Hãy kiểm tra mạng rồi thử lại.'), true);
      return;
    } finally {
      pairAddBtn.disabled = false;
    }
    const next = appendPronounPairToGuide(
      activeGuideContent(),
      charAInput.value,
      charBInput.value,
      selfInput.value,
      otherInput.value,
      Boolean(twoWayInput?.checked),
    );
    if (next === activeGuideContent() && (!charAInput.value.trim() || !charBInput.value.trim() || !selfInput.value.trim() || !otherInput.value.trim())) {
      setStatus(t('dyn.glossary.needPairFields', 'Nhập đủ tên A, tên B, cách xưng và gọi trước khi thêm.'), true);
      return;
    }
    applyGlossaryToInputs(next);
    setStatus(tf('dyn.glossary.pairAdded', 'Đã thêm cặp xưng hô {a} → {b}.', {
      a: charAInput.value.trim(),
      b: charBInput.value.trim(),
    }));
    charAInput.value = '';
    charBInput.value = '';
    selfInput.value = '';
    otherInput.value = '';
    trackFeatureUse('pronoun_pair_add');
  });

  onUiLanguageChange(() => {
    if (select.options?.[0]) {
      select.options[0].textContent = t('dyn.glossary.placeholder', 'Sổ tay xưng hô theo bộ truyện…');
    }
    renderGenreOptions();
  });
  renderOptions('');
}
