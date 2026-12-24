import { byId, maybeById } from '../types/dom.js';
import { openSavedFolder } from '../project/save-folder.js';
import { setStatus } from '../status.js';
import { setupDraftRecovery, setupDropzone, setupTranslationSettings, updateTranslateButton, uploadTypeset } from './form.js';
import {
  closeEditorPage,
  exportOcrProject,
  handleProcessSubmit,
  moveEditorPage,
  openManualPage,
  requestStopProcessing,
  retranslateEntries,
} from './process.js';
import { setupSettingsTabs } from './settings-tabs.js';
import { setupWorkbench } from './workbench.js';

export function setupEditor(
  openLayerFile?: (file: File) => Promise<boolean>,
): (fileList: FileList | File[] | null | undefined) => Promise<void> {
  uploadTypeset.setRetranslate?.(retranslateEntries);
  setupWorkbench(openManualPage, closeEditorPage, moveEditorPage);
  const acceptFiles = setupDropzone(openLayerFile);
  setupTranslationSettings();
  setupSettingsTabs();
  setupDraftRecovery();
  byId('export-ocr-project').addEventListener('click', exportOcrProject);
  maybeById('open-saved-folder')?.addEventListener('click', () => openSavedFolder().catch(error => setStatus((error as Error).message, true)));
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
