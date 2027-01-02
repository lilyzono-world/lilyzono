import { EN_MESSAGES } from './messages-en.js';
import { maybeById } from './types/dom.js';

export type UiLanguage = 'vi' | 'en';

const UI_LANGUAGE_STORAGE_KEY = 'lilyzono.ui.lang';

export const EN_UI_STRINGS: Record<string, string> = {
  'page.title': 'Lilyzono – Translate Manga, Manhwa & Manhua',
  'app.updateReady': 'A new version of Lilyzono is ready.',
  'app.updateReload': 'Reload',
  'app.updateLater': 'Later',
  'nav.read': 'Read',
  'nav.edit': 'Edit',
  'header.openLzp': 'Open LZP',
  'header.openPsd': 'Open PSD / PSB',
  'header.addFonts': 'Add fonts',
  'agent.provider': 'Provider',
  'agent.externalGemini': 'Gemini (external CLI)',
  'agent.externalClaude': 'Claude (external CLI)',
  'agent.cancel': 'Cancel',
  'agent.logout': 'Sign out',
  'agent.signIn': 'Continue with ChatGPT',
  'agent.otherAccount': 'Use another account',
  'agent.connectLocal': 'Connect',
  'agent.chatgptInfo': 'Use your ChatGPT plan to chat, control Studio with LilyDive and translate comics. You sign in in your browser; there is nothing to download or install.',
  'agent.ollamaInfo': 'Start Ollama and download at least one model, then select Connect.',
  'agent.lmstudioInfo': 'Start Local Server in LM Studio and load a model, then select Connect.',
  'agent.claudeInfo': 'External CLI option. Configure Claude Code first; Connect does not sign in or verify its session.',
  'agent.builtInInfo': 'Built-in commands run in Studio without an account.',
  'agent.signInWait': 'Finish sign-in in your browser… If OpenAI\'s page says that your organization restricts this app or does not let you agree, select Cancel, start again and choose a personal account or workspace. For work and school accounts an administrator allows it under Global Admin Console → External access → All Open Source Software (OSS) → Use ChatGPT plan.',
  'agent.connectWait': 'Checking connection…',
  'agent.connected': 'Connected',
  'agent.connectedAs': 'Connected: {account}',
  'agent.notConnected': 'Not connected',
  'agent.refreshModels': 'Refresh models',
  'agent.openChat': 'Open chat',
  'agent.chooseConnect': 'Connect this provider in Connect.',
  'agent.modelsEmpty': 'This provider did not return any models.',
  'agent.usingModel': 'Model: {model}',
  'agent.usingPlan': 'Model: {model} · Using your ChatGPT plan',
  'agent.chatNeedsModel': 'Connect and choose a model before sending.',
  'agent.chatNotice': 'The model receives your message and recent context, not images. Do not include secrets.',
  'agent.localUsage': 'This mode does not have 5-hour or weekly account limits.',
  'agent.local': 'Built-in commands',
  'agent.model': 'Agent model',
  'agent.defaultModel': 'CLI default',
  'agent.geminiNotice': 'Gemini uses your CLI authentication and billing. To avoid using an API key, choose Login with Google in /auth.',
  'agent.chat': 'Agent chat',
  'agent.you': 'You',
  'agent.message': 'Message',
  'agent.send': 'Send',
  'agent.clear': 'Clear conversation',
  'agent.examples': 'Try asking “How does Studio export images?” or asking it to detect dialogue on the open pages.',
  'agent.localExamples': 'Built-in commands: Translate all · Detect dialogue · Remove text · Export PNG',
  'agent.fiveHour': '5 hours',
  'agent.weekly': 'Weekly',
  'agent.noUsage': 'No data',
  'agent.remaining': '{percent}% remaining',
  'agent.resetAt': 'Resets: {time}',
  'agent.chatgptUsage': 'Chat, LilyDive and translating with ChatGPT all count toward your ChatGPT plan. OpenAI does not let apps read the percentage of the plan that is used, so Lilyzono cannot show it here. The Usage page of ChatGPT has it, and is where you set a limit for Lilyzono.',
  'agent.openUsage': 'See the % used on ChatGPT',
  'agent.manageUsage': 'Manage usage',
  'agent.claudeUsage': 'Updates when the CLI reports limits after a message. See /usage in Claude Code.',
  'agent.geminiUsage': 'Gemini CLI does not report these windows. Check your limits with /stats in the CLI.',
  'dive.title': 'Turn LilyDive on or off: type or say a request, and it does it in Studio',
  'dive.info': 'Press LilyDive in the top bar, then type or say a request; it works in Studio step by step and stays until you turn it off. Click its flower to open or fold the message field, and drag it to move it. Requests that only name buttons, tabs, pages or options in Studio are done at once, without a model. Otherwise the model gets the names of the buttons and the text in the fields on screen, never images or API keys. Click, scroll or press a key to take over; LilyDive goes on once you have stopped for 5 seconds. Exporting and sending text over the network take your own click on Allow, or Auto turned on beside the message field; translating with the ChatGPT you signed in to does not. Removing pages, deleting saved data, large downloads and choosing files always ask. Sound is processed on this computer, never saved and never sent anywhere.',
  'dive.ask': 'What would you like to do?',
  'dive.orb': 'Click to open or fold the message field, drag to move',
  'dive.clicked': 'Clicked “{name}”.',
  'dive.chosen': 'Chose “{option}” in “{name}”.',
  'dive.already': '“{name}” is like that already.',
  'dive.alreadyChosen': '“{name}” is “{option}” already.',
  'dive.noLanguage': '{translator} does not translate into “{language}”. Try “switch to Google Translate” first.',
  'dive.notAllowed': 'Stopped there, because you did not allow it.',
  'dive.stopped': 'Stopped.',
  'dive.busy': 'Waiting for Studio to finish its work…',
  'dive.allow': 'Allow',
  'dive.refuse': 'No',
  'dive.resume': 'Let LilyDive go on',
  'dive.pause': 'Pause',
  'dive.auto': 'Auto',
  'dive.autoInfo': 'When on, LilyDive translates over the network, exports files and edits pages without asking. It still asks before removing pages, deleting or replacing saved data, large downloads and choosing files.',
  'dive.paused': 'You are in control. LilyDive goes on once you have stopped for 5 seconds.',
  'dive.held': 'Paused. LilyDive waits until you let it go on.',
  'dive.field': 'Message LilyDive…',
  'dive.thinking': 'Looking at the screen and choosing the next step…',
  'dive.click': 'Click “{name}”',
  'dive.choose': 'Choose “{text}” in “{name}”',
  'dive.write': 'Put “{text}” in “{name}”',
  'dive.confirm': 'Allow this? {step}',
  'voice.on': 'Turn microphone on',
  'voice.off': 'Turn microphone off',
  'voice.mustClick': 'You have to click Allow yourself for this.',
  'voice.waiting': 'Say “go on” before a new request.',
  'voice.listening': 'Listening…',
  'voice.recognizing': 'Recognizing what you said…',
  'voice.noMicrophone': 'The microphone cannot be used. Check the microphone permission in Windows.',
  'voice.language': 'The language you speak',
  'voice.either': 'Vietnamese or English',
  'voice.bashkir': 'Bashkir',
  'voice.toFetch': '{name} ({size} MB download)',
  'voice.fetching': 'Downloading {language}: {percent}%',
  'voice.notFetched': 'This language could not be downloaded. Check your connection and turn the microphone on again, or pick another language.',
  'voice.failed': 'Your words could not be recognized. The microphone is off.',
  'dyn.agent.error.model': 'LilyDive needs a connected model for this. Connect a provider and choose a model.',
  'dyn.agent.working': 'Working on the pages…',
  'dyn.agent.translated': 'Translated with {translator}. {detail}',
  'dyn.agent.plan': 'Lilyzono now uses your ChatGPT plan. See your usage in the Usage tab; change the translator at the top of the page.',
  'dyn.agent.saving': 'Saving PNG pages…',
  'dyn.agent.savedFolder': 'Saved to the folder {folder}',
  'dyn.agent.planning': 'Waiting for Agent…',
  'dyn.agent.stopped': 'Agent stopped.',
  'dyn.agent.cancelled': 'Cancelled.',
  'dyn.agent.stopping': 'Stopping Agent…',
  'dyn.agent.error.invalid': 'The Agent message or response is invalid.',
  'dyn.agent.error.command': 'Command not recognized. Use one of the examples in the conversation.',
  'dyn.agent.error.missing': '{agent} was not found in a supported install location.',
  'dyn.agent.error.offline': 'Could not reach {agent}. Open {agent}, turn on its local server and try again.',
  'dyn.agent.error.login': 'You are not signed in to ChatGPT, or the session has ended. Open Agent → Connect and select Continue with ChatGPT.',
  'dyn.agent.error.signin': 'Check sign-in under Connect.',
  'dyn.agent.error.network': 'Could not reach ChatGPT. Check your connection and try again.',
  'dyn.agent.error.unavailable': 'ChatGPT is busy. Wait a moment and try again.',
  'dyn.agent.error.limit': 'Your ChatGPT plan, or the share set for Lilyzono, is used up. See Usage in ChatGPT settings.',
  'dyn.agent.error.plan': 'ChatGPT does not let Lilyzono use your plan yet. Sign in again and allow it. Work and school accounts may be blocked.',
  'dyn.agent.error.ungranted': 'You agreed, but OpenAI gave Lilyzono no access and did not say why. This is common on the Free plan; Go, Plus, Pro and Business are supported. If you have a paid plan, sign in again and choose that account when OpenAI asks.',
  'dyn.agent.error.account': 'This is not the ChatGPT account used last time. Sign in with that account, or select Use another account.',
  'dyn.agent.error.unrevoked': 'Signed out on this computer, but ChatGPT did not confirm it. You can disconnect Lilyzono in ChatGPT settings.',
  'dyn.agent.error.rejected': 'The request was refused: {detail}',
  'dyn.agent.error.busy': 'Studio or the CLI is busy.',
  'dyn.agent.error.timeout': 'The operation timed out.',
  'dyn.agent.error.consent': 'OpenAI did not answer within 10 minutes. If its page does not let you agree, try again and choose a personal account or workspace. For work and school accounts an administrator allows it under Global Admin Console → External access → All Open Source Software (OSS) → Use ChatGPT plan.',
  'dyn.agent.error.failed': 'Could not complete the request. Check sign-in, model availability, and CLI version.',
  'dyn.agent.error.pages': 'No pages are ready to process or export.',
  'dyn.agent.error.page': 'There is no page with that number.',
  'dyn.agent.error.stuck': 'LilyDive stopped because it repeated a step and nothing changed.',
  'dyn.agent.error.steps': 'LilyDive stopped after 40 steps without finishing. Split the request into smaller ones.',
  'dyn.agent.error.changed': 'The open pages changed. Send your request again.',
  'dyn.fonts.added': 'Added fonts: {fonts}. Pick one in the text style bar.',
  'dyn.fonts.custom': 'Imported',
  'dyn.fonts.builtin': 'Built in',
  'dyn.fonts.system': 'System font',
  'header.quickGuide': 'Quick guide',
  'header.language': 'Language',
  'header.interfaceLanguage': 'Interface language',
  'header.feedbackTitle': 'Feedback on GitHub',
  'header.discord': 'Join Lilyzono on Discord',
  'header.shortcutsAria': 'Studio shortcuts',
  'header.shortcutsTitle': 'Shortcuts (?)',
  'header.themeAria': 'Dark theme',
  'header.config': 'Config',
  'local.sourceLabel': 'From',
  'local.sourceJa': 'Japanese',
  'local.sourceKo': 'Korean',
  'local.sourceZh': 'Chinese',
  'local.sourceEn': 'English',
  'local.sourceAuto': 'Auto',
  'local.jvrModel': 'JVR version',
  'local.apiProvider': 'Provider',
  'local.apiKey': 'API Key',
  'local.apiKeyPlaceholder': 'Paste your API Key here',
  'local.apiModel': 'Model',
  'local.localModel': 'In-browser model',
  'local.optTargetVi': 'Vietnamese',
  'local.optTargetEn': 'English',
  'reader.fit': 'Fit',
  'studio.onDeviceBadge': 'On-device',
  'studio.editDialogue': 'Edit dialogue',
  'studio.downloadTxt': 'TXT',
  'studio.exportPng': 'PNG folder',
  'studio.exportPsd': 'PSD folder',
  'studio.openFolder': 'Open folder',
  'studio.exportPdf': 'PDF',
  'studio.saveLzp': 'Save LZP',
  'studio.disclaimer': 'Disclaimer',
  'studio.pages': 'Pages',
  'studio.addPages': 'Add pages',
  'studio.clearFiles': 'Clear all',
  'studio.clearPagesHeading': 'Remove all pages?',
  'studio.clearPagesDesc': 'Current results and edits will be cleared.',
  'studio.keepPages': 'Keep pages',
  'studio.confirmClearPages': 'Remove all',
  'studio.closePageHeading': 'Close this page?',
  'studio.keepPage': 'Keep page',
  'studio.closePage': 'Close page',
  'studio.noPages': 'No pages.',
  'studio.pageLimit': 'Up to 120 pages',
  'studio.translateTypeset': 'Translate & Typeset',
  'studio.clean': 'Clean text',
  'studio.typeset': 'Typeset',
  'studio.stop': 'Stop',
  'studio.draftRestore': 'Restore',
  'studio.draftDiscard': 'Dismiss',
  'studio.dropTitle': 'Drop images or manga archive',
  'studio.dropSub': 'Drag & drop, paste (Ctrl+V), or click to pick',
  'studio.pickFiles': 'Pick images / CBZ',
  'studio.openSample': 'Open sample page',
  'studio.sampleUnavailable': 'Could not open the sample. Try again or choose a local file.',
  'studio.openProject': 'Open LZP / PSD',
  'studio.tabSettings': 'Settings',
  'studio.tabLayers': 'Layers',
  'studio.pickerTitle': 'Choose a translation model',
  'studio.pickerSearch': 'Find a model',
  'studio.pickerEmpty': 'No model matches.',
  'studio.pickerSettings': 'Provider, API key and other settings',
  'studio.pickerOnline': 'Online',
  'studio.pickerFree': 'Free, no key needed',
  'studio.pickerChatGpt': 'Uses your ChatGPT plan, no key needed',
  'studio.pickerOther': 'Other',
  'studio.pickerFile': 'Use your own translation',
  'layers.pageShort': 'Page {num}',
  'layers.frame': 'Panel',
  'layers.bubble': 'Speech bubble {num}',
  'layers.balloonKind': 'Balloon',
  'layers.sourceText': 'Source text',
  'layers.textKind': 'Text layer',
  'layers.add': '+ Add layer',
  'layers.count': '{count} layers',
  'layers.cleaned': 'Cleaned',
  'layers.detected': 'Text found',
  'layers.lettered': 'Typeset',
  'layers.original': 'Original',
  'layers.processing': 'Processing',
  'layers.empty': 'Open a page to see its layers.',
  'layers.images': 'Image layers',
  'layers.objects': 'Dialogue objects',
  'layers.paint': 'Paint',
  'layers.page': 'Page {num} of {total}',
  'layers.edit': 'Open Dialogue',
  'layers.noObjects': 'No dialogue objects yet.',
  'layers.source': 'Original image',
  'layers.clean': 'Cleaned image',
  'layers.editObject': 'Edit dialogue {num}: {text}',
  'studio.fullscreen': 'Fullscreen',
  'studio.fullscreenTitle': 'View image fullscreen',
  'dyn.studio.fullscreenExit': 'Exit',
  'studio.tabDialogue': 'Dialogue',
  'studio.prevPage': 'Previous page',
  'studio.nextPage': 'Next page',
  'studio.prevPageTitle': 'Previous page (PageUp)',
  'studio.nextPageTitle': 'Next page (PageDown)',
  'studio.tabFree': 'Google Translate',
  'studio.tabApi': 'API Key',
  'studio.tabJvr': 'JVR',
  'studio.tabLocal': 'Index / Hy-MT3',
  'studio.exportOcr': 'Export OCR Project (.lzp)',
  'studio.pickScript': 'Choose script',
  'studio.clearScript': 'Clear file',
  'studio.orPaste': 'Or paste lines',
  'studio.pastePlaceholder': 'One dialogue line per balloon',
  'studio.scriptFormat': 'Script format',
  'studio.showKey': 'Show',
  'studio.clearKey': 'Clear',
  'studio.apiSessionOnly': 'Session only (clear API key when closing browser)',
  'studio.apiTest': 'Test connection',
  'studio.apiGetKey': 'Get API Key',
  'studio.apiModelCustom': 'Custom model name',
  'studio.apiTimeout': 'Translation timeout (seconds)',
  'studio.apiTimeoutHint': 'Leave blank to use the default shown for this provider. Enter a whole number from 30 to 1800.',
  'dyn.api.invalidTimeout': 'Translation timeout must be a whole number from 30 to 1800 seconds.',
  'dyn.api.wait': 'Waiting for AI: {seconds}s',
  'dyn.api.geminiEmpty': 'Gemini returned no visible answer. Retry or choose another model.',
  'dyn.api.geminiInvalid': 'Gemini did not return the requested translation as JSON. Retry or choose another model.',
  'dyn.api.geminiStopped': 'Gemini stopped generation ({reason}). Check the input or choose another model.',
  'dyn.api.geminiLimit': 'Gemini reached its output limit (MAX_TOKENS). Translate less text at once or choose another model.',
  'dyn.api.claudeRefused': 'Claude declined to translate this page. Choose another model or provider for it.',
  'dyn.api.claudeStopped': 'Claude stopped before finishing ({reason}). Translate less text at once or choose another model.',
  'dyn.api.recommended': 'recommended',
  'dyn.api.geminiCheckTimeout': 'Gemini did not answer the test within {seconds}s. Increase the translation timeout or try another model.',
  'dyn.api.timeout': 'No AI response within {seconds}s. Increase the translation timeout in API settings and retry the page.',
  'studio.apiBaseUrl': 'Base URL (OpenAI-compatible)',
  'studio.apiBaseHint': 'VPS / Self-hosted: use an HTTPS URL ending in /v1. Enter the model name to skip loading the model list.',
  'studio.apiCorsHelp': 'How to enable CORS on your VPS',
  'studio.apiCorsDesc': 'Requests go directly from your browser so your API key stays private. Add this snippet to your VPS reverse proxy:',
  'studio.apiStep1': 'Choose a provider.',
  'studio.apiStep2': 'Press “Get API Key”, sign in, create a key and copy it.',
  'studio.apiStep3': 'Paste it into API Key and press “Test connection”. “Connected” means it is ready.',
  'studio.apiPrivacy': 'Keys stay in your browser and call the provider directly.',
  'studio.chatGptInfo': 'Translates with your ChatGPT plan, no API key needed. The text and image of a page are sent to ChatGPT under your sign-in and count toward your plan.',
  'studio.cancel': 'Cancel',
  'studio.addFonts': 'Add fonts (.ttf, .otf, .woff2)',
  'studio.cancelModel': 'Cancel download',
  'studio.clearModels': 'Clear cached models',
  'studio.jvrInstall': 'Install JVR',
  'studio.jvrImport': 'Import local GGUF',
  'studio.jvrImportNote': 'Select all 4 GGUF files together or the original single GGUF file (6.72 GB). Files stay on your device and are never uploaded. If a download stops, select “Install JVR” again to resume where supported.',
  'studio.jvrCancel': 'Cancel',
  'studio.jvrClear': 'Clear cached model',
  'studio.sfxKeep': 'Keep SFX',
  'studio.sfxRemove': 'Remove SFX',
  'studio.orderRtl': 'Right → Left',
  'studio.orderLtr': 'Left → Right',
  'studio.targetLang': 'Translate to',
  'studio.sfx': 'SFX',
  'studio.readingOrder': 'Order',
  'studio.keepScreentone': 'Preserve screentone & fit font',
  'footer.note': 'Lilyzono processes files on your computer — no copyrighted comics are hosted or distributed.',
  'footer.disclaimer': 'Disclaimer & Copyright',
  'dialog.shortcutsTitle': 'Keyboard Shortcuts',
  'dialog.copyUrl': 'Copy',
  'dialog.close': 'Close',
  'google.unreachable': 'Google Translate could not be reached: this computer is offline, or Google is refusing requests for now because it got too many. Try again in a few minutes, or choose another translator.',
  'window.title': 'Companion',
  'window.call': 'Calls a small companion onto the screen that translates the comic in another window as you scroll',
  'window.needsTranslator': 'The companion cannot use a ready-made translation. Open Studio and choose Google Translate, an API key or a model on this computer in the model box.',
  'window.error': 'Could not process this area. Try again, or choose another translator in Studio.',
  'window.retryImport': 'Retry import',
  'window.discardScan': 'Discard scan',
  'window.stats': 'Read, translate, draw (ms): ',
  'window.reused': ' · Reused: ',
  'window.tokens': ' · Tokens in/out: ',
  'window.scanFailed': 'Could not open the scanned chapter. Check free space and scan again.',
  'scan.add': '+ Scan more',
  'scan.settings': 'Chapter scans',
  'scan.autoOpen': 'Open automatically in Studio when no review is needed',
  'scan.translateNext': 'Translate the next scan with the selected model',
  'scan.busy': 'Finish the current work in Studio, then import the chapter again.',
  'scan.draft': 'Resolve the pending Studio draft before importing the chapter.',
  'scan.changed': 'The pages in Studio changed. Import the chapter again.',
  'scan.hint': 'Click the image to position the cut, then choose Split page.',
  'scan.cut': 'Cut position',
  'scan.split': 'Split page',
  'scan.join': 'Join with next page',
  'scan.remove': 'Remove page',
  'scan.reset': 'Reset scan',
  'scan.translate': 'Translate new pages with the selected model',
  'scan.cancel': 'Cancel',
  'scan.append': 'Append pages',
  'scan.open': 'Open in Studio',
  'scan.existing': 'Keep all {count} open pages and add the new pages at the end.',
  'scan.title': 'Review chapter · {count} pages',
  'scan.flag': 'Check',
  'scan.editFailed': 'Could not edit this page. Check the image dimensions. Only pages of equal width can be joined.',

  // Dynamic UI labels
  'dyn.mode.free': 'Google Translate',
  'dyn.btn.resume': 'Resume translation',
  'dyn.btn.start': 'Translate & Typeset',
  'dyn.btn.cleanResume': 'Resume cleaning',
  'dyn.btn.cleanStart': 'Clean text',
  'dyn.reader.pageAlt': 'Page {num}',
  'dyn.session.viewOriginal': 'View original',
  'dyn.session.viewTypeset': 'View typeset',
  'dyn.session.compare': 'Compare',
  'dyn.session.compareOff': 'Hide compare',
  'dyn.session.editLayers': 'Edit layers',
  'dyn.session.savePng': 'Save PNG',
  'dyn.session.savePsd': 'Save PSD',
  'dyn.session.pageTitle': 'Page {num} · {name}',
  'dyn.session.groupUndone': 'Undone on {count} page(s).',
  'dyn.session.groupRedone': 'Redone on {count} page(s).',
  'dyn.session.groupLater': '{count} page(s) edited since then keep the change. Undo it on that page.',
  'dyn.inspector.add': 'Add box',
  'dyn.inspector.undo': 'Undo',
  'dyn.inspector.redo': 'Redo',
  'dyn.inspector.retranslate': 'Retranslate',
  'dyn.inspector.duplicate': 'Duplicate',
  'dyn.inspector.hide': 'Hide text',
  'dyn.inspector.show': 'Show text',
  'dyn.inspector.remove': 'Delete box',
  'dyn.inspector.srcJa': 'Japanese text',
  'dyn.inspector.srcKo': 'Korean text',
  'dyn.inspector.srcZh': 'Chinese text',
  'dyn.inspector.srcEn': 'English text',
  'dyn.inspector.srcAuto': 'Source text',
  'dyn.inspector.translation': 'Translation',
  'dyn.api.customOption': 'Enter custom model name…',
  'dyn.api.checking': 'Testing connection and loading model list…',
  'dyn.api.connOk': 'Connected · {model}{countNote}',
  'dyn.api.chatgptFailed': 'ChatGPT could not answer this request. Try again or choose another model.',
  'dyn.api.connError': 'Connection failed: {error}',
  'dyn.api.getKeyTitle': 'Open {label} API Key page',
  'dyn.api.showKey': 'Show',
  'dyn.api.hideKey': 'Hide',
  'dyn.storage.webgpuReady': 'WebGPU ready',
  'dyn.storage.free': 'Free {gb} GB',
  'dyn.storage.cached': 'Cached {gb} GB',
  'dyn.storage.recommendHy': 'Recommended Hy-MT3 1.8B (~1.4 GB) for this device',
  'dyn.jvr.jvr9QualityPanelNote': 'JVR 9 Quality · Gemma 4 12B QAT (~6.7 GB · ≥ 12 GB RAM)',
  'dyn.jvr.litePanelNote': 'JVR 7 Lite · Manga JA → VI (~4.2 GB · ≥ 8 GB RAM)',
  'dyn.jvr.fullPanelNote': 'JVR 7 · Manga JA → VI (~15.8 GB · ≥ 24 GB RAM)',
  'dyn.jvr.installed': 'Installed',
  'dyn.jvr.notInstalled': 'Not installed (~15.8 GB)',
  'dyn.jvr.notInstalledLite': 'Not installed (~4.2 GB)',
  'dyn.jvr.notInstalledJvr9Quality': 'Not installed (~6.7 GB)',
  'dyn.jvr.preparing': 'Preparing JVR on this device…',
  'dyn.draft.found': 'Unsaved draft found: {count} pages · {name} ({time})',
  'dyn.reader.pageProgress': 'Page {current}/{total} · {message}',
  'dyn.session.compareTitle': 'Drag slider to compare original and translated image',
  'dyn.compare.original': 'Original',
  'dyn.compare.result': 'Result',
  'dyn.compare.divider': 'Divider between the original and the result',
  'dyn.compare.value': '{percent}% original',
  'dyn.compare.sizes': 'The original and the result differ in size. Process this page again, then save the comparison.',
  'dyn.compare.tooBig': 'This page is too large to place both pictures side by side. Save one page split at the line instead.',
  'dyn.session.exportMenu': 'Export & Layers',
  'dyn.session.retranslatePageTitle': 'Retranslate all bubbles on this page (keep cleaned background)',
  'dyn.inspector.listAria': 'Dialogue layers',
  'dyn.inspector.boxNum': 'Box {num}',
  'dyn.inspector.unreadOcr': 'Text not detected',
  'dyn.inspector.reviewOcr': 'Check against the page before translating',
  'dyn.inspector.hiddenTag': 'Hidden',
  'dyn.inspector.effect': 'Sound effect',
  'dyn.inspector.tools': 'Tools',
  'dyn.inspector.styleBar': 'Text style',
  'dyn.copied': 'Copied',
  'dyn.inspector.presetPrompt': 'Text style',
  'dyn.inspector.alignLeft': 'Align left',
  'dyn.inspector.alignCenter': 'Align center',
  'dyn.inspector.alignRight': 'Align right',
  'dyn.inspector.roleLabel': 'Typography preset',
  'dyn.inspector.advTypography': 'Advanced typography',
  'dyn.inspector.pageDefaults': 'Page defaults',
  'dyn.inspector.pageFont': 'Page font',
  'dyn.inspector.editHistory': 'Edit history',
  'dyn.inspector.initialRev': 'Initial state',
  'dyn.inspector.unplacedCount': 'Unplaced lines ({count})',
  'dyn.inspector.applyPageStyle': 'Apply style to whole page',
  'dyn.inspector.applyChapter': 'Apply style to whole chapter',
  'dyn.inspector.styleRotate': 'Rotate (°)',
  'dyn.inspector.styleShadow': 'Drop shadow',
  'dyn.inspector.appliedChapter': 'Applied typography style to {count} pages.',
  'dyn.inspector.shapeLabel': 'Text shape',
  'dyn.inspector.shapeAuto': 'Auto',
  'dyn.inspector.shapeBlock': 'Block',
  'dyn.inspector.shapeEllipse': 'Ellipse',
  'dyn.inspector.shapeDiamond': 'Diamond',
  'dyn.inspector.roleNormal': 'Normal dialogue',
  'dyn.inspector.roleThought': 'Thought',
  'dyn.inspector.roleSquare': 'Narration box',
  'dyn.inspector.roleSfx': 'SFX',
  'dyn.inspector.fontAutoPage': 'Follow page (auto)',
  'dyn.inspector.changeDefaultFont': 'Change the default font…',
  'dyn.inspector.fontAuto': 'Automatic: {font}',
  'dyn.inspector.fontAutoMissing': 'Automatic: {font} (000 WildWords is not on this computer)',
  'dyn.inspector.styleFont': 'Box font',
  'dyn.inspector.styleSize': 'Font size (px)',
  'dyn.inspector.styleLeading': 'Line height',
  'dyn.inspector.styleFill': 'Text color',
  'dyn.inspector.styleAlign': 'Alignment',
  'dyn.inspector.styleStroke': 'Outline (px)',
  'dyn.inspector.styleStrokeFill': 'Outline color',
  'dyn.inspector.styleBold': 'Bold',
  'dyn.inspector.styleItalic': 'Italic',
  'dyn.inspector.dockDialogue': 'Dialogue',
  'dyn.inspector.dockDialogueCount': 'Dialogue',

  // Sync code & Backup

  // Layer Editor modal & notices
  'layer.title': 'Layer Editor',
  'layer.undo': 'Undo',
  'layer.redo': 'Redo',
  'layer.png': 'Save PNG',
  'layer.save': 'Save PSD',
  'layer.close': 'Close',
  'layer.previewAria': 'Image canvas',
  'layer.toolsLegend': 'Tools',
  'layer.toolLabel': 'Tool',
  'layer.toolMove': 'Move layer',
  'layer.toolBrush': 'Brush',
  'layer.toolErase': 'Eraser',
  'layer.toolClone': 'Clone stamp',
  'layer.toolLasso': 'Freehand lasso',
  'layer.brushSize': 'Brush size',
  'layer.brushColor': 'Brush color',
  'layer.cloneSource': 'Sample on image',
  'layer.fillSel': 'Fill selection',
  'layer.clearSel': 'Clear pixels',
  'layer.cleanSel': 'LaMa clean selection',
  'layer.dropSel': 'Deselect',
  'layer.zoom': 'Zoom',
  'layer.layersLabel': 'Layers',
  'layer.addImage': 'Add image layer',
  'layer.addText': 'Add text layer',
  'layer.upAria': 'Move layer up',
  'layer.downAria': 'Move layer down',
  'layer.remove': 'Delete layer',
  'layer.propsLegend': 'Layer properties',
  'layer.name': 'Name',
  'layer.visible': 'Visible',
  'layer.opacity': 'Opacity (%)',
  'layer.blend': 'Blend',
  'layer.blendNorm': 'Normal',
  'layer.blendPass': 'Pass Through',
  'layer.blendMul': 'Multiply',
  'layer.blendScrn': 'Screen',
  'layer.blendDark': 'Darken',
  'layer.blendLite': 'Lighten',
  'layer.blendOver': 'Overlay',
  'layer.blendSLit': 'Soft Light',
  'layer.width': 'Width',
  'layer.height': 'Height',
  'layer.angle': 'Angle (°)',
  'layer.textContent': 'Text content',
  'layer.font': 'Font',
  'layer.textSize': 'Font size',
  'layer.textColor': 'Text color',
  'layer.applyText': 'Apply text',
  'dyn.layer.psdTooBig': 'PSD/PSB file exceeds 180 MB.',
  'dyn.layer.imageTooBig': 'Image exceeds maximum editing dimensions.',
  'dyn.layer.simplifiedNotice': 'For editing, image uses 8-bit channels and masks are merged into layers. Some Photoshop effects and clipping masks may look slightly different.',
  'dyn.layer.blendMode': 'PSD mode ({blend})',
  'dyn.layer.hiddenPrefix': 'Hidden · ',
  'dyn.layer.pickClone': 'Click a source point on the selected layer to sample.',
  'dyn.layer.preparingClean': 'Preparing text cleanup…',
  'dyn.layer.cantReadLayer': 'Unable to read image layer.',
  'dyn.layer.cleanedSelection': 'Cleaned text inside selection.',
  'dyn.layer.newText': 'New text',
  'dyn.layer.newImage': 'New layer',
  'dyn.layer.selectImageForLasso': 'Select an image layer to draw a selection.',
  'dyn.layer.selectVisibleForPaint': 'Select a visible image layer to paint, erase, or clone.',
  'dyn.layer.sampledClone': 'Sample point set. Drag on the layer to clone.',
  'dyn.layer.needClonePoint': 'Click "Sample on image" or Alt + click to choose a sample point first.',
  'dyn.layer.cantCreateImage': 'Unable to encode output image.',
  'dyn.layer.createdFile': 'Generated {ext} file.',
  'dyn.layer.confirmClose': 'Close and discard unsaved PSD changes?',

  // Studio Workbench, Process, Form, Glossary, Paint & Room
  'dyn.workbench.origBadge': ' · Original',
  'dyn.workbench.origAlt': 'Original page {num}',
  'dyn.workbench.closeWarn': 'Results and edits for {name} will be removed from open pages.',
  'dyn.workbench.summary': '{count} image(s) selected',
  'dyn.workbench.moveUp': 'Move page up',
  'dyn.workbench.moveUpAria': 'Move page {num} up',
  'dyn.workbench.moveDown': 'Move page down',
  'dyn.workbench.moveDownAria': 'Move page {num} down',
  'dyn.workbench.closePage': 'Close page',
  'dyn.workbench.closePageAria': 'Close page {num} · {name}',
  'dyn.process.stopping': 'Stopping…',
  'dyn.process.stopAfterPage': 'Stopping after current page finishes…',
  'dyn.process.closedPage': 'Closed {name}.',
  'dyn.process.exportedOcrPart': 'Exported OCR project for {count} page(s). {missing} page(s) have no original text yet and are not in the file. Detect the text on each of them, then export again.',
  'dyn.process.noOcr': 'No page has original text to export yet. Detect the text on each page, then export again.',
  'dyn.process.exportedOcr': 'Exported OCR project for {count} page(s).',
  'dyn.process.needOneImage': 'Select, drop, or paste at least 1 image.',
  'dyn.process.stop': 'Stop',
  'dyn.process.needScript': 'Choose a translation file or paste dialogue in the “Choose image processing model” tab.',
  'dyn.process.paused': 'Paused after {done}/{total} pages. Export ready pages or resume this step.',
  'dyn.process.alreadyDone': 'All {count} selected page(s) are already done. Nothing to repeat.',
  'dyn.process.alreadyTranslated': '{count} page(s) were translated before and stay as they are. To translate a page again, open it, choose “This page” and press the translate button.',
  'dyn.process.noDialogue': 'No dialogue could be read, so nothing was translated. If the pages do have text, check From in Settings.',
  'dyn.process.someSilent': 'No dialogue was found on {count} page(s).',
  'dyn.process.keptEdits': 'Kept edits on {count} page(s) with different settings. Run those pages individually to replace the edits.',
  'dyn.process.remainingDone': 'Finished {total} page(s): processed {done}, skipped {skipped} already complete.',
  'dyn.process.doneCleanup': 'Removed text and inpainted background for {count} page(s).',
  'dyn.process.doneTypeset': 'Opened {count} page(s) in typeset Studio.',
  'dyn.process.noSourceRetranslate': 'This page or box has no source text to retranslate.',
  'dyn.process.needTranslateTab': 'Select Google Translate, API Key, or Index / Hy-MT3 / JVR tab to retranslate.',
  'dyn.process.retranslating': 'Retranslating {done}/{total} box(es)…',
  'dyn.form.openedLzp': 'Opened {count} page(s) from project.',
  'dyn.form.draftRefused': 'The draft of these pages could not be saved automatically. Save the project (.lzp) yourself so that no work is lost.',
  'dyn.process.failedPage': 'page {page}: {message}',
  'dyn.process.someFailed': '{done} of {total} pages are done, {count} failed ({reasons}). Run the step again to retry them.',
  'dyn.form.tooManyPages': 'Studio opens up to {max} pages at a time.',
  'dyn.form.addedImages': 'Added {count} image(s).',
  'dyn.strip.splitting': 'Splitting the long strip {name}…',
  'dyn.strip.failed': 'Could not split the long strip {name}. Cut the image into pages and add it again.',
  'dyn.strip.done': 'Split {strips} long strip(s): {count} pages added.',
  'dyn.strip.rough': 'Split {strips} long strip(s): {count} pages added. {rough} cut(s) found no gap between panels and cross artwork.',
  'dyn.strip.tooManyPages': 'Split into pages, this chapter needs {count} pages and Studio opens up to {max} at a time.',
  'dyn.pdf.unreadPages': 'Some pages of {name} were left out or are missing a picture, because Studio could not read them: {pages}.',
  'dyn.pdf.unreadImages': '{count} picture(s) in {name} could not be read and were not added.',
  'dyn.pdf.orderUnknown': 'The page list of {name} could not be read, so its pages may be in the wrong order.',
  'dyn.form.extracting': 'Extracting images from {name}…',
  'dyn.form.unsupported': 'Only PNG, JPG, WEBP, GIF, AVIF images, ZIP/CBZ/PDF files, LZP projects, or PSD/PSB files are supported.',
  'dyn.form.noExportPages': 'No pages are ready to export.',
  'dyn.form.noExportText': 'There is no text to export.',
  'dyn.form.preparingExport': 'Preparing export…',
  'dyn.form.downloadRequested': 'Download requested.',
  'dyn.export.renderPage': 'Preparing page {page}/{total}…',
  'dyn.export.savePage': 'Saving page {page}/{total}…',
  'dyn.form.savedFolder': 'Saved to the folder {folder}',
  'dyn.library.title': 'Bookshelf',
  'dyn.library.search': 'Find a series or chapter',
  'dyn.library.choose': 'Choose comic folder…',
  'dyn.library.change': 'Change folder…',
  'dyn.library.empty': 'Choose the folder on this computer that holds your comics. Each folder in it is a series; a chapter is a folder of pictures or a CBZ, ZIP or PDF file.',
  'dyn.library.noMatch': 'Nothing found.',
  'dyn.library.gone': 'Could not open this folder: {reason}',
  'dyn.library.tooMany': 'This folder holds too many files. Choose the folder with your comics.',
  'dyn.library.unreadable': 'Windows did not let the app read {count} of the folders in it.',
  'dyn.library.reading': 'Reading the comic folder…',
  'dyn.library.opening': 'Opening {name}…',
  'dyn.library.count': 'Chapters: {count}',
  'dyn.library.done': 'translated: {count}',
  'dyn.library.pages': 'Pages: {count}',
  'dyn.library.translated': 'Translated',
  'dyn.library.untranslated': 'Not translated',
  'dyn.library.markTitle': 'Click to mark as translated or remove the mark',
  'dyn.library.pick': 'Select chapters not translated yet',
  'dyn.library.batch': 'Add to Batch ({count})',
  'dyn.library.replace': 'Studio has {count} pages open. Open this chapter in their place? What you have not saved will be lost.',
  'dyn.library.noApp': 'The bookshelf only works in the Lilyzono app for Windows.',
  'dyn.library.failed': 'Could not read: {reason}',
  'dyn.library.back': '← Back',
  'dyn.library.none': 'The shelf is empty. Drop picture folders or CBZ, ZIP and PDF files here, or find comics online.',
  'dyn.library.badAddress': 'This address does not work. Paste the whole address, starting with https://.',
  'dyn.library.badLogin': 'The server asks for a login, or the name and password are wrong.',
  'dyn.library.webGone': 'It is no longer at this address.',
  'dyn.library.badServer': 'The server answered with error {code}.',
  'dyn.library.noNetwork': 'Could not reach the server: {reason}',
  'dyn.library.webPage': 'This is a web page, not a comic file or an OPDS catalog. The app does not take pictures from web pages.',
  'dyn.library.badFeed': 'There is no OPDS catalog at this address.',
  'dyn.library.noSearch': 'This source cannot be searched.',
  'dyn.library.badFormat': 'There are no comic pages in this file.',
  'dyn.library.rar': 'The app cannot open CBR and RAR yet. Convert the file to CBZ.',
  'dyn.library.large': 'The file is larger than 384 MB.',
  'dyn.library.badName': 'Windows does not accept this name. Choose another one.',
  'dyn.library.disk': 'Could not write to the comic folder: {reason}',
  'dyn.library.cancel': 'Cancel',
  'dyn.library.dismiss': 'Hide',
  'dyn.library.inShelf': 'On the shelf',
  'dyn.library.waiting': 'Waiting',
  'dyn.library.downloading': 'Downloading…',
  'dyn.library.unsupported': 'A format the app cannot open yet',
  'dyn.library.download': 'Download',
  'dyn.library.more': 'Show more',
  'dyn.library.searching': 'Searching…',
  'dyn.library.removeSource': 'Remove source',
  'dyn.library.removeSourceAsk': 'Remove the source {name}? Comics you have downloaded stay on the shelf.',
  'dyn.library.addSource': 'Add a source',
  'dyn.library.addSourceText': 'Paste the address of an OPDS catalog. Komga, Kavita and Calibre have one. A name and password are only needed when the server asks for them; Windows keeps them encrypted on this computer.',
  'dyn.library.address': 'Address',
  'dyn.library.user': 'User name',
  'dyn.library.password': 'Password',
  'dyn.library.add': 'Add',
  'dyn.library.addLink': 'Download from a link',
  'dyn.library.addLinkText': 'Paste a link that leads straight to a CBZ, ZIP or PDF file.',
  'dyn.library.series': 'Series',
  'dyn.library.chapterOptional': 'Chapter (empty for the file name)',
  'dyn.library.downloadLink': 'Download',
  'dyn.library.here': 'On this PC',
  'dyn.library.online': 'Find online',
  'dyn.library.searchWeb': 'Type a title and press Enter',
  'dyn.library.filter': 'Filter',
  'dyn.library.all': 'All',
  'dyn.library.sort': 'Sort',
  'dyn.library.byName': 'By name',
  'dyn.library.byNew': 'Newest first',
  'dyn.library.source': 'Source',
  'dyn.library.allSources': 'All sources',
  'dyn.library.addFiles': 'Add files…',
  'dyn.library.addFolder': 'Add folder…',
  'dyn.library.addSourceButton': 'Add source…',
  'dyn.library.addLinkButton': 'From a link…',
  'dyn.library.explore': 'Open folder',
  'dyn.library.findOnline': 'Find “{words}” online',
  'dyn.library.pickMissing': 'Select chapters not on the shelf',
  'dyn.library.downloadPicked': 'Download ({count})',
  'dyn.library.nothingToAdd': 'There are no pictures or CBZ, ZIP or PDF files to add.',
  'dyn.library.addTitle': 'Add to the shelf',
  'dyn.library.addSeveral': 'Chapters: {count} ({names})',
  'dyn.library.addOne': 'The app copies the comic into your comic folder. The original stays as it is.',
  'dyn.library.seriesOptional': 'Series (empty for the folder names)',
  'dyn.library.firstChapter': 'Chapter 1',
  'dyn.library.chapter': 'Chapter',
  'dyn.library.adding': 'Adding {number}/{count}…',
  'dyn.library.ongoing': 'Ongoing',
  'dyn.library.completed': 'Completed',
  'dyn.library.hiatus': 'On hiatus',
  'dyn.library.cancelled': 'Discontinued',
  'dyn.library.about': 'About the comic',
  'dyn.library.factsFrom': 'Facts from {source}',
  'dyn.library.companionHint': 'Open the official site, then call the Companion: the app translates the text in the window you are reading.',
  'dyn.library.companion': 'Call the Companion',
  'dyn.library.readTranslated': 'Read translated',
  'dyn.library.readHint': 'Opens the original at {site} in your browser. Choose a chapter there and the Companion translates the text on the page.',
  'dyn.library.readFailed': 'Could not open it. If the Companion is scanning a chapter, finish that first and try again.',
  'dyn.library.volumes': 'volumes',
  'dyn.library.telling': 'about it',
  'dyn.library.haveChapters': 'Sites with chapters to read',
  'dyn.library.withoutChapters': 'Sites without chapters:',
  'dyn.library.google': 'Search on Google',
  'dyn.library.googleOriginal': 'Search the original title on Google',
  'dyn.library.googleNote': 'Google shows every site it knows. The app does not check them.',
  'dyn.library.noChapters': 'There are no links to single chapters. Choose the chapter on the official site.',
  'dyn.library.noOfficial': 'No official site with chapters to read was found.',
  'dyn.library.language': 'Language',
  'dyn.library.officialChapters': 'Chapters on official sites: {count}',
  'dyn.library.chapterNumber': 'Chapter {number}',
  'dyn.library.readThere': 'Read on the official site',
  'dyn.library.linkNote': 'Links from MangaDex and AniList, those of official sites only. Some chapters have to be paid for or do not open in every country.',
  'dyn.update.checking': 'Checking for a new version…',
  'dyn.update.latest': 'You have the latest version (v{version}).',
  'dyn.update.failed': 'Could not check for a new version: {reason}',
  'dyn.update.noApp': 'Checking only works in the Lilyzono app for Windows.',
  'dyn.save.noApp': 'Saving as a folder only works in the Lilyzono app for Windows.',
  'dyn.save.failed': 'Could not save: {reason}',
  'dyn.export.packPdf': 'Creating PDF…',
  'dyn.export.packLzp': 'Packing the LZP project…',
  'dyn.form.noDraft': 'No saved draft found to restore.',
  'dyn.room.aria': 'Dialogue box editor overlay',
  'dyn.room.resizeHint': 'Drag a corner to resize the box and text. Hold Shift to keep the aspect ratio.',
  'dyn.room.loadError': 'Could not load box editor. Please try again.',
  'dyn.paint.tooBig': 'Image exceeds browser brush size limit.',
  'dyn.paint.mismatch': 'Paint layer dimensions do not match page size.',
  'dyn.paint.saveError': 'Could not save paint layer.',
  'dyn.paint.pickedColor': 'Picked color {color}.',
  'dyn.paint.cloneSampled': 'Clone sample point set. Drag to stamp artwork.',
  'dyn.paint.cloneNeedSample': 'Hold Alt + Click on the image to pick a clone source first.',

  // Koharu-style Web Studio (Display Switcher, Detect+OCR, On-Canvas Inline Bubble Editor)
  'studio.processAll': 'All pages',
  'appShell.scopeAria': 'Processing scope',
  'appShell.scopePage': 'This page',
  'appShell.scopeAll': 'All pages',
  'appShell.cleanupNote': 'The app works normally without an NVIDIA card. The card only speeds up processing; the quality stays the same. A page takes about 4 seconds with NVIDIA (measured on an RTX 4060) and about 20 seconds without. The first page after opening the app takes longer.',
  'appShell.cudaOffer': 'Download the CUDA pack for NVIDIA cards (about 1.5 GB). Text detection runs about 40% faster.',
  'appShell.cudaDownload': 'Download CUDA pack',
  'appShell.cudaRetry': 'Download CUDA pack again',
  'appShell.cudaProgress': 'Downloading the CUDA pack: {percent}%',
  'appShell.cudaActive': 'Using CUDA on the NVIDIA card.',
  'appShell.cudaFailed': 'Could not download or run CUDA. The app keeps using DirectML.',
  'appShell.openvinoOffer': 'Download the CPU speed-up pack (about 80 MB). Text detection runs faster on machines without a dedicated graphics card.',
  'appShell.openvinoDownload': 'Download CPU speed-up pack',
  'appShell.openvinoRetry': 'Download CPU speed-up pack again',
  'appShell.openvinoProgress': 'Downloading the CPU speed-up pack: {percent}%',
  'appShell.openvinoActive': 'Using the CPU speed-up pack.',
  'appShell.openvinoFailed': 'Could not download or run the CPU speed-up pack. The app keeps running on the CPU as before.',
  'appShell.packRestart': 'Downloaded. Restart the app to use it.',
  'studio.processAllTitle': 'Apply the four actions to all loaded pages; turn off to process the current page',
  'studio.detect': 'Detect & OCR',
  'studio.viewBarAria': 'Display layers',
  'studio.viewRendered': 'Rendered',
  'studio.viewClean': 'Cleaned',
  'studio.viewOriginal': 'Original',
  'studio.viewSplit': 'Compare',
  'studio.compareBarAria': 'Save a comparison picture',
  'studio.compareSave': 'Save as PNG',
  'studio.compareSide': 'Side by side',
  'studio.compareSideTitle': 'Save a PNG with the original and the result side by side',
  'studio.compareSplit': 'Split at the line',
  'studio.compareSplitTitle': 'Save a PNG of one page that changes from the original to the result at the line',
  'studio.compareClose': 'Close compare',
  'studio.compareCloseTitle': 'Close compare (Esc)',
  'studio.viewMask': 'Mask Layer',
  'studio.maskDetect': 'Auto-detect Mask',
  'studio.maskFromBoxes': 'From Boxes',
  'studio.maskDilate': 'Dilate +2px',
  'studio.maskErode': 'Shrink -2px',
  'studio.maskUndo': 'Undo',
  'studio.maskRedo': 'Redo',
  'studio.maskClear': 'Clear Mask',
  'studio.maskOpacity': 'Opacity',
  'studio.maskUndoClean': 'Undo Clean',
  'studio.maskInpaint': 'Inpaint Mask (LaMa)',
  'studio.speed': 'Choose the speed',
  'studio.speedFast': 'Fast',
  'studio.speedFastTime': 'about 1 second a page, with or without a card',
  'studio.speedFastNote': 'As the Companion does: covers the text with the background colour.',
  'studio.speedUltra': 'Ultra',
  'studio.speedUltraTime': 'about 4 seconds a page, 20 without a card',
  'studio.speedUltraNote': 'Separates the strokes and redraws the background.',
  'studio.defaultFont': 'Default dialogue font',
  'studio.defaultFontNote': 'For plain dialogue, in the Companion too. Pages that are open change with it.',
  'studio.defaultFontAuto': 'Automatic',
  'studio.defaultFontSet': 'Default dialogue font: {font}.',
  'studio.defaultFontReset': 'Default dialogue font: automatic.',
  'studio.speedNote': 'Measured on a laptop with an RTX 4060 and pages of 800 × 1149, without the time for translating.',
  'studio.cleanupLocked': 'The cleanup strategy can only be chosen with Ultra.',
  'studio.cleanupStrategy': 'Cleanup strategy',
  'studio.cleanupMedium': 'Without NVIDIA',
  'studio.cleanupKoharu': 'With NVIDIA',
  'studio.cleanupNote': 'Both modes use the same models, so the quality is the same; an NVIDIA card only makes it faster. If the computer has NVIDIA but the browser uses Intel, choose the high-performance GPU for Chrome/Edge in Windows Settings → System → Display → Graphics, then reopen the browser.',
  'studio.toolMaskTitle': 'Mask brush (M)',
  'studio.toolMaskAria': 'Mask brush (M)',
  'studio.toolMaskEraseTitle': 'Mask eraser (X)',
  'studio.toolMaskEraseAria': 'Mask eraser (X)',
  'studio.toolMaskRectTitle': 'Box mask tool (K)',
  'studio.toolMaskRectAria': 'Box mask tool (K)',
  'studio.toolCloneTitle': 'Clone Stamp (S · Alt+Click to sample)',
  'studio.toolCloneAria': 'Clone Stamp (S)',
  'studio.undoTitle': 'Undo (Ctrl+Z)',
  'studio.redoTitle': 'Redo (Ctrl+Y)',
  'studio.toggleBoxes': 'Boxes overlay',
  'studio.toggleBoxesTitle': 'Show/hide interactive bubble boxes overlay (H)',
  'dialog.shortcutViewLayers': 'Switch view layer: Rendered / Cleaned / Original / Compare / Mask Layer',
  'dialog.shortcutCompare': 'While comparing: move the divider (hold Shift for bigger steps)',
  'dialog.shortcutMaskTools': 'Mask brush / Mask eraser / Box mask tool (hold Shift for straight line)',
  'dialog.shortcutBrushSize': 'Decrease / increase brush size (or Shift + scroll wheel)',
  'dialog.shortcutPaintPro': 'Eyedropper / Clone sample / Straight brush stroke',
  'dialog.shortcutCanvasTools': 'Box editor / Brush / Eraser / Clone Stamp',
  'dialog.shortcutToggleBoxes': 'Show / hide dialogue box overlay on canvas',
  'dialog.shortcutInlineEdit': 'Open inline text editor right on the canvas bubble',
  'dialog.shortcutNudgeBox': 'Nudge selected box position (hold Shift for 10px)',
  'dialog.shortcutCycleBox': 'Cycle to next / previous dialogue box',
  'dyn.inline.boxBadge': 'Box #{num}',
  'dyn.inline.placeholder': 'Enter translation…',
  'dyn.inline.done': 'Done',
  'dyn.inline.sizeMinus': 'Decrease font size',
  'dyn.inline.sizePlus': 'Increase font size',
  'dyn.inline.sizeAuto': 'Auto-fit font size',
  'dyn.inline.presetPrompt': 'Preset…',
  'dyn.inline.toggleVis': 'Hide / Show text',
  'dyn.inline.retranslate': 'Retranslate box',
  'dyn.inline.delete': 'Delete box',
  'dyn.session.viewCleanUnavailable': 'This page does not have an inpainted clean layer yet.',
  'dyn.session.maskDetecting': 'Scanning text to build Mask…',
  'dyn.session.maskRestoreFailed': 'Could not read the saved mask. Run auto-detection again or load a block mask.',
  'dyn.session.maskReady': 'Mask ready. Paint / erase Mask strokes then click Inpaint Mask.',
  'dyn.session.maskNeedBrush': 'Auto-detect or brush a Mask over text before inpainting.',
  'dyn.session.maskInpainting': 'Inpainting masked regions with LaMa…',
  'dyn.session.maskInpainted': 'Inpainted {count} masked region(s) with LaMa.',
  'dyn.session.maskFastCleaned': 'Fast-cleaned {count} flat region(s) via WASM.',
  'dyn.session.maskToneCleaned': 'Instant cleaned {count} masked region(s) via WASM (flat + halftone screentone).',
  'dyn.session.maskGradientCleaned': 'Instant cleaned {count} masked region(s) via WASM & Telea FMM (no LaMa needed).',
  'dyn.session.maskCleanUndone': 'Restored previous clean background layer.',
  'dyn.session.maskNoBoxes': 'No dialogue boxes available to fill Mask.',
  'dyn.inspector.autoContrast': 'Auto Contrast',
  'dyn.inspector.batchContrast': 'Auto Contrast All',
  'dyn.inspector.batchContrastDone': 'Auto-contrasted {count} dialogue box(es).',
  'dyn.inspector.presetSave': '+ Save Preset',
  'dyn.inspector.presetSaveName': 'Preset name…',
  'dyn.inspector.presetSaveOk': 'Save',
  'dyn.inspector.presetSaved': 'Saved style preset "{name}".',
  'dyn.inspector.retranslatePronoun': 'Swap Pronouns',
  'dyn.inspector.styleUppercase': 'UPPERCASE',
  'dyn.inspector.styleLetterSpacing': 'Tracking (px)',
  'dyn.inspector.styleVertical': 'Vertical text',
  'dyn.inspector.styleFillEnd': 'Gradient end',
  'dyn.inspector.styleCurve': 'Arc curve',
  'dyn.inspector.gradientToggle': 'Enable gradient color',
  'dyn.inspector.sizeAutoTitle': 'Reset to auto-fit font size',
  'dyn.inspector.presetDialogue': 'Dialogue',
  'dyn.inspector.presetMangaVi': 'Vietnamese manga',
  'dyn.inspector.presetManga': 'Manga dialogue',
  'dyn.inspector.presetThought': 'Thought',
  'dyn.inspector.presetNarration': 'Narration',
  'dyn.inspector.presetShout': 'Shout',
  'dyn.inspector.presetDark': 'Dark BG',
  'dyn.inspector.presetSfx': 'SFX',
  'dyn.process.prepDetect': 'Detecting speech balloons & running OCR…',
  'dyn.process.doneDetect': 'Detected & read dialogue boxes for {count} page(s). Double-click any box or type in Dialogue panel to translate.',
};

let currentLang: UiLanguage = 'vi';
const langListeners = new Set<(lang: UiLanguage) => void>();

let firstRun = false;

/** Whether this is the first start of Lilyzono on this computer. */
export function isFirstRun(): boolean {
  return firstRun;
}

/**
 * The saved choice; without one, the system's language. Anything Lilyzono has
 * already stored means someone who used it before it followed the system, and
 * they keep the Vietnamese interface they had.
 */
function readLanguage(): UiLanguage {
  const system: UiLanguage = (() => {
    const languages = globalThis.navigator?.languages ?? [];
    return !languages.length || languages.some(language => /^vi\b/i.test(language)) ? 'vi' : 'en';
  })();
  try {
    const storage = globalThis.localStorage;
    const saved = storage?.getItem?.(UI_LANGUAGE_STORAGE_KEY);
    if (saved === 'en' || saved === 'vi') return saved;
    firstRun = !Object.keys(storage ?? {}).some(key => /^lilyzono[._]/.test(key));
    const language = firstRun ? system : 'vi';
    storage?.setItem?.(UI_LANGUAGE_STORAGE_KEY, language);
    return language;
  } catch {
    return system;
  }
}

export function getUiLanguage(): UiLanguage {
  return currentLang;
}

export function t(key: string, viFallback: string): string {
  if (currentLang === 'en' && Object.hasOwn(EN_UI_STRINGS, key)) {
    return EN_UI_STRINGS[key];
  }
  return viFallback;
}

/** Format a localized template with `{name}` placeholders cleanly while keeping Vietnamese exact by default. */
export function tf(
  key: string,
  viTemplate: string,
  vars?: Record<string, string | number>,
): string {
  const base = t(key, viTemplate);
  if (!vars) return base;
  return base.replace(/\{(\w+)\}/g, (_, k) =>
    Object.hasOwn(vars, k) ? String(vars[k]) : `{${k}}`,
  );
}

interface MessagePattern { matches: RegExp; english: string }
let messagePatterns: MessagePattern[] | undefined;

/** EN_MESSAGES templates as patterns, the one with the most fixed text first. */
function compiledMessages(): MessagePattern[] {
  const fixedLength = (template: string) => template.replace(/\{\d\}/g, '').length;
  return messagePatterns ??= Object.entries(EN_MESSAGES)
    .filter(([vi]) => /\{\d\}/.test(vi))
    .sort(([a], [b]) => fixedLength(b) - fixedLength(a))
    .map(([vi, english]) => ({
      matches: new RegExp(`^${vi.split(/\{\d\}/).map(text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([^]*?)')}$`),
      english,
    }));
}

/**
 * The English for a message that reaches the interface as finished Vietnamese
 * text: errors from the Rust core and the workers, which do not know the
 * interface language, and progress lines, which other code reads before they
 * are shown. Called where a message is put on screen. Text without an entry in
 * EN_MESSAGES, such as a page name or a server's reply, stays as it is.
 */
export function localize(message: string): string {
  // Every Vietnamese message has at least one letter outside ASCII.
  if (currentLang !== 'en' || !/[^\x00-\x7f]/.test(message)) return message;
  if (Object.hasOwn(EN_MESSAGES, message)) return EN_MESSAGES[message];
  for (const { matches, english } of compiledMessages()) {
    const values = matches.exec(message)?.slice(1);
    if (values) return english.replace(/\{(\d)\}/g, (_, index) => localize(values[Number(index)] ?? ''));
  }
  return message;
}

/** Shows a fixed Vietnamese label in the interface language, and again whenever applyUiLanguage runs. */
export function setLabel<T extends HTMLElement>(el: T, vi: string): T {
  el.dataset.i18n = '';
  el.dataset.i18nVi = vi;
  el.textContent = localize(vi);
  return el;
}

/** Subscribe to UI language changes (`vi` ↔ `en`), until `signal` is aborted or the returned function is called. */
export function onUiLanguageChange(listener: (lang: UiLanguage) => void, signal?: AbortSignal): () => void {
  const stop = (): void => { langListeners.delete(listener); };
  langListeners.add(listener);
  signal?.addEventListener('abort', stop, { once: true });
  return stop;
}

function updateToggleButton(root: Document | HTMLElement): void {
  const btn =
    typeof (root as Document).getElementById === 'function'
      ? (root as Document).getElementById('ui-lang-toggle')
      : maybeById('ui-lang-toggle');
  if (!btn) return;
  const isEn = currentLang === 'en';
  btn.textContent = isEn ? 'VI' : 'EN';
  btn.setAttribute('aria-pressed', String(isEn));
  btn.setAttribute(
    'aria-label',
    isEn ? 'Chuyển giao diện sang Tiếng Việt' : 'Switch interface to English',
  );
  btn.title = isEn ? 'Chuyển giao diện sang Tiếng Việt' : 'Switch UI to English';
}

/**
 * What markup can have translated, and where its Vietnamese original is kept.
 * An attribute with a value names a key of EN_UI_STRINGS; an empty one looks
 * the Vietnamese text itself up in EN_MESSAGES.
 */
const TRANSLATED_PARTS: ReadonlyArray<{
  attribute: string;
  key: string;
  original: string;
  read: (el: HTMLElement) => string;
  write: (el: HTMLElement, text: string) => void;
}> = [
  {
    attribute: 'data-i18n', key: 'i18n', original: 'i18nVi',
    read: el => el.textContent ?? '',
    write: (el, text) => { el.textContent = text; },
  },
  {
    attribute: 'data-i18n-placeholder', key: 'i18nPlaceholder', original: 'i18nPlaceholderVi',
    read: el => (el as HTMLInputElement).placeholder ?? '',
    write: (el, text) => { (el as HTMLInputElement).placeholder = text; },
  },
  {
    attribute: 'data-i18n-title', key: 'i18nTitle', original: 'i18nTitleVi',
    read: el => el.title ?? '',
    write: (el, text) => { el.title = text; },
  },
  {
    attribute: 'data-i18n-aria', key: 'i18nAria', original: 'i18nAriaVi',
    read: el => el.getAttribute('aria-label') ?? '',
    write: (el, text) => el.setAttribute('aria-label', text),
  },
];

/** Applies current UI language (`vi` or `en`) cleanly across annotated DOM elements without losing original text. */
export function applyUiLanguage(root: Document | HTMLElement = document): void {
  const doc = root.ownerDocument || (root as Document);
  if (doc?.documentElement) {
    doc.documentElement.lang = currentLang;
  }
  if (doc && typeof doc.title === 'string') {
    if (!doc.documentElement?.dataset?.lilyzonoTitleVi && doc.title) {
      if (doc.documentElement?.dataset) doc.documentElement.dataset.lilyzonoTitleVi = doc.title;
    }
    const viTitle = doc.documentElement?.dataset?.lilyzonoTitleVi || doc.title;
    doc.title = currentLang === 'en' ? EN_UI_STRINGS['page.title'] : viTitle;
  }

  for (const { attribute, key, original, read, write } of TRANSLATED_PARTS) {
    for (const el of Array.from(root.querySelectorAll?.<HTMLElement>(`[${attribute}]`) ?? [])) {
      const id = el.dataset[key];
      if (id === undefined) continue;
      const vi = el.dataset[original] ??= read(el);
      write(el, id ? t(id, vi) : localize(vi));
    }
  }

  updateToggleButton(root);
  const picker = root.querySelector?.<HTMLSelectElement>('#ui-language');
  if (picker) picker.value = currentLang;
}

export function setUiLanguage(lang: UiLanguage, root: Document | HTMLElement = document): UiLanguage {
  currentLang = lang === 'en' ? 'en' : 'vi';
  try {
    globalThis.localStorage?.setItem?.(UI_LANGUAGE_STORAGE_KEY, currentLang);
  } catch {
    // Ignore storage errors in restricted contexts.
  }
  applyUiLanguage(root);
  for (const listener of langListeners) {
    try {
      listener(currentLang);
    } catch {}
  }
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent?.(new CustomEvent('lilyzono:langchange', { detail: { lang: currentLang } }));
  }
  return currentLang;
}

export function toggleUiLanguage(root: Document | HTMLElement = document): UiLanguage {
  const next = setUiLanguage(currentLang === 'vi' ? 'en' : 'vi', root);
  return next;
}

export function setupUiLanguageToggle(root: Document | HTMLElement = document): void {
  currentLang = readLanguage();
  applyUiLanguage(root);
  const picker = root.querySelector?.<HTMLSelectElement>('#ui-language');
  picker?.addEventListener('change', () => {
    if (picker.value === 'vi' || picker.value === 'en') setUiLanguage(picker.value, root);
  });
  const btn =
    typeof (root as Document).getElementById === 'function'
      ? (root as Document).getElementById('ui-lang-toggle')
      : maybeById('ui-lang-toggle');
  btn?.addEventListener('click', () => {
    toggleUiLanguage(root);
  });
}
