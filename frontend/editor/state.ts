export type TranslationMode = 'local' | 'file' | 'free' | 'jvr' | 'api';

interface EditorState {
  files: File[];
  translationMode: TranslationMode;
  translationJob: { provider: string } | null;
  processing: boolean;
}

export const editorState: EditorState = {
  files: [],
  translationMode: 'file',
  translationJob: null,
  processing: false,
};
