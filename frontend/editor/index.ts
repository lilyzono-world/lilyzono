import { byId, maybeById } from '../types/dom.js';
import { manualTypeset, setupDraftRecovery, setupDropzone, setupTranslationTabs, updateTranslateButton, uploadTypeset } from './form.js';
import { setupGlossaryPresets } from './glossary-presets.js';
import {
  closeEditorPage,
  exportOcrProject,
  handleProcessSubmit,
  moveEditorPage,
  openManualPage,
  requestStopProcessing,
  retranslateEntries,
} from './process.js';
import { setupWorkbench } from './workbench.js';

export function setupEditor(
  openLayerFile?: (file: File) => Promise<boolean>,
): (fileList: FileList | File[] | null | undefined) => void {
  uploadTypeset.setRetranslate?.(retranslateEntries);
  manualTypeset.setRetranslate?.(retranslateEntries);
  setupWorkbench(openManualPage, closeEditorPage, moveEditorPage);
  const acceptFiles = setupDropzone(openLayerFile);
  setupTranslationTabs();
  setupGlossaryPresets();
  setupDraftRecovery();
  byId('export-ocr-project').addEventListener('click', exportOcrProject);
  maybeById('stop-process-btn')?.addEventListener('click', requestStopProcessing);

  const allPages = maybeById<HTMLButtonElement>('process-all-pages');
  allPages?.addEventListener('click', () => {
    const enabled = allPages.getAttribute('aria-pressed') !== 'true';
    allPages.setAttribute('aria-pressed', String(enabled));
    allPages.classList.toggle('btn-primary', enabled);
    allPages.classList.toggle('btn-ghost', !enabled);
    updateTranslateButton();
  });
  const processForm = byId('process-form');
  processForm.addEventListener('submit', handleProcessSubmit);
  return acceptFiles;
}
