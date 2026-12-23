/**
 * What LilyDive may touch in Studio. The model only names a control; these rules decide, so a page
 * whose text reads like an instruction cannot talk it into more. A control that is not listed
 * needs the user's own click on Allow, with Auto on as well.
 */
export type DiveRule = 'free' | 'confirm' | 'never';

/** Never shown to the model: secrets, accounts, other programs, and LilyDive itself. */
const NEVER = [
  '#dock-agent-panel, #dock-agent-panel *, #dock-agent, #lily-dive-toggle, .lily-dive, .lily-dive *',
  // The key field is a plain text field while the user has it shown.
  '#api-key, input[type="password"], input[type="file"], #api-key-toggle, #api-key-clear, #api-key-session-only, #api-base-url',
  '[data-sign-in], a[href], [data-cors-server], #brand-home, #window-translate, #app-update-reload, #app-update-dismiss',
].join(', ');

/** Shows something else, works on this computer, or changes a field that can be changed back. */
const FREE = [
  '[role="tab"], summary, button[aria-expanded], .page-select, #canvas-settings, #canvas-open-dialogue, #toggle-page-dock',
  '#canvas-prev-page, #canvas-next-page, #desk-prev-page, #desk-next-page, #process-all-pages, #app-scope-switch button',
  '[data-page-tool], [data-layer-key], [data-view-mode], #desk-compare-btn, #compare-close, #canvas-toggle-boxes, #canvas-fullscreen',
  '#canvas-zoom-in, #canvas-zoom-out, #canvas-zoom-reset, #canvas-fit, [data-desk-action], #desk-zoom-slider',
  '#theme-toggle, #ui-language, #ui-lang-toggle, #open-guide, #open-shortcuts, #close-shortcuts, .guide-close',
  '#cancel-clear-pages, #cancel-close-page',
  '#detect-submit-btn, #clean-submit-btn, #submit-btn, #stop-process-btn',
  '#model-picker-panel :is(button, input)',
  '#source-lang, #free-target, #api-target, #local-target, #file-target, #local-model, #jvr-model',
  '#sfx-mode, #reading-order, #cleanup-strategy, #keep-screentone, #translation-text',
  '.dialogue-inspector :is(textarea, select, input:not([type="checkbox"]))',
  '.dialogue-number, .size-step, .size-auto, .text-style-align, #studio-find-open',
].join(', ');

/**
 * What Auto adds: it can be undone in Studio, writes a new file, or sends text to the translator the
 * user has chosen. Not removing pages, large downloads, or a file dialog, which opens only right
 * after a click of the user's.
 */
const AUTO = [
  '#translate-submit-btn, #local-typeset-exports button, #local-download-text, #export-ocr-project, [data-compare-save]',
  '#local-typeset-results *, #dock-edit-panel *, .text-style-bar *, #canvas-mask-bar *, #canvas-toolrail *, #layer-dialog *',
  '#studio-find-panel *, #studio-quality-panel *, #studio-names-panel *, #studio-memory-panel *',
  '#studio-batch-open, #studio-batch-close, #studio-batch-start, #studio-batch-stop, #studio-batch-retry, #studio-batch-export',
  '#studio-batch-action, #studio-batch-target, #studio-batch-format',
  '#api-provider, #api-model, #api-model-custom, #api-timeout, #api-test-connection, #scan-auto-open, #scan-translate, #welcome-sample-btn',
].join(', ');

/** Among them, and still asked about: it deletes or replaces what is saved, or opens a file dialog. */
const NOT_AUTO = '[data-action="preset_delete"], #studio-names-save, #studio-style-capture, #studio-memory-delete, #layer-add';

/** `translator` is the translation mode, or `chatgpt` when that is the API chosen. */
export function diveRule(control: Pick<Element, 'matches'>, translator: string, auto: boolean): DiveRule {
  if (control.matches(NEVER)) return 'never';
  if (auto && control.matches(AUTO) && !control.matches(NOT_AUTO)) return 'free';
  // Google and an API get the text of the page, and an API may cost money. ChatGPT gets it too, but
  // the user has signed in for exactly this and asks it from here.
  if (control.matches('#translate-submit-btn')) return ['local', 'jvr', 'chatgpt'].includes(translator) ? 'free' : 'confirm';
  return control.matches(FREE) ? 'free' : 'confirm';
}
