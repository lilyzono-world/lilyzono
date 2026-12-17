const GA_MEASUREMENT_ID = 'G-W874JCPGSM';
const FEATURE_PREFIX = 'lilyzono_feature_';
const BUTTON_PREFIX = 'lilyzono_button_';
const USAGE_EVENT = 'lilyzono_usage';
const USAGE_PREFIX = 'lilyzono_usage_';
const USAGE_MILESTONE_EVENT = 'lilyzono_usage_milestone';
const USAGE_STORAGE_KEY = 'lilyzono.ga4.usage.v1';
const USAGE_MILESTONES = new Set([1, 5, 10, 25, 50, 100, 250, 500, 1000]);
const GA4_CONTEXT = Symbol.for('lilyzono.ga4.context');
const GA4_USAGE_STATE = Symbol.for('lilyzono.ga4.usage_state');

export type UsageAction =
  | 'translate'
  | 'cleanup'
  | 'detect_ocr'
  | 'typeset'
  | 'read'
  | 'edit'
  | 'export'
  | 'search';

export interface UsageDetails {
  page_count?: number;
  value?: number;
  surface?: string;
  provider?: string;
  source_language?: string;
  target_language?: string;
  format?: string;
}

export interface UsageSummary {
  totalUses: number;
  sessionUses: number;
  pagesProcessed: number;
  sessionPages: number;
  activeDays: number;
  lastActiveDay: string;
  byAction: Record<string, number>;
}

interface UsageState extends UsageSummary {}

interface GaPageContext {
  page_location?: string;
  page_referrer?: string;
  page_title?: string;
}

const APP_SCREENS = {
  library: { path: '/', title: 'Lilyzono – Thư viện' },
  reader: { path: '/reader', title: 'Lilyzono – Đọc truyện' },
  studio: { path: '/studio', title: 'Lilyzono – Studio' },
} as const;

function analyticsLocation(value: unknown): string | undefined {
  return typeof value === 'string' ? value.split(/[?#]/, 1)[0] : undefined;
}

function trackButtonClick(event: MouseEvent): void {
  if (!event.isTrusted) return;
  const target = event.target as { closest?: (selector: string) => Element | null } | null;
  const button = target?.closest?.('[data-ga-button]') as HTMLElement | null | undefined;
  if (!button || button.matches(':disabled, [aria-disabled="true"]')) return;
  if (event.type === 'auxclick' && (event.button !== 1 || !button.matches('a[href]'))) return;
  const name = button.dataset.gaButton;
  if (/^[a-z][a-z0-9_]{0,23}$/.test(name ?? '')) trackEvent(BUTTON_PREFIX + name);
}

function initialize(): GaPageContext {
  const location = analyticsLocation(window.location.href);
  const referrer = analyticsLocation(document.referrer);
  if (window.location.search && location) {
    // Keep the editor's hash routing while stripping unused query data before GA4 reads the URL.
    try {
      window.history.replaceState(window.history.state, '', location + window.location.hash);
    } catch {}
  }
  const context: GaPageContext = {
    ...(location ? { page_location: location } : {}),
    ...(referrer ? { page_referrer: referrer } : {}),
  };
  window.dataLayer ??= [];
  window.gtag ??= function () {
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer!.push(arguments);
  };
  // Set this before tag initialization so destination settings cannot emit an extra landing view.
  const manualPageViews = Boolean(document.body?.dataset?.appMode);
  if (manualPageViews) window.gtag('set', 'send_page_view', false);
  window.gtag('js', new Date());
  window.gtag('set', context);
  window.gtag('config', GA_MEASUREMENT_ID, {
    anonymize_ip: true,
    ...context,
    ...(manualPageViews ? { send_page_view: false } : {}),
  });
  document.addEventListener('click', trackButtonClick, true);
  document.addEventListener('auxclick', trackButtonClick, true);
  if (document.head) {
    const tag = document.createElement('script');
    tag.src = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
    tag.async = true;
    tag.referrerPolicy = 'no-referrer';
    document.head.append(tag);
  }
  return context;
}

const gaWindow = window as unknown as Record<symbol, GaPageContext | undefined>;
const pageContext: GaPageContext = (gaWindow[GA4_CONTEXT] ??= initialize());

export function trackEvent(name: string, params: Record<string, unknown> = {}): void {
  if (typeof window.gtag === 'function') {
    window.gtag('event', name, { ...params, ...pageContext, transport_type: 'beacon' });
  }
}

export function trackAppScreen(screen: keyof typeof APP_SCREENS): void {
  const { path, title } = APP_SCREENS[screen];
  if (pageContext.page_title === title) return;
  const previousLocation = pageContext.page_location;
  const origin = previousLocation?.match(/^https?:\/\/[^/]+/)?.[0];
  if (pageContext.page_title && previousLocation) pageContext.page_referrer = previousLocation;
  if (origin) pageContext.page_location = origin + path;
  pageContext.page_title = title;
  window.gtag?.('set', { ...pageContext });
  trackEvent('page_view');
}

export function trackFeatureUse(feature: string): void {
  if (typeof feature !== 'string' || !/^[a-z][a-z0-9_]{0,22}$/.test(feature)) return;
  trackEvent(FEATURE_PREFIX + feature);
}

export function createFeatureRun(): (feature: string) => void {
  const used = new Set<string>();
  return feature => {
    if (used.has(feature)) return;
    used.add(feature);
    trackFeatureUse(feature);
  };
}

export function trackGoogleTranslation(
  data: { ocr_used?: boolean; translation_used?: boolean; translated: number; unreadable?: number },
  surface: string,
  targetLanguage: string,
): void {
  // Older backends only expose the counts of translated and unreadable regions.
  if (data.ocr_used ?? data.translated + (data.unreadable ?? 0) > 0) {
    trackEvent('lilyzono_ocr', { surface, provider: 'manga_ocr', mode: 'google_translate' });
  }
  if (data.translation_used ?? data.translated > 0) {
    trackEvent('lilyzono_translation', {
      surface,
      provider: 'google_translate',
      target_language: targetLanguage,
    });
  }
}

export function trackDownload(
  downloadType: string,
  contentFormat: string,
  details: Record<string, unknown> = {},
): void {
  const params = {
    download_type: downloadType,
    content_format: contentFormat,
    file_extension: downloadType === 'editor_page' ? contentFormat : 'zip',
    ...details,
  };
  trackEvent('lilyzono_download', params);

  if (downloadType === 'editor_page') trackEvent('file_download', params);
  if (downloadType === 'editor_page' || downloadType === 'editor_batch') {
    trackEvent(`lilyzono_${contentFormat}_download`, params);
  }
}

function safeInt(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : 0;
}

function safeToken(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return /^[a-z0-9_-]{1,32}$/i.test(trimmed) ? trimmed : undefined;
}

function loadUsageState(): UsageState {
  const fresh: UsageState = {
    totalUses: 0,
    sessionUses: 0,
    pagesProcessed: 0,
    sessionPages: 0,
    activeDays: 0,
    lastActiveDay: '',
    byAction: {},
  };
  try {
    const raw = globalThis.localStorage?.getItem(USAGE_STORAGE_KEY);
    if (!raw) return fresh;
    const parsed = JSON.parse(raw) as Partial<UsageSummary> | null;
    if (!parsed || typeof parsed !== 'object') return fresh;
    const byAction: Record<string, number> = {};
    if (parsed.byAction && typeof parsed.byAction === 'object') {
      for (const [k, v] of Object.entries(parsed.byAction)) {
        if (/^[a-z][a-z0-9_]{0,20}$/.test(k)) {
          const count = safeInt(v);
          if (count > 0) byAction[k] = count;
        }
      }
    }
    return {
      totalUses: safeInt(parsed.totalUses),
      sessionUses: 0,
      pagesProcessed: safeInt(parsed.pagesProcessed),
      sessionPages: 0,
      activeDays: safeInt(parsed.activeDays),
      lastActiveDay: typeof parsed.lastActiveDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.lastActiveDay)
        ? parsed.lastActiveDay
        : '',
      byAction,
    };
  } catch {
    return fresh;
  }
}

function saveUsageState(state: UsageState): void {
  try {
    globalThis.localStorage?.setItem(
      USAGE_STORAGE_KEY,
      JSON.stringify({
        totalUses: state.totalUses,
        pagesProcessed: state.pagesProcessed,
        activeDays: state.activeDays,
        lastActiveDay: state.lastActiveDay,
        byAction: state.byAction,
      }),
    );
  } catch {}
}

function usageState(): UsageState {
  const holder = gaWindow as unknown as Record<symbol, UsageState | undefined>;
  return (holder[GA4_USAGE_STATE] ??= loadUsageState());
}

export function getUsageSummary(): UsageSummary {
  const state = usageState();
  return {
    ...state,
    byAction: { ...state.byAction },
  };
}

export function trackUsage(action: UsageAction | (string & {}), details?: UsageDetails): UsageSummary | null {
  if (typeof action !== 'string' || !/^[a-z][a-z0-9_]{0,20}$/.test(action)) return null;
  const state = usageState();
  const day = new Date().toISOString().slice(0, 10);
  if (day !== state.lastActiveDay) {
    state.activeDays += 1;
    state.lastActiveDay = day;
  }
  const rawPages = details?.page_count;
  const pageCount = rawPages === undefined ? 1 : Math.max(0, Math.min(10_000, safeInt(rawPages)));
  const isFirstUse = state.totalUses === 0;
  state.totalUses += 1;
  state.sessionUses += 1;
  state.byAction[action] = (state.byAction[action] ?? 0) + 1;
  state.pagesProcessed += pageCount;
  state.sessionPages += pageCount;
  saveUsageState(state);

  const value =
    details?.value !== undefined
      ? Math.max(1, Math.min(10_000, Math.trunc(Number(details.value) || 1)))
      : Math.max(1, pageCount);

  const surface = safeToken(details?.surface);
  const provider = safeToken(details?.provider);
  const sourceLang = safeToken(details?.source_language);
  const targetLang = safeToken(details?.target_language);
  const format = safeToken(details?.format);

  const payload: Record<string, unknown> = {
    usage_action: action,
    page_count: pageCount,
    value,
    session_uses: state.sessionUses,
    total_uses: state.totalUses,
    total_pages: state.pagesProcessed,
    active_days: state.activeDays,
    is_first_use: isFirstUse,
    ...(surface ? { surface } : {}),
    ...(provider ? { provider } : {}),
    ...(sourceLang ? { source_language: sourceLang } : {}),
    ...(targetLang ? { target_language: targetLang } : {}),
    ...(format ? { format } : {}),
  };

  trackEvent(USAGE_EVENT, payload);
  trackEvent(USAGE_PREFIX + action, payload);

  if (USAGE_MILESTONES.has(state.totalUses)) {
    trackEvent(USAGE_MILESTONE_EVENT, {
      milestone: state.totalUses,
      usage_action: action,
      total_pages: state.pagesProcessed,
      active_days: state.activeDays,
    });
  }

  return getUsageSummary();
}
