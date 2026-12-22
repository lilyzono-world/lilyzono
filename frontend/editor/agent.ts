import { getUiLanguage, onUiLanguageChange, t, tf } from '../i18n.js';
import { byId, maybeById } from '../types/dom.js';
import {
  agentCommand, externalModels, isAgentProvider, isConnectedProvider, parseAgentCommand, readAgentChoice,
  requestAgentCancel, requestAgentChat, requestAgentConnection, requestAgentLimits, requestAgentProgress,
  requireAgentLocalTranslator, saveAgentChoice, type AgentLimits, type AgentMessage,
  type AgentPlan, type AgentProvider, type AgentWindow, type Connection, type ConnectOperation,
} from './agent-commands.js';
import { engineInstallSpeech, engineSpeech, type EngineSpeech } from '../translation/native-engine.js';
import { lilyDive } from './lily-dive.js';
import { onStudioProcessingChange, setProcessing, uploadTypeset } from './form.js';
import { requestStopProcessing, runEditorProcess } from './process.js';
import { editorState } from './state.js';
import { listen, Microphone, readAloud, stopReading } from './voice.js';

const names = { codex: 'ChatGPT (Codex)', ollama: 'Ollama', lmstudio: 'LM Studio', gemini: 'Gemini CLI', claude: 'Claude Code' };
const views = ['connect', 'models', 'chat', 'usage'] as const;
type View = typeof views[number];
const emptyConnection = (): Connection => ({ state: 'ready', models: [] });
const errors: Record<string, string> = {
  invalid: 'Tin nhắn hoặc phản hồi Agent không hợp lệ.',
  command: 'Không nhận ra lệnh. Hãy dùng một trong các mẫu trong hội thoại.',
  missing: 'Không tìm thấy {agent} tại vị trí cài đặt được hỗ trợ.',
  offline: 'Không kết nối được {agent}. Hãy mở {agent}, bật máy chủ trên máy rồi thử lại.',
  login: 'Hãy kiểm tra đăng nhập trong Connect.',
  busy: 'Studio hoặc CLI đang bận.',
  timeout: 'Đã hết thời gian chờ.',
  failed: 'Không thực hiện được yêu cầu. Kiểm tra phiên đăng nhập, model và phiên bản CLI.',
  translator: 'Chọn bộ dịch trên máy (JVR, Index hoặc Hy-MT3) trong Cấu hình.',
  pages: 'Chưa có trang để xử lý hoặc xuất.',
  changed: 'Các trang đang mở đã thay đổi. Hãy gửi lại yêu cầu.',
  stuck: 'LilyDive lặp lại một bước mà không có gì thay đổi nên đã dừng.',
  steps: 'LilyDive đã làm 40 bước mà chưa xong nên đã dừng. Hãy chia nhỏ yêu cầu.',
  microphone: 'Không dùng được micro. Kiểm tra micro và quyền dùng micro trong Windows, rồi thử lại.',
  speech: 'Phần giọng nói gặp lỗi. Hãy thử lại hoặc gõ yêu cầu.',
  download: 'Không tải được phần giọng nói. Kiểm tra mạng và dung lượng đĩa rồi thử lại.',
};
const READ_KEY = 'lilyzono.agent.read';

type Job = { controller: AbortController; kind: 'chat' | 'usage' | 'connect' | 'listen'; enough?: AbortController; operation?: ConnectOperation; percent?: number };
type Note = { key: string; text: string; error?: boolean };

export function setupStudioAgent(): void {
  const panel = maybeById('dock-agent-panel');
  if (!panel) return;
  const provider = byId<HTMLSelectElement>('agent-provider');
  const model = byId<HTMLSelectElement>('agent-model');
  const modelField = byId('agent-model-field');
  const cliNotice = byId('agent-cli-notice');
  const command = byId<HTMLTextAreaElement>('agent-command');
  const run = byId<HTMLButtonElement>('agent-run');
  const stop = byId<HTMLButtonElement>('agent-stop');
  const dive = byId<HTMLButtonElement>('agent-dive');
  const diveInfo = byId('agent-dive-info');
  const clear = byId<HTMLButtonElement>('agent-clear');
  const voice = byId<HTMLButtonElement>('agent-voice');
  const voiceInfo = byId('agent-voice-info');
  const read = byId<HTMLInputElement>('agent-read');
  const readField = byId('agent-read-field');
  const readLabel = byId('agent-read-label');
  const readLicense = byId('agent-read-license');
  const status = byId('agent-status');
  const chat = byId('agent-chat');
  const examples = byId('agent-examples');
  const sections = views.map(id => ({ id, tab: byId<HTMLButtonElement>(`agent-tab-${id}`), content: byId(`agent-view-${id}`) }));
  const primary = byId<HTMLButtonElement>('agent-connect-primary');
  const install = byId<HTMLButtonElement>('agent-connect-install');
  const check = byId<HTMLButtonElement>('agent-connect-check');
  const logout = byId<HTMLButtonElement>('agent-connect-logout');
  const cancel = byId<HTMLButtonElement>('agent-connect-cancel');
  const modelRefresh = byId<HTMLButtonElement>('agent-model-refresh');
  const openChat = byId<HTMLButtonElement>('agent-start-chat');
  const connectState = byId('agent-connection-state');
  const connectInfo = byId('agent-connect-info');
  const installInfo = byId('agent-install-info');
  const modelNote = byId('agent-model-note');
  const activeModel = byId('agent-active-model');
  const usageWindows = byId('agent-usage-windows');
  const refresh = byId<HTMLButtonElement>('agent-usage-refresh');
  const usageNote = byId('agent-usage-note');
  const windows = (['five', 'week'] as const).map(id => ({
    meter: byId<HTMLMeterElement>(`agent-usage-${id}-meter`),
    value: byId(`agent-usage-${id}-value`), reset: byId(`agent-usage-${id}-reset`),
  }));
  const desktop = document.documentElement.dataset.shell === 'desktop' &&
    (globalThis as { __lilyzonoAgent?: boolean }).__lilyzonoAgent === true;
  for (const option of provider.options) if (isAgentProvider(option.value)) option.disabled = !desktop;
  const remembered = desktop ? readAgentChoice() : null;
  provider.value = desktop ? remembered?.provider ?? 'codex' : 'local';
  const choices: Partial<Record<AgentProvider, string>> = {};
  if (remembered?.model) choices[remembered.provider] = remembered.model;
  let reconnect = remembered?.connected === true;
  let currentView: View = desktop ? 'connect' : 'chat';
  let connection = emptyConnection();
  let checked = false;
  const entries: AgentMessage[] = [];
  const history: AgentMessage[] = [];
  let job: Job | undefined;
  let processingPages = false;
  let note: Note | undefined;
  let limits: AgentLimits | null = null;
  let usageError = false;
  let speech: EngineSpeech | undefined;
  let speechTimer: number | undefined;
  read.checked = localStorage.getItem(READ_KEY) === '1';
  let reading = false;
  let expiryTimer: number | undefined;

  const selected = (): AgentProvider | null => desktop && isAgentProvider(provider.value) ? provider.value : null;

  function availableModels() {
    const current = selected();
    if (!current) return [];
    if (isConnectedProvider(current)) return connection.state === 'connected' ? connection.models : [];
    return externalModels[current].map(id => ({ id, name: id === 'default' ? t('agent.defaultModel', 'Mặc định CLI') : id }));
  }

  function selectedModel() {
    const current = selected();
    return current ? availableModels().find(item => item.id === choices[current]) : undefined;
  }

  function renderModels() {
    const current = selected();
    const available = availableModels();
    modelField.hidden = !available.length;
    model.replaceChildren(...available.map(item => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.name;
      return option;
    }));
    // Without a connection there is no list yet; keep the remembered model for it.
    if (!current || !available.length) return;
    const old = choices[current];
    choices[current] = old && available.some(item => item.id === old) ? old : available[0]?.id;
    model.value = choices[current] ?? '';
  }

  function remember() {
    const current = selected();
    saveAgentChoice(current && { provider: current, model: choices[current] ?? '', connected: connection.state === 'connected' });
  }

  function renderUsage() {
    const current = selected();
    usageWindows.hidden = !(current === 'codex' || current === 'claude');
    refresh.hidden = current !== 'codex' || connection.state !== 'connected';
    refresh.disabled = !!job || editorState.processing;
    const now = Date.now();
    const locale = getUiLanguage() === 'vi' ? 'vi-VN' : 'en';
    let expiry = Infinity;
    const display = (item: AgentWindow | null | undefined, index: number) => {
      const { meter, value, reset } = windows[index];
      const deadline = item?.resetsAt ? item.resetsAt * 1000 : null;
      if (!item || (deadline !== null && deadline <= now)) {
        meter.hidden = reset.hidden = true;
        reset.textContent = '';
        value.textContent = t('agent.noUsage', 'Không có dữ liệu');
        return false;
      }
      const left = 100 - item.usedPercent;
      meter.hidden = false;
      meter.value = left;
      value.textContent = tf('agent.remaining', 'Còn {percent}%', { percent: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(left) });
      reset.hidden = deadline === null;
      reset.textContent = deadline === null ? '' : tf('agent.resetAt', 'Đặt lại: {time}', {
        time: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(deadline),
      });
      if (deadline !== null) expiry = Math.min(expiry, deadline);
      return true;
    };
    const five = display(limits?.fiveHour, 0);
    const week = display(limits?.weekly, 1);
    if (expiryTimer !== undefined) window.clearTimeout(expiryTimer);
    expiryTimer = Number.isFinite(expiry) ? window.setTimeout(renderUsage, Math.min(2_147_483_647, Math.max(1, expiry - now))) : undefined;
    usageNote.textContent = current === 'codex'
      ? job?.kind === 'usage' ? t('agent.usageLoading', 'Đang đọc hạn mức…')
        : usageError ? t('agent.usageFailed', 'Không đọc được hạn mức. Kiểm tra đăng nhập rồi thử lại.')
          : connection.state === 'connected' ? t('agent.codexUsage', 'Hạn mức tài khoản ChatGPT; không riêng model đang chọn.')
            : t('agent.usageConnect', 'Đăng nhập ChatGPT trong Connect để xem hạn mức.')
      : current === 'claude' ? five && week ? '' : t('agent.claudeUsage', 'Dữ liệu cập nhật khi CLI trả về sau tin nhắn. Xem thêm /usage trong Claude Code.')
        : current === 'gemini' ? t('agent.geminiUsage', 'Gemini CLI không báo hai chu kỳ này. Xem hạn mức của bạn bằng /stats trong CLI.')
          : t('agent.localUsage', 'Chế độ này không có hạn mức tài khoản 5 giờ hoặc tuần.');
  }

  function renderVoice(current: AgentProvider | null, unavailable: boolean) {
    voice.hidden = voiceInfo.hidden = readField.hidden = !current || !speech;
    readLicense.hidden = voice.hidden || (speech?.say.state !== 'absent' && speech?.say.state !== 'failed');
    if (!speech) return;
    const megabytes = (bytes: number) => Math.round(bytes / 1e6);
    const percent = (part: EngineSpeech['listen']) => Math.floor((part.done ?? 0) / part.bytes * 100);
    const { listen: ear, say } = speech;
    const listening = job?.kind === 'listen';
    voice.disabled = ear.state === 'downloading' || (listening ? !!job?.enough?.signal.aborted : ear.state === 'ready' && unavailable);
    voice.textContent = listening ? t('voice.done', 'Nói xong')
      : ear.state === 'ready' ? t('voice.start', 'Nói với LilyDive')
        : ear.state === 'downloading' ? tf('voice.downloading', 'Đang tải phần nghe… {percent}%', { percent: percent(ear) })
          : tf('voice.download', 'Tải phần nghe giọng nói ({size} MB)', { size: megabytes(ear.bytes) });
    const reads = t('voice.read', 'Đọc to câu trả lời');
    readLabel.textContent = say.state === 'ready' ? reads
      : say.state === 'downloading' ? tf('voice.readDownloading', '{label} (đang tải… {percent}%)', { label: reads, percent: percent(say) })
        : tf('voice.readDownload', '{label} (tải {size} MB)', { label: reads, size: megabytes(say.bytes) });
  }

  function render() {
    const current = selected();
    const busy = !!job || editorState.processing;
    const dynamic = current !== null && isConnectedProvider(current);
    const chosen = selectedModel();
    const canChat = !current || !!chosen;
    for (const section of sections) {
      const active = section.id === currentView;
      section.tab.setAttribute('aria-selected', String(active));
      section.tab.tabIndex = active ? 0 : -1;
      section.content.hidden = !active;
    }
    const codex = current === 'codex';
    const linked = connection.state === 'connected';
    primary.hidden = !dynamic || (codex && (linked || connection.state === 'missing'));
    primary.textContent = codex ? t('agent.signIn', 'Đăng nhập ChatGPT') : t('agent.connectLocal', 'Kết nối');
    check.hidden = !codex;
    logout.hidden = !codex || !linked;
    install.hidden = installInfo.hidden = !codex || connection.state !== 'missing';
    const waiting = job?.kind === 'connect' && (job.operation === 'login' || job.operation === 'install');
    cancel.hidden = !waiting;
    cancel.disabled = !waiting || job?.controller.signal.aborted === true;
    modelRefresh.hidden = !dynamic || !linked;
    connectInfo.textContent = codex ? t('agent.chatgptInfo', 'Đăng nhập trên trình duyệt. Phiên của Lilyzono lưu riêng, tách khỏi Codex CLI trên máy.')
      : current === 'ollama' ? t('agent.ollamaInfo', 'Mở Ollama trên máy và tải ít nhất một model, rồi bấm Kết nối.')
        : current === 'lmstudio' ? t('agent.lmstudioInfo', 'Mở Local Server trong LM Studio và tải một model, rồi bấm Kết nối.')
          : current === 'gemini' ? t('agent.geminiNotice', 'Gemini dùng đăng nhập và thanh toán của CLI. Để không dùng API key, chọn Login with Google trong /auth.')
            : current === 'claude' ? t('agent.claudeInfo', 'Tùy chọn CLI riêng. Thiết lập trong Claude Code trước; Lilyzono không đăng nhập hoặc xác minh phiên từ Connect.')
              : t('agent.builtInInfo', 'Lệnh có sẵn chạy trong Studio, không cần tài khoản.');
    connectState.textContent = job?.kind === 'connect'
      ? job.operation === 'login' ? t('agent.signInWait', 'Hoàn tất đăng nhập trong trình duyệt…')
        : job.operation === 'install' ? job.percent === 100 ? t('agent.installUnpack', 'Đang giải nén thành phần Codex…')
          : tf('agent.installWait', 'Đang tải thành phần Codex… {percent}%', { percent: job.percent ?? 0 }) : t('agent.connectWait', 'Đang kiểm tra kết nối…')
      : !dynamic ? '' : linked ? t('agent.connected', 'Đã kết nối')
        : codex && connection.state === 'missing' ? t('agent.runtimeMissing', 'Chưa có thành phần Codex.')
          : checked && codex ? t('agent.signInReady', 'Có thể đăng nhập ChatGPT.') : t('agent.notConnected', 'Chưa kết nối');
    modelNote.textContent = dynamic && !linked ? t('agent.chooseConnect', 'Hãy kết nối nhà cung cấp trong Connect.')
      : dynamic && !chosen ? t('agent.modelsEmpty', 'Nhà cung cấp chưa trả về model nào.') : '';
    activeModel.hidden = !chosen;
    activeModel.textContent = chosen ? tf('agent.usingModel', 'Model: {model}', { model: chosen.name }) : '';
    cliNotice.hidden = !current;
    cliNotice.textContent = !canChat ? t('agent.chatNeedsModel', 'Kết nối và chọn model trước khi gửi.')
      : t('agent.chatNotice', 'Model nhận tin nhắn và ngữ cảnh gần đây, không nhận ảnh. Không gửi thông tin bí mật.');
    for (const control of [provider, model, primary, install, check, logout, modelRefresh]) control.disabled = busy;
    run.disabled = busy || !canChat;
    dive.hidden = diveInfo.hidden = !current;
    dive.disabled = busy || !canChat;
    renderVoice(current, busy || !canChat);
    openChat.disabled = busy || !canChat;
    command.disabled = job?.kind === 'chat' || job?.kind === 'listen' || !canChat;
    stop.disabled = job || !reading ? !job || (job.kind !== 'chat' && job.kind !== 'listen') || job.controller.signal.aborted : false;
    clear.disabled = busy || (!entries.length && !command.value);
    examples.textContent = current ? t('agent.examples', 'Thử hỏi “Studio xuất ảnh thế nào?” hoặc nhắn “Quét thoại trên các trang đang mở.”')
      : t('agent.localExamples', 'Lệnh có sẵn: Dịch tất cả · Quét thoại · Xóa chữ · Xuất PNG ZIP');
    examples.hidden = entries.length > 0;
    status.textContent = note ? tf(note.key, note.text, { agent: current ? names[current] : '' }) : '';
    status.classList.toggle('error', Boolean(note?.error));
    renderUsage();
  }

  function report(key: string, text: string) {
    note = { key: `dyn.agent.${key}`, text };
    render();
  }
  function fail(error: unknown) {
    const known = error instanceof Error && Object.hasOwn(errors, error.message) ? error.message : 'failed';
    // Ollama and LM Studio are services: missing means that nothing answers.
    const code = known === 'missing' && ['ollama', 'lmstudio'].includes(provider.value) ? 'offline' : known;
    if (code === 'login' || code === 'missing') limits = null;
    note = { key: `dyn.agent.error.${code}`, text: errors[code], error: true };
    render();
  }
  function append(message: AgentMessage) {
    entries.push(message);
    const row = document.createElement('div');
    row.className = `studio-agent-message studio-agent-message-${message.role}`;
    const role = document.createElement('strong');
    if (message.role === 'user') role.dataset.i18n = 'agent.you';
    role.textContent = message.role === 'user' ? t('agent.you', 'Bạn') : 'Agent';
    const text = document.createElement('p');
    text.textContent = message.text;
    row.append(role, text);
    chat.append(row);
    if (entries.length > 40) { entries.shift(); chat.children[1]?.remove(); }
    examples.hidden = true;
    chat.scrollTop = chat.scrollHeight;
  }
  function resetChat() {
    entries.length = history.length = 0;
    chat.replaceChildren(examples);
    command.value = '';
    note = undefined;
    render();
  }

  async function execute(action: Exclude<AgentPlan, { action: 'reply' }>['action'], signal: AbortSignal): Promise<Note> {
    signal.throwIfAborted();
    if (editorState.processing) throw new Error('busy');
    if (action === 'translate') requireAgentLocalTranslator(editorState.translationMode);
    if (action === 'export') {
      if (!uploadTypeset.completed) throw new Error('pages');
      setProcessing(true);
      try {
        report('packing', 'Đang đóng gói PNG ZIP…');
        await uploadTypeset.downloadPages('png', () => signal.throwIfAborted());
        signal.throwIfAborted();
        return { key: 'dyn.agent.requested', text: 'Đã gửi yêu cầu tải PNG ZIP.' };
      } finally { setProcessing(false); }
    }
    if (!editorState.files.length) throw new Error('pages');
    processingPages = true;
    try {
      report('working', 'Đang xử lý các trang đang mở…');
      await runEditorProcess({ stage: action === 'translate' ? 'full' : action });
      signal.throwIfAborted();
      if (maybeById('status-banner')?.classList.contains('error')) throw new Error('failed');
      return { key: 'dyn.agent.done', text: 'Đã xử lý các trang đang mở.' };
    } finally { processingPages = false; }
  }

  /** Keeps the state of the speech models up to date while the panel is open. */
  async function refreshSpeech() {
    window.clearTimeout(speechTimer);
    if (!desktop || panel?.hidden) return;
    const before = speech;
    speech = await engineSpeech().catch(() => undefined) ?? speech;
    for (const part of ['listen', 'say'] as const) {
      if (before?.[part].state === 'downloading' && speech?.[part].state === 'failed') { if (part === 'say') setRead(false); fail(new Error('download')); }
    }
    render();
    const waiting = !speech || speech.listen.state === 'downloading' || speech.say.state === 'downloading';
    if (waiting) speechTimer = window.setTimeout(() => void refreshSpeech(), 1000);
  }
  function setRead(on: boolean) {
    read.checked = on;
    localStorage.setItem(READ_KEY, on ? '1' : '0');
  }
  async function installSpeech(part: keyof EngineSpeech) {
    note = undefined;
    try { speech = await engineInstallSpeech(part); } catch { if (part === 'say') setRead(false); fail(new Error('download')); }
    void refreshSpeech();
  }

  function answer(reply: AgentMessage) {
    append(reply);
    if (!read.checked || speech?.say.state !== 'ready') return;
    reading = true;
    readAloud(reply.text).catch(() => fail(new Error('speech'))).finally(() => { reading = false; render(); });
  }

  /** Listens to a request and gives it to LilyDive. Pressed again, it ends the recording. */
  async function talk() {
    if (job?.kind === 'listen') { job.enough?.abort(); render(); return; }
    if (speech && speech.listen.state !== 'ready') { await installSpeech('listen'); return; }
    if (!speech || job || editorState.processing || !selectedModel()) return;
    stopReading();
    const controller = new AbortController();
    const enough = new AbortController();
    job = { controller, enough, kind: 'listen' };
    report('listening', 'Đang nghe… Hãy nói việc bạn muốn LilyDive làm.');
    let text: string | null = null;
    let microphone: Microphone | undefined;
    try {
      microphone = await Microphone.open(controller.signal);
      text = await listen(microphone, {
        signal: controller.signal, enough: enough.signal,
        ended: () => { enough.abort(); report('recognizing', 'Đang nhận ra lời nói…'); },
      });
      if (text === null) report('silent', 'Không nghe thấy tiếng nói. Kiểm tra micro rồi thử lại.');
    } catch (error) {
      if (controller.signal.aborted) report('cancelled', 'Đã hủy.');
      else fail(new Error(error instanceof Error && error.message === 'microphone' ? 'microphone' : 'speech'));
      // The graphics card may have failed, which takes another model.
      void refreshSpeech();
    } finally { job = undefined; render(); }
    try {
      if (text === null || !microphone) return;
      if (editorState.processing || !selectedModel()) {
        // Kept for when Studio is free, unless the user has written something meanwhile.
        command.value ||= text;
        fail(new Error('busy'));
        return;
      }
      // It stays on while LilyDive works, so that the user can go on speaking.
      await send(true, { text, microphone });
    } finally { microphone?.close(); }
  }

  /** Sends the message to the chat, or gives it to LilyDive to carry out in Studio. */
  async function send(byDive = false, spoken?: { text: string; microphone: Microphone }) {
    if (job || editorState.processing) return;
    const current = selected();
    const chosen = selectedModel();
    if (current ? !chosen : byDive || provider.value !== 'local') return;
    let message: AgentMessage;
    try { message = { role: 'user', text: agentCommand(spoken?.text ?? command.value) }; }
    catch (error) { fail(error); return; }
    const controller = new AbortController();
    const { signal } = controller;
    const files = [...editorState.files];
    stopReading();
    const currentModel = chosen?.id ?? '';
    job = { controller, kind: 'chat' };
    if (!spoken) command.value = '';
    append(message);
    report('planning', 'Đang chờ Agent…');
    try {
      if (current && byDive) {
        const reply: AgentMessage = { role: 'assistant', text: await lilyDive(current, currentModel, message.text, controller, {
          listens: speech?.listen.state === 'ready', reads: read.checked && speech?.say.state === 'ready', microphone: spoken?.microphone,
        }) };
        answer(reply);
        history.push(message, reply);
        if (history.length > 6) history.splice(0, history.length - 6);
        note = undefined;
        return;
      }
      const response = current ? await requestAgentChat(current, currentModel, message.text, history, signal)
        : { plan: parseAgentCommand(message.text), limits: null };
      signal.throwIfAborted();
      if (selected() !== current || (current && selectedModel()?.id !== currentModel)) return;
      if (current === 'claude') limits = response.limits;
      let text: string;
      if (response.plan.action === 'reply') text = response.plan.text;
      else {
        if (editorState.files.length !== files.length || editorState.files.some((file, index) => file !== files[index])) throw new Error('changed');
        const outcome = await execute(response.plan.action, signal);
        signal.throwIfAborted();
        text = t(outcome.key, outcome.text);
      }
      const reply: AgentMessage = { role: 'assistant', text };
      answer(reply);
      if (current) {
        history.push(message, reply);
        if (history.length > 6) history.splice(0, history.length - 6);
      }
      note = undefined;
    } catch (error) {
      if (!signal.aborted) {
        if (current && isConnectedProvider(current) && error instanceof Error && ['login', 'missing'].includes(error.message)) {
          connection = { state: current === 'codex' && error.message === 'missing' ? 'missing' : 'ready', models: [] };
          currentView = 'connect';
          renderModels();
        }
        fail(error);
      }
    } finally {
      if (signal.aborted) {
        if (current) await requestAgentCancel().catch(() => undefined);
        report('stopped', 'Đã dừng Agent.');
      }
      job = undefined;
      render();
      if (panel && !panel.hidden) command.focus();
    }
  }

  async function refreshUsage() {
    if (selected() !== 'codex' || connection.state !== 'connected' || currentView !== 'usage' || job || editorState.processing) return;
    const controller = new AbortController();
    job = { controller, kind: 'usage' };
    usageError = false;
    limits = null;
    render();
    try {
      const result = await requestAgentLimits(controller.signal);
      controller.signal.throwIfAborted();
      if (selected() === 'codex') limits = result;
    } catch {
      usageError = !controller.signal.aborted;
    } finally { job = undefined; render(); }
  }

  // Wherever the user is, as the button they pressed may have lost the focus.
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || (job?.kind !== 'listen' && !reading)) return;
    event.stopPropagation();
    stopReading();
    if (job?.kind === 'listen') job.controller.abort();
  }, { capture: true });
  panel.addEventListener('keydown', event => {
    if (event.target === command || event.target === provider || event.target === model) event.stopPropagation();
    if (event.target === command && event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      void send();
    }
  });
  /** Show how far the download is until the install ends. */
  async function followInstall(active: Job) {
    while (job === active && active.operation === 'install' && !active.controller.signal.aborted) {
      const percent = await requestAgentProgress(active.controller.signal).catch(() => null);
      if (percent !== null && percent !== active.percent) { active.percent = percent; render(); }
      await new Promise<void>(resolve => { window.setTimeout(resolve, 1000); });
    }
  }

  async function connect(operation: ConnectOperation, signIn = false, next: View = 'models') {
    const current = selected();
    if (job || editorState.processing || !current || !isConnectedProvider(current)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const active: Job = { controller, kind: 'connect', operation };
    job = active;
    reconnect = false;
    note = undefined;
    limits = null;
    usageError = false;
    render();
    if (operation === 'install') void followInstall(active);
    try {
      const invoke = (step: ConnectOperation) => {
        active.operation = step;
        render();
        return requestAgentConnection(current, step, signal);
      };
      const oldModel = selectedModel()?.id;
      let result = await invoke(operation);
      if (signIn && result.state === 'ready') result = await invoke('login');
      if ((operation === 'status' || operation === 'login') && result.state === 'connected' && !result.models.length) result = await invoke('models');
      signal.throwIfAborted();
      if (selected() !== current) return;
      checked = true;
      connection = result;
      renderModels();
      if (operation === 'logout' || oldModel !== selectedModel()?.id) resetChat();
      if (operation !== 'logout' && connection.state === 'connected') currentView = selectedModel() ? next : 'models';
      remember();
    } catch (error) {
      if (!signal.aborted) {
        if (operation !== 'logout') {
          connection = emptyConnection();
          currentView = 'connect';
          renderModels();
          resetChat();
        }
        fail(error);
      }
    } finally {
      if (signal.aborted) {
        await requestAgentCancel().catch(() => undefined);
        report('cancelled', 'Đã hủy.');
      }
      if (job === active) job = undefined;
      render();
    }
  }

  /** Pick up last time's connection when the Agent is first opened. Never starts a sign-in. */
  function resume() {
    const current = selected();
    if (reconnect && current && isConnectedProvider(current)) void connect(current === 'codex' ? 'status' : 'models', false, 'chat');
  }

  function show(view: View) {
    currentView = view;
    render();
    if (view === 'usage') void refreshUsage();
  }
  sections.forEach(({ id, tab }, index) => {
    tab.addEventListener('click', () => show(id));
    tab.addEventListener('keydown', event => {
      const next = event.key === 'ArrowRight' ? (index + 1) % views.length : event.key === 'ArrowLeft' ? (index + views.length - 1) % views.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? views.length - 1 : -1;
      if (next === -1) return;
      event.preventDefault();
      event.stopPropagation();
      show(views[next]);
      sections[next].tab.focus();
    });
  });
  provider.addEventListener('change', () => {
    job?.controller.abort();
    connection = emptyConnection(); checked = false;
    limits = null; usageError = false;
    currentView = selected() ? 'connect' : 'chat';
    reconnect = false;
    renderModels(); resetChat(); remember();
  });
  model.addEventListener('change', () => {
    const current = selected();
    if (!current || !availableModels().some(item => item.id === model.value)) return;
    job?.controller.abort();
    choices[current] = model.value;
    if (current === 'claude') limits = null;
    resetChat(); remember();
  });
  primary.addEventListener('click', () => void (selected() === 'codex' ? connect('status', true) : connect('models')));
  install.addEventListener('click', () => { if (selected() === 'codex' && connection.state === 'missing') void connect('install'); });
  check.addEventListener('click', () => void connect('status'));
  logout.addEventListener('click', () => { if (selected() === 'codex' && connection.state === 'connected') void connect('logout'); });
  cancel.addEventListener('click', () => {
    if (job?.kind !== 'connect') return;
    job.controller.abort();
    render();
  });
  // The arrow keys of the tab bar focus a tab without clicking it.
  const dockTab = byId('dock-agent');
  dockTab.addEventListener('click', resume);
  dockTab.addEventListener('focus', resume);
  // The tab opens the panel in a listener of its own.
  for (const type of ['click', 'focus']) dockTab.addEventListener(type, () => { window.setTimeout(() => void refreshSpeech()); });
  modelRefresh.addEventListener('click', () => void connect('models'));
  openChat.addEventListener('click', () => { show('chat'); command.focus(); });
  refresh.addEventListener('click', () => void refreshUsage());
  command.addEventListener('input', render);
  run.addEventListener('click', () => void send());
  dive.addEventListener('click', () => void send(true));
  voice.addEventListener('click', () => void talk());
  read.addEventListener('change', () => {
    setRead(read.checked);
    if (!read.checked) stopReading();
    else if (speech && speech.say.state !== 'ready') void installSpeech('say');
  });
  clear.addEventListener('click', () => { stopReading(); if (!job && !editorState.processing) resetChat(); });
  stop.addEventListener('click', () => {
    stopReading();
    if (!job || (job.kind !== 'chat' && job.kind !== 'listen') || job.controller.signal.aborted) return;
    job.controller.abort();
    if (processingPages) requestStopProcessing();
    report('stopping', 'Đang dừng Agent…');
  });
  onStudioProcessingChange(render);
  onUiLanguageChange(() => { renderModels(); render(); });
  renderModels();
  render();
}
