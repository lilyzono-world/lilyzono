import { connectStudioReading, isStudioReading, setStudioReading } from '../app-mode.js';
import { getUiLanguage, onUiLanguageChange, t, tf } from '../i18n.js';
import { type CompareLayout } from '../local-typeset/compare-picture.js';
import { getPageEditor, type PageEditorHandle, type PageViewMode } from '../local-typeset/session.js';
import { setStatus } from '../status.js';
import { byId, maybeById } from '../types/dom.js';
import { barPlace } from './bar-place.js';
import { setupCanvasToolbar } from './canvas-toolbar.js';
import { renderStudioLayers } from './studio-layers.js';

interface WorkbenchHandle {
  selection(): { files: File[]; index: number };
  showFiles(next: File[]): void;
  setBusy(value: boolean): void;
  setActivePage(index: number | null): void;
}

let workbench: WorkbenchHandle | undefined;

export function getWorkbenchSelection(): { files: File[]; index: number } | undefined {
  return workbench?.selection();
}

export function updateWorkbenchFiles(files: File[]): void {
  workbench?.showFiles(files);
}

export function setWorkbenchBusy(active: boolean): void {
  workbench?.setBusy(active);
}

export function setWorkbenchActivePage(index: number | null): void {
  workbench?.setActivePage(index);
}

export function setupWorkbench(
  openPage: (files: File[], index: number) => Promise<boolean>,
  closePage: (files: File[], index: number) => boolean,
  movePage?: (files: File[], from: number, to: number) => boolean,
): void {
  const get = <T extends HTMLElement = HTMLElement>(id: string): T => byId<T>(id);
  const list = get('file-list');
  const surface = get('canvas-surface');
  const preview = get('canvas-preview');
  const image = get<HTMLImageElement>('canvas-image');
  const title = get('canvas-page-label');
  const navigation = get('canvas-pages');
  const previous = get<HTMLButtonElement>('canvas-prev-page');
  const nextPage = get<HTMLButtonElement>('canvas-next-page');
  const readingPrevious = maybeById<HTMLButtonElement>('desk-prev-page');
  const readingNext = maybeById<HTMLButtonElement>('desk-next-page');
  const settings = get<HTMLButtonElement>('canvas-settings');
  const closeDialog = get<HTMLDialogElement>('close-page-dialog');
  const closeMessage = get('close-page-message');
  const dimensions = get('canvas-dimensions');
  const upload = get('dropzone');
  const fit = get('canvas-fit');
  const jumpToDialogue = get('canvas-open-dialogue');
  const displayBar = maybeById('canvas-display-bar');
  const viewModeButtons = Array.from(
    maybeById('canvas-view-modes')?.querySelectorAll?.<HTMLButtonElement>('[data-view-mode]') ?? [],
  );
  const deskCompareBtn = maybeById<HTMLButtonElement>('desk-compare-btn');
  const compareBar = maybeById('canvas-compare-bar');
  const compareSaves = Array.from(compareBar?.querySelectorAll?.<HTMLButtonElement>('[data-compare-save]') ?? []);
  let savingComparison = false;
  const toggleBoxesBtn = maybeById<HTMLButtonElement>('canvas-toggle-boxes');
  const fullscreenBtn = maybeById<HTMLButtonElement>('canvas-fullscreen');
  const maskBar = maybeById('canvas-mask-bar');
  const maskDetectBtn = maybeById<HTMLButtonElement>('mask-auto-detect');
  const maskFromBoxesBtn = maybeById<HTMLButtonElement>('mask-from-boxes');
  const maskDilateBtn = maybeById<HTMLButtonElement>('mask-dilate');
  const maskErodeBtn = maybeById<HTMLButtonElement>('mask-erode');
  const maskUndoBtn = maybeById<HTMLButtonElement>('mask-undo');
  const maskRedoBtn = maybeById<HTMLButtonElement>('mask-redo');
  const paintUndoBtn = maybeById<HTMLButtonElement>('paint-undo');
  const paintRedoBtn = maybeById<HTMLButtonElement>('paint-redo');
  const maskClearBtn = maybeById<HTMLButtonElement>('mask-clear');
  const maskOpacityInput = maybeById<HTMLInputElement>('mask-opacity');
  const maskUndoCleanBtn = maybeById<HTMLButtonElement>('mask-undo-clean');
  const maskInpaintBtn = maybeById<HTMLButtonElement>('mask-inpaint-lama');
  let maskActionBusy = false;
  const workbenchEl = surface.closest?.('.workbench') as HTMLElement | null | undefined;
  const editPanel = get('dock-edit-panel');
  const [layersTab, dialogueTab, settingsTab] = (['layers', 'edit', 'settings'] as const).map(name => get(`dock-${name}`));
  const agentTab = maybeById('dock-agent');
  const tabs = agentTab ? [layersTab, dialogueTab, settingsTab, agentTab] : [layersTab, dialogueTab, settingsTab];
  const layersPanel = get('dock-layers-panel');
  const defaultTab = () => globalThis.matchMedia?.('(min-width: 761px)').matches ? layersTab : settingsTab;
  const results = get('local-typeset-results');
  let files: File[] = [];
  let urls: string[] = [];
  let selected = 0;
  let visiblePanel = defaultTab();
  let editedArticle: HTMLElement | undefined;
  let docked: { layout: Element; edits: Element } | undefined;
  const board = surface.parentElement;
  let styleBar: HTMLElement | undefined;
  let busy = false;
  let activeProcessingIndex: number | null = null;
  let draggingIndex: number | null = null;
  let requestedClose: { files: File[]; index: number; file: File } | undefined;
  let canvasFullscreen = false;
  let canvasScrollY = 0;
  function syncCanvasFullscreenUi(): void {
    workbenchEl?.classList?.toggle?.('is-canvas-fullscreen', canvasFullscreen);
    if (!canvasFullscreen) workbenchEl?.classList?.toggle?.('is-canvas-chrome-hidden', false);
    document.body?.classList?.toggle?.('is-studio-fullscreen', canvasFullscreen);
    if (fullscreenBtn) {
      fullscreenBtn.setAttribute('aria-pressed', String(canvasFullscreen));
      fullscreenBtn.textContent = canvasFullscreen
        ? t('dyn.studio.fullscreenExit', 'Thoát')
        : t('studio.fullscreen', 'Toàn màn hình');
    }
  }
  fullscreenBtn?.addEventListener('click', () => {
    canvasFullscreen = !canvasFullscreen;
    canvasScrollY = 0;
    syncCanvasFullscreenUi();
  });
  surface.addEventListener?.('click', (event: MouseEvent) => {
    if (!canvasFullscreen) return;
    if (getPageEditor(editedArticle)?.tool) return;
    const target = event.target as HTMLElement | null;
    if (
      target?.closest?.(
        'button, a, summary, input, select, textarea, .inline-bubble-editor, .dialogue-inspector, .page-output-menu, .lettering-frame.editing, .lettering-frame.painting, .canvas-welcome',
      )
    ) {
      return;
    }
    workbenchEl?.classList?.toggle?.('is-canvas-chrome-hidden');
  });
  surface.addEventListener?.(
    'scroll',
    () => {
      if (!canvasFullscreen) return;
      const y = Math.max(0, surface.scrollTop || 0);
      if (y <= 10) {
        workbenchEl?.classList?.toggle?.('is-canvas-chrome-hidden', false);
      } else if (y > 32 && y - canvasScrollY > 6) {
        workbenchEl?.classList?.toggle?.('is-canvas-chrome-hidden', true);
      }
      canvasScrollY = y;
    },
    { passive: true },
  );
  const toolbar = setupCanvasToolbar(surface, async (tool, brush) => {
    const file = files[selected];
    if (!editedArticle && tool) {
      if (!(await openPage(files, selected)) || file !== files[selected]) return;
    }
    const active = getPageEditor(editedArticle);
    if (!active) return;
    if (tool === 'room') openPanel(dialogueTab);
    await active.selectTool(tool, brush);
    syncToolbar();
  });

  let previousLayerInputs: unknown[] = [];
  function syncLayers(): void {
    if (visiblePanel !== layersTab) return;
    const editor = getPageEditor(editedArticle);
    const inputs = [files[selected], selected, files.length, urls[selected], editor, editor?.dialogueEntries,
      editor?.selectedDialogue, editor?.viewMode, editor?.hasMask, editor?.hasPaintLayer, editor?.hasCleanLayer, busy, getUiLanguage()];
    if (inputs.every((value, i) => value === previousLayerInputs[i])) return;
    previousLayerInputs = inputs;
    renderStudioLayers(layersPanel, {
      file: files[selected], index: selected, total: files.length, thumbnail: urls[selected], editor, busy,
      view(mode) { if (!busy) void editor?.setViewMode(mode); },
      edit(i) {
        if (busy) return;
        openRequestedPanel(dialogueTab, i === undefined);
        if (i !== undefined) {
          editor?.setBoxesVisible(true);
          editor?.selectDialogue(i);
          syncDisplayBar();
        }
      },
      add() {
        if (busy) return;
        openPanel(dialogueTab);
        void ensureEditablePage().then(current => {
          if (!current) return;
          current.setBoxesVisible(true);
          openPanel(dialogueTab);
          editPanel.querySelector<HTMLButtonElement>('[data-action="dialogue_add"]')?.click();
          syncDisplayBar();
        });
      },
    });
  }

  function openPanel(tab: HTMLElement, focus = false): void {
    if (tab.hidden) return;
    if (visiblePanel === layersTab && tab !== layersTab) {
      // Detached pages must not be retained by hidden row callbacks.
      previousLayerInputs = [];
      layersPanel.replaceChildren();
    }
    visiblePanel = tab;
    for (const item of tabs) {
      const active = item === tab;
      item.setAttribute('aria-selected', String(active));
      item.tabIndex = active ? 0 : -1;
      get(item.getAttribute('aria-controls')!).hidden = !active;
    }
    syncLayers();
    syncStyleBar();
    if (focus) tab.focus();
  }
  openPanel(visiblePanel);

  function openRequestedPanel(tab: HTMLElement, focus = false): void {
    if (tab === dialogueTab && !editedArticle && files[selected] && !busy) {
      openPanel(tab, focus);
      void openPage(files, selected).then(() => {
        const editor = getPageEditor(editedArticle);
        editor?.setBoxesVisible(true);
        syncDisplayBar();
      });
      return;
    }
    openPanel(tab, focus);
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => openRequestedPanel(tab));
    tab.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const available = tabs.filter(item => !item.hidden);
      const i = available.indexOf(tab);
      const target =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? available.length - 1
            : (i + (event.key === 'ArrowRight' ? 1 : available.length - 1)) % available.length;
      openRequestedPanel(available[target], true);
    });
  }

  get('add-pages').addEventListener('click', () => {
    const picker = get<HTMLInputElement>('file-input');
    if (!picker.disabled) picker.click();
  });
  function jumpTo(tab: HTMLElement): void {
    openRequestedPanel(tab, true);
    tab.scrollIntoView({ block: 'start' });
  }
  jumpToDialogue.addEventListener('click', () => jumpTo(dialogueTab));
  settings.addEventListener('click', () => jumpTo(settingsTab));

  function select(index: number, reveal = false): void {
    if (index < 0 || index >= files.length || index === selected) return;
    selected = index;
    draw();
    surface.scrollTo(0, 0);
    if (reveal) {
      list.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  }
  previous.addEventListener('click', () => select(selected - 1, true));
  nextPage.addEventListener('click', () => select(selected + 1, true));
  readingPrevious?.addEventListener('click', () => select(selected - 1, true));
  readingNext?.addEventListener('click', () => select(selected + 1, true));

  connectStudioReading({
    changed(reading) {
      getPageEditor(editedArticle)?.endCompare();
      if (reading) void getPageEditor(editedArticle)?.selectTool(undefined).then(syncToolbar);
      if (canvasFullscreen) {
        canvasFullscreen = false;
        syncCanvasFullscreenUi();
      }
      toolbar.fit();
      surface.scrollTo(0, 0);
    },
  });

  function syncEditTabVisibility(article: HTMLElement | undefined, edits: Element | null | undefined): void {
    const count = getPageEditor(article)?.entryCount ?? 0;
    dialogueTab.textContent = count
      ? tf('dyn.inspector.dockDialogueCount', 'Lời thoại', { count })
      : t('dyn.inspector.dockDialogue', 'Lời thoại');
    dialogueTab.hidden = !edits && !files.length;
    if (!files.length && visiblePanel === dialogueTab) openPanel(defaultTab());
  }

  /** The style bar edits the selected line, so it is there while lines are being edited. */
  function syncStyleBar(): void {
    const editor = getPageEditor(editedArticle);
    if (!styleBar || !editor) return;
    const editingLines = editor.tool ? editor.tool === 'room' : visiblePanel === dialogueTab;
    styleBar.hidden = editor.viewMode !== 'rendered' || !editor.entryCount || !editingLines;
    styleBar.inert = busy;
    const room = editor.dialogueEntries[editor.selectedDialogue]?.room;
    if (styleBar.hidden || !room || !board) return;
    const image = editor.image.getBoundingClientRect();
    const frame = board.getBoundingClientRect();
    const rail = board.querySelector('.canvas-toolrail')?.getBoundingClientRect();
    const place = barPlace({ width: styleBar.offsetWidth, height: styleBar.offsetHeight }, {
      left: image.left - frame.left + room.left * image.width,
      top: image.top - frame.top + room.top * image.height,
      right: image.left - frame.left + room.right * image.width,
      bottom: image.top - frame.top + room.bottom * image.height,
    }, { left: rail ? rail.right - frame.left : 0, top: 0, right: frame.width, bottom: frame.height });
    styleBar.style.left = `${place.left}px`;
    styleBar.style.top = `${place.top}px`;
  }
  // The box moves on screen when the page is scrolled or zoomed, and the bar grows when opened.
  surface.addEventListener?.('scroll', syncStyleBar, { passive: true });
  const styleBarSizes = globalThis.ResizeObserver && new ResizeObserver(syncStyleBar);
  styleBarSizes?.observe(surface);

  function updateEdits(article: HTMLElement | undefined): void {
    const layout = article?.querySelector('.qwen-page-layout');
    const edits = layout?.querySelector('.local-typeset-edits');
    if (article === editedArticle) {
      syncEditTabVisibility(article, edits);
      syncDisplayBar();
      return;
    }
    getPageEditor(editedArticle)?.selectTool(undefined);
    if (docked) {
      if (docked.layout.isConnected) docked.layout.append(docked.edits);
      else docked.edits.remove();
    }
    const hadArticle = Boolean(editedArticle);
    const left = getPageEditor(editedArticle);
    editedArticle = article;
    left?.endCompare();
    docked = undefined;
    styleBarSizes?.disconnect();
    styleBar?.remove();
    styleBar = getPageEditor(article)?.styleBar;
    if (styleBar) board?.append(styleBar);
    for (const shown of [surface, styleBar, getPageEditor(article)?.image]) if (shown) styleBarSizes?.observe(shown);
    getPageEditor(article)?.refresh();
    syncEditTabVisibility(article, edits);
    if (edits && layout) {
      editPanel.append(edits);
      docked = { layout, edits };
      if (!hadArticle && visiblePanel === settingsTab) openPanel(dialogueTab);
    } else if (visiblePanel === dialogueTab && !files.length) {
      openPanel(defaultTab());
    }
    syncDisplayBar();
  }

  function syncDisplayBar(): void {
    syncLayers();
    syncStyleBar();
    if (displayBar) displayBar.hidden = !files.length;
    const editor = getPageEditor(editedArticle);
    const activeView: PageViewMode = editor?.viewMode ?? 'original';
    const hasClean = Boolean(editor?.hasCleanLayer);
    for (const btn of viewModeButtons) {
      const mode = btn.dataset?.viewMode as PageViewMode | undefined;
      btn.setAttribute('aria-pressed', String(mode === activeView));
      btn.disabled = busy || maskActionBusy || (mode === 'clean' && Boolean(editor) && !hasClean);
    }
    if (deskCompareBtn) {
      deskCompareBtn.setAttribute('aria-pressed', String(activeView === 'split'));
      deskCompareBtn.disabled = busy || maskActionBusy || !files.length;
    }
    if (compareBar) compareBar.hidden = activeView !== 'split';
    for (const btn of compareSaves) btn.disabled = busy || maskActionBusy || savingComparison || !editor;
    if (toggleBoxesBtn) {
      toggleBoxesBtn.setAttribute('aria-pressed', String(Boolean(editor?.boxesVisible)));
      toggleBoxesBtn.disabled =
        busy || maskActionBusy || activeView === 'original' || activeView === 'split' || activeView === 'mask';
    }
    if (maskBar) {
      maskBar.hidden = !files.length || activeView !== 'mask';
      const hasMask = Boolean(editor?.hasMask);
      const canUndo = Boolean(editor?.canUndoMask);
      const canRedo = Boolean(editor?.canRedoMask);
      const canUndoClean = Boolean(editor?.canUndoClean);
      const hasBoxes = Boolean(editor?.entryCount);
      if (maskDetectBtn) maskDetectBtn.disabled = busy || maskActionBusy;
      if (maskFromBoxesBtn) maskFromBoxesBtn.disabled = busy || maskActionBusy || !hasBoxes;
      if (maskDilateBtn) maskDilateBtn.disabled = busy || maskActionBusy || !hasMask;
      if (maskErodeBtn) maskErodeBtn.disabled = busy || maskActionBusy || !hasMask;
      if (maskUndoBtn) maskUndoBtn.disabled = busy || maskActionBusy || !canUndo;
      if (maskRedoBtn) maskRedoBtn.disabled = busy || maskActionBusy || !canRedo;
      if (maskClearBtn) maskClearBtn.disabled = busy || maskActionBusy || !hasMask;
      if (maskOpacityInput) maskOpacityInput.disabled = busy || maskActionBusy;
      if (maskUndoCleanBtn) maskUndoCleanBtn.disabled = busy || maskActionBusy || !canUndoClean;
      if (maskInpaintBtn) maskInpaintBtn.disabled = busy || maskActionBusy || !hasMask;
    }
    if (paintUndoBtn) paintUndoBtn.disabled = busy || !editor?.canUndoPaint;
    if (paintRedoBtn) paintRedoBtn.disabled = busy || !editor?.canRedoPaint;
  }

  function syncToolbar(): void {
    const page = getPageEditor(editedArticle);
    toolbar.show(page?.image ?? (files[selected] ? image : undefined), page?.tool, files[selected]);
    syncDisplayBar();
  }
  surface.addEventListener('lilyzono:page-tool', event => {
    if (event.target === editedArticle && getPageEditor(editedArticle)?.tool === 'room') {
      openPanel(dialogueTab);
    }
    syncToolbar();
  });
  surface.addEventListener('lilyzono:page-dialogue', event => {
    if (event.target !== editedArticle) return;
    syncEditTabVisibility(editedArticle, docked?.edits);
    syncLayers();
    syncStyleBar();
  });
  surface.addEventListener('lilyzono:page-view', () => {
    syncDisplayBar();
    syncToolbar();
  });

  async function ensureEditablePage(): Promise<ReturnType<typeof getPageEditor>> {
    let editor = getPageEditor(editedArticle);
    if (!editor && files[selected] && !busy) {
      await openPage(files, selected);
      editor = getPageEditor(editedArticle);
    }
    return editor;
  }

  for (const btn of viewModeButtons) {
    btn.addEventListener('click', () => {
      const mode = btn.dataset?.viewMode as PageViewMode | undefined;
      if (!mode || busy) return;
      void ensureEditablePage().then(async editor => {
        if (!editor) return;
        await editor.setViewMode(mode);
        syncDisplayBar();
      });
    });
  }
  deskCompareBtn?.addEventListener('click', () => {
    if (busy || maskActionBusy || !files.length) return;
    void ensureEditablePage().then(async editor => {
      if (!editor) return;
      await editor.setViewMode(editor.viewMode === 'split' ? 'rendered' : 'split');
      syncDisplayBar();
    });
  });
  maybeById('compare-close')?.addEventListener('click', () => getPageEditor(editedArticle)?.endCompare());
  for (const btn of compareSaves) {
    btn.addEventListener('click', () => {
      savingComparison = true;
      syncDisplayBar();
      void getPageEditor(editedArticle)?.saveComparison(btn.dataset.compareSave as CompareLayout)
        .catch(error => setStatus(error instanceof Error ? error.message : String(error), true))
        .finally(() => {
          savingComparison = false;
          syncDisplayBar();
        });
    });
  }
  toggleBoxesBtn?.addEventListener('click', () => {
    if (busy) return;
    void ensureEditablePage().then(editor => {
      if (!editor) return;
      editor.setBoxesVisible(!editor.boxesVisible);
      syncDisplayBar();
    });
  });
  maskDetectBtn?.addEventListener('click', () => {
    if (busy || maskActionBusy) return;
    maskActionBusy = true;
    syncDisplayBar();
    void ensureEditablePage()
      .then(editor => editor?.autoDetectMask())
      .finally(() => {
        maskActionBusy = false;
        syncDisplayBar();
      });
  });
  maskFromBoxesBtn?.addEventListener('click', () => {
    if (busy || maskActionBusy) return;
    getPageEditor(editedArticle)?.fillMaskFromBoxes();
    syncDisplayBar();
  });
  maskOpacityInput?.addEventListener('input', () => {
    const val = maskOpacityInput.valueAsNumber;
    if (Number.isFinite(val)) getPageEditor(editedArticle)?.setMaskOpacity(val / 100);
  });
  maskUndoCleanBtn?.addEventListener('click', () => {
    if (busy || maskActionBusy) return;
    maskActionBusy = true;
    syncDisplayBar();
    void ensureEditablePage()
      .then(editor => editor?.undoCleanLayer())
      .finally(() => {
        maskActionBusy = false;
        syncDisplayBar();
      });
  });
  maskDilateBtn?.addEventListener('click', () => {
    if (busy || maskActionBusy) return;
    void getPageEditor(editedArticle)?.dilateMask(2).finally(syncDisplayBar);
  });
  maskErodeBtn?.addEventListener('click', () => {
    if (busy || maskActionBusy) return;
    void getPageEditor(editedArticle)?.erodeMask(2).finally(syncDisplayBar);
  });
  maskUndoBtn?.addEventListener('click', () => {
    if (busy || maskActionBusy) return;
    getPageEditor(editedArticle)?.undoMask();
    syncDisplayBar();
  });
  maskRedoBtn?.addEventListener('click', () => {
    if (busy || maskActionBusy) return;
    getPageEditor(editedArticle)?.redoMask();
    syncDisplayBar();
  });
  paintUndoBtn?.addEventListener('click', () => {
    if (busy) return;
    getPageEditor(editedArticle)?.undoPaint();
    syncDisplayBar();
  });
  paintRedoBtn?.addEventListener('click', () => {
    if (busy) return;
    getPageEditor(editedArticle)?.redoPaint();
    syncDisplayBar();
  });
  maskClearBtn?.addEventListener('click', () => {
    if (busy || maskActionBusy) return;
    getPageEditor(editedArticle)?.clearMask();
    syncDisplayBar();
  });
  maskInpaintBtn?.addEventListener('click', () => {
    if (busy || maskActionBusy) return;
    maskActionBusy = true;
    syncDisplayBar();
    void ensureEditablePage()
      .then(editor => editor?.applyMaskInpaint())
      .finally(() => {
        maskActionBusy = false;
        syncDisplayBar();
      });
  });

  function pageResult(index: number): PageEditorHandle | undefined {
    const file = files[index];
    return file && Array.from(results.children, article => getPageEditor(article as HTMLElement))
      .find(editor => editor?.index === index && editor.file === file);
  }

  function hasPageResult(index: number): boolean {
    return Boolean(pageResult(index));
  }

  /** The last step a page has been through. */
  function pageStatus(index: number): string {
    const stages = pageResult(index)?.completedStages ?? [];
    if (stages.includes('typeset')) return t('layers.lettered', 'Đã dàn chữ');
    if (stages.includes('cleanup')) return t('layers.cleaned', 'Đã xóa chữ');
    if (stages.includes('detect')) return t('layers.detected', 'Đã quét thoại');
    return t('layers.original', 'Bản gốc');
  }

  function hasAnyResult(): boolean {
    return results.children.length > 0;
  }

  function syncBadges(): void {
    Array.from(list.children).forEach((row, index) => {
      const badge = row.querySelector<HTMLElement>('.page-badge');
      if (!badge) return;
      const running = busy && activeProcessingIndex === index;
      const done = !running && hasPageResult(index);
      badge.classList.toggle('is-running', running);
      badge.classList.toggle('is-done', done);
      badge.hidden = !running && !done;
      badge.textContent = running ? '…' : done ? '✓' : '';
      const status = row.querySelector<HTMLElement>('.desk-page-status');
      if (status) status.textContent = running ? t('layers.processing', 'Đang xử lý') : pageStatus(index);
    });
  }

  function reorder(from: number, to: number): void {
    if (!movePage?.(files, from, to)) return;
    const [movedUrl] = urls.splice(from, 1);
    urls.splice(to, 0, movedUrl);
    if (selected === from) selected = to;
    else if (from < selected && selected <= to) selected--;
    else if (to <= selected && selected < from) selected++;
    renderList();
    draw();
  }

  function draw(): void {
    let article: HTMLElement | undefined;
    for (const child of Array.from(results.children) as HTMLElement[]) {
      const editor = getPageEditor(child);
      child.hidden = results.hidden || !editor || editor.index !== selected || editor.file !== files[selected];
      if (!child.hidden) article = child;
    }
    updateEdits(article);
    for (const [index, button] of Array.from(list.querySelectorAll('.page-select')).entries()) {
      if (index === selected) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    syncBadges();
    const file = files[selected];
    const url = urls[selected];
    preview.hidden = !file || Boolean(article);
    upload.hidden = Boolean(file || article);
    const welcome = maybeById('canvas-welcome');
    if (welcome) welcome.hidden = Boolean(file || article);
    fit.hidden = !file && !article;
    jumpToDialogue.hidden = !article;
    navigation.hidden = !file;
    previous.disabled = selected <= 0;
    nextPage.disabled = selected >= files.length - 1;
    for (const [button, source] of [[readingPrevious, previous], [readingNext, nextPage]] as const) {
      if (!button) continue;
      button.hidden = files.length < 2;
      button.disabled = source.disabled;
    }
    title.textContent = file
      ? `${selected + 1}/${files.length} · ${file.name}${article ? '' : t('dyn.workbench.origBadge', ' · Ảnh gốc')}`
      : '';
    title.title = file?.name || '';
    if (url && image.getAttribute('src') !== url) {
      dimensions.hidden = true;
      image.alt = tf('dyn.workbench.origAlt', 'Ảnh gốc trang {num}', { num: selected + 1 });
      image.src = url;
    } else if (!url) {
      image.removeAttribute('src');
      dimensions.hidden = true;
    }
    syncToolbar();
  }

  image.addEventListener('load', () => {
    if (!image.naturalWidth) return;
    dimensions.textContent = `${image.naturalWidth} × ${image.naturalHeight} px`;
    dimensions.hidden = false;
  });
  image.addEventListener('error', () => {
    dimensions.hidden = true;
  });

  function remove(index: number): void {
    if (!closePage(files, index)) return;
    URL.revokeObjectURL(urls.splice(index, 1)[0]);
    if (index === selected) surface.scrollTo(0, 0);
    selected = Math.max(0, Math.min(selected - Number(index < selected), files.length - 1));
    if (!files.length) setStudioReading(false);
    renderList();
    draw();
    const target =
      list.children[Math.min(index, files.length - 1)]?.querySelector<HTMLElement>('.page-select') ??
      get('add-pages');
    target.focus({ preventScroll: true });
  }

  function requestClose(index: number): void {
    if (busy) return;
    const file = files[index];
    if (!hasPageResult(index)) {
      remove(index);
      return;
    }
    requestedClose = { files, index, file };
    closeMessage.textContent = tf(
      'dyn.workbench.closeWarn',
      'Kết quả và chỉnh sửa của {name} sẽ bị bỏ khỏi bộ ảnh đang mở.',
      { name: file.name },
    );
    closeDialog.showModal();
  }
  get('cancel-close-page').addEventListener('click', () => closeDialog.close());
  get('confirm-close-page').addEventListener('click', () => {
    const request = requestedClose;
    closeDialog.close();
    if (!busy && request?.files === files && request.file === files[request.index]) remove(request.index);
  });
  closeDialog.addEventListener('close', () => {
    requestedClose = undefined;
  });

  function showFiles(next: File[]): void {
    const append = next === files && next.length > urls.length;
    if (next === files && !append) return;
    if (append) {
      urls.push(...next.slice(urls.length).map(file => URL.createObjectURL(file)));
    } else {
      for (const url of urls) URL.revokeObjectURL(url);
      files = next;
      selected = 0;
      urls = files.map(file => URL.createObjectURL(file));
    }
    renderList();
    draw();
  }

  function renderList(): void {
    get('file-selection').hidden = !files.length;
    get('file-summary').textContent = tf('dyn.workbench.summary', '{count} ảnh đã chọn', {
      count: files.length,
    });
    get('page-count').textContent = String(files.length);
    get('page-empty').hidden = Boolean(files.length);
    const canReorder = Boolean(movePage) && !busy && !hasAnyResult() && files.length > 1;
    list.replaceChildren(
      ...files.map((file, index) => {
        const row = document.createElement('li');
        row.draggable = canReorder;
        if (canReorder) {
          row.addEventListener('dragstart', event => {
            draggingIndex = index;
            row.classList.add('is-dragging');
            event.dataTransfer?.setData('text/plain', String(index));
          });
          row.addEventListener('dragend', () => {
            draggingIndex = null;
            row.classList.remove('is-dragging');
            for (const el of list.querySelectorAll('.drag-target')) el.classList.remove('drag-target');
          });
          row.addEventListener('dragover', event => {
            if (draggingIndex === null || draggingIndex === index) return;
            event.preventDefault();
            row.classList.add('drag-target');
          });
          row.addEventListener('dragleave', () => {
            row.classList.remove('drag-target');
          });
          row.addEventListener('drop', event => {
            event.preventDefault();
            row.classList.remove('drag-target');
            const from = draggingIndex;
            draggingIndex = null;
            if (from !== null && from !== index) reorder(from, index);
          });
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'page-select';
        if (index === selected) button.setAttribute('aria-current', 'page');
        button.title = file.name;
        const thumbnail = document.createElement('img');
        thumbnail.alt = '';
        thumbnail.loading = 'lazy';
        thumbnail.src = urls[index];
        const copy = document.createElement('span');
        copy.className = 'page-select-copy';
        const label = document.createElement('strong');
        label.textContent = tf('layers.pageShort', 'Trang {num}', { num: String(index + 1).padStart(2, '0') });
        const filename = document.createElement('small');
        filename.textContent = file.name;
        thumbnail.addEventListener('load', () => { filename.textContent = `${thumbnail.naturalWidth} × ${thumbnail.naturalHeight}`; });
        const status = document.createElement('small');
        status.className = 'desk-page-status';
        copy.append(label, filename, status);
        const badge = document.createElement('span');
        badge.className = 'page-badge';
        badge.setAttribute('aria-hidden', 'true');
        badge.hidden = true;
        button.append(thumbnail, copy, badge);
        button.addEventListener('click', () => select(index));

        const itemActions = document.createElement('div');
        itemActions.className = 'page-item-actions';
        if (canReorder) {
          const up = document.createElement('button');
          up.type = 'button';
          up.className = 'page-reorder';
          up.textContent = '↑';
          up.disabled = index === 0;
          up.title = t('dyn.workbench.moveUp', 'Đưa trang lên');
          up.setAttribute('aria-label', tf('dyn.workbench.moveUpAria', 'Đưa trang {num} lên', { num: index + 1 }));
          up.addEventListener('click', () => reorder(index, index - 1));
          const down = document.createElement('button');
          down.type = 'button';
          down.className = 'page-reorder';
          down.textContent = '↓';
          down.disabled = index === files.length - 1;
          down.title = t('dyn.workbench.moveDown', 'Đưa trang xuống');
          down.setAttribute('aria-label', tf('dyn.workbench.moveDownAria', 'Đưa trang {num} xuống', { num: index + 1 }));
          down.addEventListener('click', () => reorder(index, index + 1));
          itemActions.append(up, down);
        }
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'page-close';
        close.disabled = busy;
        close.textContent = '×';
        close.setAttribute(
          'aria-label',
          tf('dyn.workbench.closePageAria', 'Đóng trang {num} · {name}', {
            num: index + 1,
            name: file.name,
          }),
        );
        close.title = t('dyn.workbench.closePage', 'Đóng trang');
        close.addEventListener('click', () => requestClose(index));
        itemActions.append(close);
        row.append(button, itemActions);
        return row;
      }),
    );
    syncBadges();
  }

  const observer = new MutationObserver(draw);
  observer.observe(results, { childList: true, attributes: true, attributeFilter: ['hidden'] });
  onUiLanguageChange(() => {
    const count = getPageEditor(editedArticle)?.entryCount ?? 0;
    dialogueTab.textContent = count
      ? tf('dyn.inspector.dockDialogueCount', 'Lời thoại', { count })
      : t('dyn.inspector.dockDialogue', 'Lời thoại');
    syncCanvasFullscreenUi();
    renderList();
    draw();
  });
  workbench = {
    selection: () => ({ files, index: selected }),
    showFiles,
    setBusy(value) {
      busy = value;
      // A preview refresh can disable mask controls mid-export. Recompute
      // their availability on both transitions, even if the view stays put.
      syncDisplayBar();
      toolbar.setBusy(value);
      for (const button of list.querySelectorAll<HTMLButtonElement>('.page-close, .page-reorder')) {
        button.disabled = value;
      }
      if (!value) renderList();
      syncBadges();
    },
    setActivePage(index) {
      activeProcessingIndex = index;
      syncBadges();
      if (index !== null && index >= 0 && index < files.length) {
        select(index, true);
      }
    },
  };

  maybeById('welcome-raw-btn')?.addEventListener('click', () => upload.click());
  maybeById('welcome-lzp-btn')?.addEventListener('click', () => maybeById('open-project')?.click());
  let spacePan = false;
  let panDrag: { pointer: number; startX: number; startY: number; scrollLeft: number; scrollTop: number } | undefined;
  const stopSpacePan = (): void => {
    if (!spacePan && !panDrag) return;
    spacePan = false;
    panDrag = undefined;
    surface.classList.toggle('panning', false);
    surface.classList.toggle('panning-active', false);
  };
  // Held, O shows the original until it is let go; a tap switches to the original and back.
  let peek: { editor: PageEditorHandle; code: string; since: number } | undefined;
  const stopPeek = (at = Infinity): void => {
    if (!peek) return;
    const { editor, since } = peek;
    peek = undefined;
    if (at - since < 300) {
      editor.toggleCompare();
      syncToolbar();
    }
    editor.peekOriginal(false);
  };
  document.addEventListener?.('keyup', (event: KeyboardEvent) => {
    if (event.code === 'Space') stopSpacePan();
    if (event.code === peek?.code) stopPeek(event.timeStamp);
  });
  globalThis.window?.addEventListener?.('blur', () => {
    stopSpacePan();
    stopPeek();
  });
  surface.addEventListener?.(
    'pointerdown',
    (event: PointerEvent) => {
      if (!spacePan || event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      event.stopPropagation();
      surface.setPointerCapture?.(event.pointerId);
      panDrag = {
        pointer: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        scrollLeft: surface.scrollLeft ?? 0,
        scrollTop: surface.scrollTop ?? 0,
      };
      surface.classList.toggle('panning-active', true);
    },
    true,
  );
  surface.addEventListener?.(
    'pointermove',
    (event: PointerEvent) => {
      if (!panDrag || panDrag.pointer !== event.pointerId) return;
      event.preventDefault();
      surface.scrollLeft = panDrag.scrollLeft - (event.clientX - panDrag.startX);
      surface.scrollTop = panDrag.scrollTop - (event.clientY - panDrag.startY);
    },
    true,
  );
  const finishPan = (event: PointerEvent): void => {
    if (!panDrag || panDrag.pointer !== event.pointerId) return;
    panDrag = undefined;
    surface.classList.toggle('panning-active', false);
  };
  surface.addEventListener?.('pointerup', finishPan, true);
  surface.addEventListener?.('pointercancel', finishPan, true);
  const toggleDockBtn = maybeById<HTMLButtonElement>('toggle-page-dock');
  toggleDockBtn?.addEventListener('click', () => {
    const collapsed = surface.closest?.('.workbench')?.classList.toggle('dock-collapsed');
    toggleDockBtn.setAttribute('aria-pressed', String(Boolean(collapsed)));
  });
  const shortcutsDialog = maybeById<HTMLDialogElement>('shortcuts-dialog');
  maybeById('open-shortcuts')?.addEventListener('click', () => shortcutsDialog?.showModal?.());
  maybeById('close-shortcuts')?.addEventListener('click', () => shortcutsDialog?.close?.());
  shortcutsDialog?.addEventListener('click', event => {
    if (event.target === shortcutsDialog) shortcutsDialog.close?.();
  });
  document.addEventListener?.('keydown', (event: KeyboardEvent) => {
    if (event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && !target?.isContentEditable) {
        if (shortcutsDialog?.open) shortcutsDialog.close?.();
        else shortcutsDialog?.showModal?.();
        event.preventDefault();
        return;
      }
    }
    if (event.key === 'Escape' && shortcutsDialog?.open) {
      shortcutsDialog.close?.();
      event.preventDefault();
      return;
    }
    // Before the text fields are left out: the zoom slider is one of them.
    if (event.key === 'Escape' && !event.defaultPrevented && getPageEditor(editedArticle)?.endCompare()) {
      event.preventDefault();
      return;
    }
    const target = event.target as HTMLElement | null;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === 'Enter') {
      if (!target?.closest?.('#dock-edit-panel') && files.length && !busy) {
        const submitBtn = maybeById<HTMLButtonElement>('translate-submit-btn');
        if (submitBtn && !submitBtn.disabled) {
          event.preventDefault();
          submitBtn.click();
        }
      }
      return;
    }
    const tag = target?.tagName;
    // A ticked style toggle keeps the focus, and Ctrl+Z must still undo it.
    const toggled = (target as HTMLInputElement | null)?.type === 'checkbox' && (event.ctrlKey || event.metaKey);
    const editing = !toggled && (
      tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target?.isContentEditable));
    if (editing) return;
    if (event.code === 'Space' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (files[selected]) {
        event.preventDefault();
        if (!spacePan) {
          spacePan = true;
          surface.classList.toggle('panning', true);
        }
      }
      return;
    }
    const key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const editor = getPageEditor(editedArticle);
      if (key === 'z' && !event.shiftKey && editor?.viewMode === 'mask' && editor.canUndoMask) {
        if (editor.undoMask()) {
          syncDisplayBar();
          event.preventDefault();
          return;
        }
      }
      if (key === 'z' && !event.shiftKey && (editor?.tool === 'brush' || editor?.tool === 'erase' || editor?.tool === 'clone') && editor.canUndoPaint) {
        if (editor.undoPaint()) {
          syncDisplayBar();
          event.preventDefault();
          return;
        }
      }
      if (key === 'z' && !event.shiftKey && editor?.action('undo')) {
        event.preventDefault();
        return;
      }
      if (
        ((key === 'z' && event.shiftKey) || (key === 'y' && !event.shiftKey)) &&
        editor?.viewMode === 'mask' &&
        editor.canRedoMask
      ) {
        if (editor.redoMask()) {
          syncDisplayBar();
          event.preventDefault();
          return;
        }
      }
      if (
        ((key === 'z' && event.shiftKey) || (key === 'y' && !event.shiftKey)) &&
        (editor?.tool === 'brush' || editor?.tool === 'erase' || editor?.tool === 'clone') &&
        editor.canRedoPaint
      ) {
        if (editor.redoPaint()) {
          syncDisplayBar();
          event.preventDefault();
          return;
        }
      }
      if (((key === 'z' && event.shiftKey) || (key === 'y' && !event.shiftKey)) && editor?.action('redo')) {
        event.preventDefault();
        return;
      }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '?') {
      if (shortcutsDialog?.open) shortcutsDialog.close?.();
      else shortcutsDialog?.showModal?.();
      event.preventDefault();
      return;
    }
    if (event.key === 'Escape') {
      if (shortcutsDialog?.open) {
        shortcutsDialog.close?.();
        event.preventDefault();
        return;
      }
      if (canvasFullscreen) {
        canvasFullscreen = false;
        syncCanvasFullscreenUi();
        event.preventDefault();
        return;
      }
      const editor = getPageEditor(editedArticle);
      if (editor?.tool) {
        void editor.selectTool(undefined).then(syncToolbar);
        event.preventDefault();
      } else if (isStudioReading()) {
        setStudioReading(false, { focusTab: true });
        event.preventDefault();
      }
      return;
    }
    if (event.key === '[' || event.key === 'PageUp') {
      if (files.length > 1) {
        select(selected - 1, true);
        event.preventDefault();
      }
      return;
    }
    if (event.key === ']' || event.key === 'PageDown') {
      if (files.length > 1) {
        select(selected + 1, true);
        event.preventDefault();
      }
      return;
    }
    if (event.key === '+' || event.key === '=') {
      maybeById('canvas-zoom-in')?.click();
      event.preventDefault();
      return;
    }
    if (event.key === '-') {
      maybeById('canvas-zoom-out')?.click();
      event.preventDefault();
      return;
    }
    if (event.key === '0') {
      maybeById('canvas-zoom-reset')?.click();
      event.preventDefault();
      return;
    }
    if (key === 'o') {
      const editor = getPageEditor(editedArticle);
      if (editor) {
        event.preventDefault();
        if (event.repeat || peek) return;
        peek = { editor, code: event.code, since: event.timeStamp };
        editor.peekOriginal(true);
      }
      return;
    }
    // Tabs and other controls that use these keys have already prevented the default.
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.defaultPrevented) {
      if (getPageEditor(editedArticle)?.moveCompare(event.key, event.shiftKey)) event.preventDefault();
      return;
    }
    if (event.key === '1' || event.key === '2' || event.key === '3' || event.key === '4' || event.key === '5') {
      const viewMap: Record<string, PageViewMode> = {
        '1': 'rendered',
        '2': 'clean',
        '3': 'original',
        '4': 'split',
        '5': 'mask',
      };
      const targetView = viewMap[event.key];
      if (files[selected] && !busy) {
        event.preventDefault();
        void ensureEditablePage().then(editor => {
          if (!editor) return;
          if (targetView === 'clean' && !editor.hasCleanLayer) return;
          void editor.setViewMode(targetView);
        });
      }
      return;
    }
    if (key === 'h') {
      if (toggleBoxesBtn && !toggleBoxesBtn.hidden && !toggleBoxesBtn.disabled) {
        toggleBoxesBtn.click();
        event.preventDefault();
      }
      return;
    }
    if (key === ',' || key === '.') {
      const sizeInput = maybeById<HTMLInputElement>('canvas-brush-size');
      const activeTool = getPageEditor(editedArticle)?.tool;
      if (
        sizeInput &&
        (activeTool === 'brush' || activeTool === 'erase' || activeTool === 'clone' || activeTool === 'mask-add' || activeTool === 'mask-erase')
      ) {
        const cur = Number.isFinite(sizeInput.valueAsNumber) ? sizeInput.valueAsNumber : 24;
        const delta = key === '.' ? 4 : -4;
        sizeInput.value = String(Math.min(256, Math.max(4, cur + delta)));
        event.preventDefault();
      }
      return;
    }
    if (key === 'r' || key === 'b' || key === 'e' || key === 's' || key === 'm' || key === 'x' || key === 'k') {
      const toolMap = {
        r: 'room',
        b: 'brush',
        e: 'erase',
        s: 'clone',
        m: 'mask-add',
        x: 'mask-erase',
        k: 'mask-rect',
      } as const;
      const btn = maybeById('canvas-toolrail')?.querySelector?.<HTMLButtonElement>(
        `[data-page-tool="${toolMap[key]}"]`,
      );
      if (btn && !btn.disabled) {
        btn.click();
        event.preventDefault();
      }
    }
  });
}
