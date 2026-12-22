/**
 * What LilyDive may touch in Studio. The model only names a control; these rules decide, so a page
 * whose text reads like an instruction cannot talk it into more. A control that is not listed
 * needs the user's own click on Allow.
 */
export type DiveRule = 'free' | 'confirm' | 'never';

/** Never shown to the model: secrets, accounts, other programs, and LilyDive itself. */
const NEVER = [
  '#dock-agent-panel, #dock-agent-panel *, #dock-agent, #lily-dive-toggle, .lily-dive, .lily-dive *',
  // The key field is a plain text field while the user has it shown.
  '#api-key, input[type="password"], input[type="file"], #api-key-toggle, #api-key-clear, #api-key-session-only, #api-base-url',
  'a[href], [data-cors-server], #brand-home, #window-translate, #app-update-reload, #app-update-dismiss',
].join(', ');

/** Shows something else, works on this computer, or changes a field that can be changed back. */
const FREE = [
  '[role="tab"], summary, button[aria-expanded], .page-select, #canvas-settings, #canvas-open-dialogue, #toggle-page-dock',
  '#canvas-prev-page, #canvas-next-page, #desk-prev-page, #desk-next-page, #process-all-pages, #app-scope-switch button',
  '[data-view-mode], #desk-compare-btn, #compare-close, #canvas-toggle-boxes, #canvas-fullscreen',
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

export function diveRule(control: Pick<Element, 'matches'>, translationMode: string): DiveRule {
  if (control.matches(NEVER)) return 'never';
  // Google and the API get the text of the page, and an API may cost money.
  if (control.matches('#translate-submit-btn')) return translationMode === 'local' || translationMode === 'jvr' ? 'free' : 'confirm';
  return control.matches(FREE) ? 'free' : 'confirm';
}
