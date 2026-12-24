/** The pages Studio opens at a time: what a project file and a chapter in Batch hold as well. */
export const STUDIO_PAGE_LIMIT = 120;

export type TranslationMode = 'local' | 'file' | 'free' | 'jvr' | 'api';

interface EditorState {
  files: File[];
  translationMode: TranslationMode;
  translationJob: { provider: string } | null;
  processing: boolean;
  /** Names and terms of the open project, one `name = translation` per line. */
  glossary: string;
}

export const editorState: EditorState = {
  files: [],
  translationMode: 'file',
  translationJob: null,
  processing: false,
  glossary: '',
};
