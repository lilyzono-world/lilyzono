interface AiBinding {
  run(
    model: string,
    input: Record<string, unknown>,
    options?: { rejectIfBusy?: boolean },
  ): Promise<{
    choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
    response?: string;
  }>;
}

interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface PagesEnv {
  TRANSLATION_AI?: AiBinding;
  TURNSTILE_SECRET_KEY?: string;
  PADDLEOCR_ACCESS_TOKEN?: string;
  LILYZONO_GOOGLE_TRANSLATE_URL?: string;
  LILYZONO_GOOGLE_TRANSLATE_TOKEN?: string;
  MODAL_TRANSLATION_ORIGIN?: string;
  MODAL_PROXY_TOKEN_ID?: string;
  MODAL_PROXY_TOKEN_SECRET?: string;
  LILYZONO_TRANSLATION_TOKEN?: string;
  ASSETS?: AssetsBinding;
}

interface PagesContext<P extends string = string> {
  request: Request;
  env: PagesEnv;
  params: Record<P, string>;
  next(): Promise<Response>;
}

interface TranslationEntry {
  kind: 'dialogue' | 'sfx' | 'sign';
  ja: string;
  en: string;
}

interface TranslationResponse {
  model: string;
  entries: TranslationEntry[];
}

interface Uint8ArrayConstructor {
  fromBase64?(base64: string): Uint8Array<ArrayBuffer>;
}
