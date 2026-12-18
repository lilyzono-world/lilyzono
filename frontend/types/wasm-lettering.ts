import type { NormalizedBox, TargetLanguage } from './domain.js';

export const LetteringJsonOp = {
  CLASSIFY_RENDER_ENTRIES: 65,
} as const;

export type LetteringJsonOpCode =
  (typeof LetteringJsonOp)[keyof typeof LetteringJsonOp];

export interface ArcGlyphPlacement {
  dx: number;
  dy: number;
  angle: number;
}

export interface RenderEntryMetaInput {
  kind: string;
  manual: boolean;
  roomEdited: boolean;
  hasBalloon: boolean;
  hasShape: boolean;
  hasStyleKeys: boolean;
  fontRole: string | null;
  label: number | null;
  outlinedEffect: boolean;
  ja: string;
  sourceBox: NormalizedBox | null;
}

export interface RenderEntryClassificationResult {
  kinds: number[];
  needsDisplayFont: boolean;
  autoViLeading: number;
}

export interface LetteringJsonContract {
  65: {
    req: {
      entries: RenderEntryMetaInput[];
      width: number;
      height: number;
      family: string;
      defaultFont: string;
      language: TargetLanguage;
      cleanupStrategy?: string;
    };
    res: RenderEntryClassificationResult;
  };
}

export interface LetteringCoreExports {
  prepare_lettering_f64(len: number): number;
  prepare_lettering_u32(len: number): number;
  prepare_lettering_u8(len: number): number;
  lettering_f64_output(): number;
  lettering_u32_output(): number;
  lettering_clamp_spacing(px: number): number;
  lettering_spaced_text_width(glyphWidthSum: number, glyphCount: number, spacing: number): number;
  lettering_aligned_text_start_x(x: number, totalWidth: number, align: number): number;
  lettering_curved_line_anchor_x(x: number, totalWidth: number, align: number): number;
  lettering_is_vertical_rotate_char(codepoint: number): number;
  lettering_sfx_scale(isVi: boolean | number): number;
  lettering_vertical_column_spans(lineCount: number, maxCharsPerCol: number): number;
  lettering_vertical_paint_plan(lineCount: number): number;
  lettering_horizontal_paint_plan(lineCount: number): number;
  lettering_arc_glyph_params(count: number, spacing: number, curve: number): number;
  lettering_layer_canvas_bounds(lineCount: number): number;
  lettering_reduce_glyph_metrics(wordCount: number): number;
  lettering_sfx_select_nominal(entryCount: number, posCount: number): number;
  lettering_sfx_trial_limits(entryCount: number, posCount: number, sfxScale: number): number;
  lettering_sfx_select_trial(entryCount: number, baseCount: number, trialCount: number): number;
  lettering_normalize_mask_alpha(len: number): number;
}
