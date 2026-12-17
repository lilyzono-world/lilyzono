export type TranslationMode = 'local' | 'file' | 'free' | 'jvr' | 'api';

export interface EditorState {
  files: File[];
  translationMode: TranslationMode;
  translationJob: { provider: string } | null;
  resultMode: string | null;
  processing: boolean;
}

export const editorState: EditorState = {
  files: [],
  translationMode: 'file',
  translationJob: null,
  resultMode: null,
  processing: false,
};
