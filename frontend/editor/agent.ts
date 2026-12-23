import { getUiLanguage, onUiLanguageChange, t, tf } from '../i18n.js';
import { AgentError, chatGptProblems, endsSignIn, hasNativeAgent, saveChatGptModels } from '../translation/native-agent.js';
import { byId, maybeById } from '../types/dom.js';
import {
  agentCommand, externalModels, isAgentProvider, isConnectedProvider, parseAgentCommand, readAgentChoice,
  requestAgentCancel, requestAgentChat, requestAgentConnection, saveAgentChoice, type AgentLimits, type AgentMessage,
  type AgentPlan, type AgentProvider, type AgentWindow, type Connection, type ConnectOperation,
} from './agent-commands.js';
import { lilyDive } from './lily-dive.js';
import { onStudioProcessingChange, setProcessing, uploadTypeset } from './form.js';
import { translateWithChatGpt } from './model-picker.js';
import { chosenPages, openPage, requestStopProcessing, runEditorProcess } from './process.js';
import { editorState } from './state.js';

const names = { chatgpt: 'ChatGPT', ollama: 'Ollama', lmstudio: 'LM Studio', gemini: 'Gemini CLI', claude: 'Claude Code' };
const views = ['connect', 'models', 'chat', 'usage'] as const;
type View = typeof views[number];
/** What waits for the user in the browser. */
const signsIn = (operation?: ConnectOperation): boolean => operation === 'login' || operation === 'register' || operation === 'private';
const emptyConnection = (account: string | null = null): Connection => ({ state: 'ready', models: [], account });
const errors: Record<string, string> = {
  ...chatGptProblems,
  invalid: 'Tin nhắn hoặc phản hồi Agent không hợp lệ.',
  command: 'Không nhận ra lệnh. Hãy dùng một trong các mẫu trong hội thoại.',
  missing: 'Không tìm thấy {agent} tại vị trí cài đặt được hỗ trợ.',
  offline: 'Không kết nối được {agent}. Hãy mở {agent}, bật máy chủ trên máy rồi thử lại.',
  signin: 'Hãy kiểm tra đăng nhập trong Connect.',
  unrevoked: 'Đã đăng xuất trên máy này, nhưng ChatGPT chưa xác nhận. Bạn có thể ngắt kết nối Lilyzono trong cài đặt ChatGPT.',
  busy: 'Studio hoặc CLI đang bận.',
  timeout: 'Đã hết thời gian chờ.',
  consent: 'OpenAI chưa trả lời sau 5 phút. Nếu trang của OpenAI báo lỗi hoặc không cho cấp quyền, hãy bấm Đăng nhập bằng cửa sổ riêng tư và chỉ đăng nhập tài khoản cá nhân ở đó. Với tài khoản công ty, trường học, quản trị viên cho phép tại Global Admin Console → External access → All Open Source Software (OSS) → Use ChatGPT plan.',
  failed: 'Không thực hiện được yêu cầu. Kiểm tra phiên đăng nhập, model và phiên bản CLI.',
  studio: '{detail}',
  pages: 'Chưa có trang để xử lý hoặc xuất.',
  page: 'Không có trang mang số đó.',
  changed: 'Các trang đang mở đã thay đổi. Hãy gửi lại yêu cầu.',
  stuck: 'LilyDive lặp lại một bước mà không có gì thay đổi nên đã dừng.',
  steps: 'LilyDive đã làm 40 bước mà chưa xong nên đã dừng. Hãy chia nhỏ yêu cầu.',
  model: 'Việc này LilyDive cần một model đã kết nối. Hãy kết nối nhà cung cấp và chọn model.',
};

type Job = { controller: AbortController; kind: 'chat' | 'connect'; operation?: ConnectOperation };
type Note = { key: string; text: string; error?: boolean; vars?: Record<string, string> };

export function setupStudioAgent(): void {
  const panel = maybeById('dock-agent-panel');
  if (!panel) return;
  const provider = byId<HTMLSelectElement>('agent-provider');
  const model = byId<HTMLSelectElement>('agent-model');
  const modelField = byId('agent-model-field');
  const cliNotice = byId('agent-cli-notice');
  const chatConnect = byId<HTMLButtonElement>('agent-chat-connect');
  const command = byId<HTMLTextAreaElement>('agent-command');
  const run = byId<HTMLButtonElement>('agent-run');
  const stop = byId<HTMLButtonElement>('agent-stop');
  const dive = byId<HTMLButtonElement>('lily-dive-toggle');
  const diveInfo = byId('agent-dive-info');
  const clear = byId<HTMLButtonElement>('agent-clear');
  const status = byId('agent-status');
  const chat = byId('agent-chat');
  const examples = byId('agent-examples');
  const sections = views.map(id => ({ id, tab: byId<HTMLButtonElement>(`agent-tab-${id}`), content: byId(`agent-view-${id}`) }));
  const primary = byId<HTMLButtonElement>('agent-connect-primary');
  const other = byId<HTMLButtonElement>('agent-connect-other');
  const privately = byId<HTMLButtonElement>('agent-connect-private');
  const logout = byId<HTMLButtonElement>('agent-connect-logout');
  const cancel = byId<HTMLButtonElement>('agent-connect-cancel');
  const modelRefresh = byId<HTMLButtonElement>('agent-model-refresh');
  const openChat = byId<HTMLButtonElement>('agent-start-chat');
  const connectState = byId('agent-connection-state');
  const connectInfo = byId('agent-connect-info');
  const modelNote = byId('agent-model-note');
  const activeModel = byId('agent-active-model');
  const usageWindows = byId('agent-usage-windows');
  const usageLink = byId<HTMLAnchorElement>('agent-usage-link');
  const usageNote = byId('agent-usage-note');
  const windows = (['five', 'week'] as const).map(id => ({
    meter: byId<HTMLMeterElement>(`agent-usage-${id}-meter`),
    value: byId(`agent-usage-${id}-value`), reset: byId(`agent-usage-${id}-reset`),
  }));
  const desktop = document.documentElement.dataset.shell === 'desktop' && hasNativeAgent();
  for (const option of provider.options) if (isAgentProvider(option.value)) option.disabled = !desktop;
  const remembered = desktop ? readAgentChoice() : null;
  provider.value = desktop ? remembered?.provider ?? 'chatgpt' : 'local';
  const choices: Partial<Record<AgentProvider, string>> = {};
  if (remembered?.model) choices[remembered.provider] = remembered.model;
  let reconnect = remembered?.connected === true;
  let currentView: View = desktop ? 'connect' : 'chat';
  let connection = emptyConnection();
  const entries: AgentMessage[] = [];
  const history: AgentMessage[] = [];
  let job: Job | undefined;
  /** There while LilyDive is open. */
  let diving: AbortController | undefined;
  let processingPages = false;
  let note: Note | undefined;
  let limits: AgentLimits | null = null;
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
    usageWindows.hidden = current !== 'claude';
    usageLink.hidden = current !== 'chatgpt';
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
    usageNote.textContent = current === 'chatgpt'
      ? t('agent.chatgptUsage', 'Chat, LilyDive và dịch bằng ChatGPT đều tính vào gói ChatGPT của bạn. Xem mức đã dùng và đặt giới hạn cho Lilyzono trong cài đặt ChatGPT.')
      : current === 'claude' ? five && week ? '' : t('agent.claudeUsage', 'Dữ liệu cập nhật khi CLI trả về sau tin nhắn. Xem thêm /usage trong Claude Code.')
        : current === 'gemini' ? t('agent.geminiUsage', 'Gemini CLI không báo hai chu kỳ này. Xem hạn mức của bạn bằng /stats trong CLI.')
          : t('agent.localUsage', 'Chế độ này không có hạn mức tài khoản 5 giờ hoặc tuần.');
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
    const chatGpt = current === 'chatgpt';
    const linked = connection.state === 'connected';
    primary.hidden = !dynamic || (chatGpt && linked);
    primary.textContent = chatGpt ? t('agent.signIn', 'Tiếp tục với ChatGPT') : t('agent.connectLocal', 'Kết nối');
    other.hidden = !chatGpt || linked || !connection.account;
    logout.hidden = !chatGpt || !linked;
    const waiting = job?.kind === 'connect' && signsIn(job.operation);
    // Also while OpenAI's page is open: that is where it turns out to be stuck.
    privately.hidden = !chatGpt || linked;
    cancel.hidden = !waiting;
    cancel.disabled = !waiting || job?.controller.signal.aborted === true;
    modelRefresh.hidden = !dynamic || !linked;
    connectInfo.textContent = chatGpt ? t('agent.chatgptInfo', 'Dùng gói ChatGPT của bạn để chat, điều khiển Studio bằng LilyDive và dịch truyện. Bạn đăng nhập trên trình duyệt, không cần tải hay cài thêm gì.')
      : current === 'ollama' ? t('agent.ollamaInfo', 'Mở Ollama trên máy và tải ít nhất một model, rồi bấm Kết nối.')
        : current === 'lmstudio' ? t('agent.lmstudioInfo', 'Mở Local Server trong LM Studio và tải một model, rồi bấm Kết nối.')
          : current === 'gemini' ? t('agent.geminiNotice', 'Gemini dùng đăng nhập và thanh toán của CLI. Để không dùng API key, chọn Login with Google trong /auth.')
            : current === 'claude' ? t('agent.claudeInfo', 'Tùy chọn CLI riêng. Thiết lập trong Claude Code trước; Lilyzono không đăng nhập hoặc xác minh phiên từ Connect.')
              : t('agent.builtInInfo', 'Lệnh có sẵn chạy trong Studio, không cần tài khoản.');
    connectState.textContent = job?.kind === 'connect'
      ? waiting ? t('agent.signInWait', 'Hoàn tất đăng nhập trong trình duyệt… Nếu trang của OpenAI báo lỗi hoặc không cho cấp quyền, hãy bấm Đăng nhập bằng cửa sổ riêng tư và chỉ đăng nhập tài khoản cá nhân ở đó. Với tài khoản công ty, trường học, quản trị viên cho phép tại Global Admin Console → External access → All Open Source Software (OSS) → Use ChatGPT plan.') : t('agent.connectWait', 'Đang kiểm tra kết nối…')
      : !dynamic ? '' : linked ? connection.account ? tf('agent.connectedAs', 'Đã kết nối: {account}', { account: connection.account }) : t('agent.connected', 'Đã kết nối')
        : t('agent.notConnected', 'Chưa kết nối');
    modelNote.textContent = dynamic && !linked ? t('agent.chooseConnect', 'Hãy kết nối nhà cung cấp trong Connect.')
      : dynamic && !chosen ? t('agent.modelsEmpty', 'Nhà cung cấp chưa trả về model nào.') : '';
    activeModel.hidden = !chosen;
    activeModel.textContent = !chosen ? '' : chatGpt ? tf('agent.usingPlan', 'Model: {model} · Đang dùng gói ChatGPT', { model: chosen.name })
      : tf('agent.usingModel', 'Model: {model}', { model: chosen.name });
    chatConnect.hidden = primary.hidden || canChat;
    chatConnect.textContent = primary.textContent;
    cliNotice.hidden = !current;
    cliNotice.textContent = !canChat ? t('agent.chatNeedsModel', 'Kết nối và chọn model trước khi gửi.')
      : t('agent.chatNotice', 'Model nhận tin nhắn và ngữ cảnh gần đây, không nhận ảnh. Không gửi thông tin bí mật.');
    // LilyDive opens without a model, and one can be connected while it is open.
    for (const control of [provider, model, primary, chatConnect, other, logout, modelRefresh]) control.disabled = busy || (!!diving && !!chosen);
    privately.disabled = editorState.processing || (!!job && (!waiting || job.controller.signal.aborted)) || (!!diving && !!chosen);
    run.disabled = busy || !!diving || !canChat;
    diveInfo.hidden = !current;
    dive.disabled = !!job && !diving;
    dive.ariaPressed = String(!!diving);
    openChat.disabled = busy || !!diving || !canChat;
    command.disabled = job?.kind === 'chat' || !!diving || !canChat;
    stop.disabled = job?.kind !== 'chat' || job.controller.signal.aborted;
    clear.disabled = busy || !!diving || (!entries.length && !command.value);
    examples.textContent = current ? t('agent.examples', 'Thử hỏi “Studio xuất ảnh thế nào?” hoặc nhắn “Quét thoại trên các trang đang mở.”')
      : t('agent.localExamples', 'Lệnh có sẵn: Dịch tất cả · Quét thoại · Xóa chữ · Xuất PNG ZIP');
    examples.hidden = entries.length > 0;
    status.textContent = note ? noteText(note) : '';
    status.classList.toggle('error', Boolean(note?.error));
    renderUsage();
  }

  function report(key: string, text: string, vars?: Record<string, string>) {
    note = { key: `dyn.agent.${key}`, text, vars };
    render();
  }
  function problem(error: unknown): Note {
    const known = error instanceof Error && Object.hasOwn(errors, error.message) ? error.message : 'failed';
    // Ollama and LM Studio are services: missing means that nothing answers. The CLIs have a sign-in of their own.
    const code = known === 'missing' && ['ollama', 'lmstudio'].includes(provider.value) ? 'offline'
      : known === 'login' && provider.value !== 'chatgpt' ? 'signin' : known;
    return { key: `dyn.agent.error.${code}`, text: errors[code], error: true, vars: { detail: error instanceof AgentError ? error.detail : '' } };
  }
  function noteText({ key, text, vars }: Note): string {
    const current = selected();
    return tf(key, text, { agent: current ? names[current] : '', ...vars });
  }
  function fail(error: unknown) {
    if (error instanceof Error && ['login', 'missing'].includes(error.message)) limits = null;
    // The link to the plan's usage is there.
    if (error instanceof Error && error.message === 'limit') currentView = 'usage';
    note = problem(error);
    render();
  }
  /** The provider has no session any more. */
  function disconnected(current: AgentProvider, error: unknown) {
    if (!isConnectedProvider(current) || !(endsSignIn(error) || (error instanceof Error && error.message === 'missing'))) return;
    connection = emptyConnection(connection.account);
    if (current === 'chatgpt') saveChatGptModels([]);
    currentView = 'connect';
    renderModels();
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
  /** What the model is told of the conversation. */
  function keep(...exchange: [AgentMessage, AgentMessage]) {
    history.push(...exchange);
    if (history.length > 6) history.splice(0, history.length - 6);
  }
  function resetChat() {
    entries.length = history.length = 0;
    chat.replaceChildren(examples);
    command.value = '';
    note = undefined;
    render();
  }

  async function execute(plan: Exclude<AgentPlan, { action: 'reply' }>, signal: AbortSignal): Promise<Note> {
    const { action } = plan;
    signal.throwIfAborted();
    if (editorState.processing) throw new Error('busy');
    const chosen = selectedModel();
    // Asked of ChatGPT, so ChatGPT does it, whatever the translator was.
    if (action === 'translate' && selected() === 'chatgpt' && chosen) translateWithChatGpt(chosen.id);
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
    const named = plan.pages;
    if (typeof named === 'number' && named > editorState.files.length) throw new Error('page');
    const pageIndices = named === undefined ? chosenPages() : named === 'all' ? undefined : named === 'open' ? openPage() : [named - 1];
    processingPages = true;
    try {
      report('working', 'Đang xử lý trang…');
      const pages = await runEditorProcess({ stage: action === 'translate' ? 'full' : action, pageIndices });
      signal.throwIfAborted();
      const banner = maybeById('status-banner');
      if (banner?.classList.contains('error')) throw new AgentError('studio', banner.textContent?.trim() ?? '');
      const vars = { translator: maybeById('model-picker-name')?.textContent ?? '', detail: banner?.textContent?.trim() ?? '' };
      // Studio's message says how many pages, and which had been translated before.
      return pages && action === 'translate' ? { key: 'dyn.agent.translated', text: 'Đã dịch bằng {translator}. {detail}', vars } : { key: 'dyn.agent.studio', text: '{detail}', vars };
    } finally { processingPages = false; }
  }

  /** Opens LilyDive, or closes it when it is open. */
  async function toggleDive() {
    if (diving) { diving.abort(); return; }
    if (job) return;
    note = undefined;
    // What LilyDive knows itself needs no model, so it does not wait for the connection.
    const connecting = selectedModel() ? undefined : resume();
    const controller = diving = new AbortController();
    render();
    let asked: AgentMessage | undefined;
    const model = async () => {
      await connecting;
      const current = selected();
      const chosen = selectedModel();
      return current && chosen ? { provider: current, model: chosen.id } : undefined;
    };
    try {
      await lilyDive(model, controller.signal, {
        tell(message) {
          append(message);
          if (message.role === 'user') asked = message; else if (asked) keep(asked, message);
        },
        explain(error) {
          if (error instanceof Error && error.message === 'model') {
            currentView = 'connect';
            // Why connecting failed says more than that there is no model.
            if (note) render(); else fail(error);
            dockTab.click();
          }
          return noteText(problem(error));
        },
      });
    } catch (error) {
      const current = selected();
      if (current) disconnected(current, error);
      fail(error);
      dockTab.click();
    } finally {
      diving = undefined;
      render();
      if (document.activeElement === document.body) dive.focus();
    }
  }

  async function send() {
    if (job || diving || editorState.processing) return;
    const current = selected();
    const chosen = selectedModel();
    if (current ? !chosen : provider.value !== 'local') return;
    let message: AgentMessage;
    try { message = { role: 'user', text: agentCommand(command.value) }; }
    catch (error) { fail(error); return; }
    const controller = new AbortController();
    const { signal } = controller;
    const files = [...editorState.files];
    const currentModel = chosen?.id ?? '';
    job = { controller, kind: 'chat' };
    command.value = '';
    append(message);
    report('planning', 'Đang chờ Agent…');
    try {
      const response = current ? await requestAgentChat(current, currentModel, message.text, history, signal)
        : { plan: parseAgentCommand(message.text), limits: null };
      signal.throwIfAborted();
      if (selected() !== current || (current && selectedModel()?.id !== currentModel)) return;
      if (current === 'claude') limits = response.limits;
      let text: string;
      if (response.plan.action === 'reply') text = response.plan.text;
      else {
        if (editorState.files.length !== files.length || editorState.files.some((file, index) => file !== files[index])) throw new Error('changed');
        const outcome = await execute(response.plan, signal);
        signal.throwIfAborted();
        text = noteText(outcome);
      }
      const reply: AgentMessage = { role: 'assistant', text };
      append(reply);
      if (current) keep(message, reply);
      note = undefined;
    } catch (error) {
      if (!signal.aborted) {
        if (current) disconnected(current, error);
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

  panel.addEventListener('keydown', event => {
    if (event.target === command || event.target === provider || event.target === model) event.stopPropagation();
    if (event.target === command && event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      void send();
    }
  });
  /** Tells Studio which models the plan offers. After a sign-in ChatGPT translates as well; the note says where to change that. */
  function welcome(operation: ConnectOperation) {
    saveChatGptModels(connection.models.map(({ id, name }) => ({ id, label: name })));
    const chosen = selectedModel();
    if (!signsIn(operation) || !chosen) return;
    if (!editorState.processing) translateWithChatGpt(chosen.id);
    note = { key: 'dyn.agent.plan', text: 'Bạn đang dùng gói ChatGPT của mình cho Lilyzono. Xem mức dùng trong thẻ Usage; đổi bộ dịch ở đầu trang.' };
  }

  /** Settles once the last connection is over, in the app as well. */
  let signingIn: Promise<void> = Promise.resolve();
  function connect(operation: ConnectOperation, next: View = 'models'): Promise<void> {
    if (job) return Promise.resolve();
    return signingIn = connecting(operation, next);
  }

  async function connecting(operation: ConnectOperation, next: View) {
    const current = selected();
    if (job || !current || !isConnectedProvider(current)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const active: Job = { controller, kind: 'connect', operation };
    job = active;
    reconnect = false;
    note = undefined;
    limits = null;
    render();
    try {
      const invoke = (step: ConnectOperation) => {
        active.operation = step;
        render();
        return requestAgentConnection(current, step, signal);
      };
      const oldModel = selectedModel()?.id;
      let result = await invoke(operation);
      if (current === 'chatgpt' && operation !== 'models' && result.state === 'connected') result = await invoke('models');
      signal.throwIfAborted();
      if (selected() !== current) return;
      connection = result;
      renderModels();
      // What LilyDive did before there was a model stays.
      if (operation === 'logout' || (oldModel !== selectedModel()?.id && (oldModel || !diving))) resetChat();
      if (operation !== 'logout' && connection.state === 'connected') currentView = selectedModel() ? next : 'models';
      if (current === 'chatgpt') welcome(operation);
      remember();
    } catch (error) {
      if (!signal.aborted) {
        const signedOut = endsSignIn(error) || (error instanceof Error && error.message === 'unrevoked');
        if (operation !== 'logout' || signedOut) {
          connection = emptyConnection(connection.account);
          currentView = 'connect';
          renderModels();
          // What LilyDive did stays, as with a connection that is made.
          if (!diving) resetChat();
        }
        if (current === 'chatgpt' && signedOut) saveChatGptModels([]);
        // OpenAI's page keeps its refusals to itself: the app only sees that nobody came back.
        const unanswered = signsIn(active.operation) && error instanceof Error && error.message === 'timeout';
        fail(unanswered ? new Error('consent') : error);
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
  async function resume() {
    const current = selected();
    if (reconnect && current && isConnectedProvider(current)) await connect(current === 'chatgpt' ? 'status' : 'models', 'chat');
  }

  function show(view: View) {
    currentView = view;
    render();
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
    connection = emptyConnection();
    limits = null;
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
  primary.addEventListener('click', () => void connect(selected() === 'chatgpt' ? 'login' : 'models'));
  // How the sign-in goes is told there.
  chatConnect.addEventListener('click', () => { show('connect'); primary.click(); });
  other.addEventListener('click', () => { if (selected() === 'chatgpt') void connect('register'); });
  privately.addEventListener('click', async () => {
    if (job) {
      if (job.kind !== 'connect' || !signsIn(job.operation)) return;
      job.controller.abort();
      render();
      await signingIn;
    }
    if (selected() === 'chatgpt') await connect('private');
  });
  document.addEventListener('chatgptsignin', () => {
    if (!desktop || job) return;
    reconnect = false;
    if (provider.value !== 'chatgpt') { provider.value = 'chatgpt'; provider.dispatchEvent(new Event('change')); }
    dockTab.click();
    show('connect');
    void connect('login');
  });
  logout.addEventListener('click', () => { if (selected() === 'chatgpt' && connection.state === 'connected') void connect('logout'); });
  cancel.addEventListener('click', () => {
    if (job?.kind !== 'connect') return;
    job.controller.abort();
    render();
  });
  // The arrow keys of the tab bar focus a tab without clicking it.
  const dockTab = byId('dock-agent');
  for (const type of ['click', 'focus']) dockTab.addEventListener(type, () => void resume());
  modelRefresh.addEventListener('click', () => void connect('models'));
  openChat.addEventListener('click', () => { show('chat'); command.focus(); });
  command.addEventListener('input', render);
  run.addEventListener('click', () => void send());
  dive.hidden = !desktop;
  dive.addEventListener('click', () => void toggleDive());
  clear.addEventListener('click', () => { if (!job && !diving && !editorState.processing) resetChat(); });
  stop.addEventListener('click', () => {
    if (job?.kind !== 'chat' || job.controller.signal.aborted) return;
    job.controller.abort();
    if (processingPages) requestStopProcessing();
    report('stopping', 'Đang dừng Agent…');
  });
  onStudioProcessingChange(render);
  onUiLanguageChange(() => { renderModels(); render(); });
  renderModels();
  render();
}
