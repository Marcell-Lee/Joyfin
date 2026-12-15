import {
  bookRemovalActionLabel,
  createShelfBookActionMenu,
  createShelfBookRemovalDialog,
  initShelfImportMenu,
  renderShelfBooks,
  shelfSelection,
  updateShelfLead,
} from './shelf.js';
import { createShelfCovers } from './shelf-covers.js';
import { createCatalogController } from './catalog.js';
import { createReaderProfileClient, DEFAULT_LANGUAGE_DEPTH, LANGUAGE_DEPTH_LABELS } from './reader-profile.js';
import { createPublicAccount, publicApiRequest, publicPreviewConfig } from './public-account.js';
import { createGuestGuide, exampleQuestion, exampleReply, guideExplanation, guideQuote } from './guest-guide.js';
import { readGuestModel, saveGuestModel, testGuestModel } from './guest-model.js';
import { createGuestModelSettings } from './guest-model-settings.js';
import { chatExplanationId, claimChatTurn, getChat, listChat, recentChatTurns, saveChat } from './chat-history.js';
import { renderChatMarkdown } from './chat-markdown.js';
import './build-refresh.js';
import { initReaderSearch } from './reader-search.js';
import { initReaderWorkspace } from './reader-workspace.js';
import './vendor/foliate/view.js';
import { openDocument } from './document-formats.js';
import { additionalDocumentTypes, convertDocumentForImport, createArticleEpub, inspectImport } from './import-content.js';
import { saveGuestImportedBook } from './guest-reading.js';
import {
  forwardReadingWindow,
  locatePassage,
  overlapsVisible,
  pageSentenceTargets,
  pageText,
  selectionAnalysisTarget,
  selectionChatContext,
} from './page-text.js';
import {
  isNoteReference,
  noteReferenceRange,
  readFootnote,
  readRangeFootnotes,
  withParagraphFootnotes,
} from './footnotes.js';
import {
  captureSelection,
  comparePersonalAnnotations,
  normalizeAnnotationText,
  personalAnnotationKey,
  placeSelectionToolbar,
} from './personal-annotations.js';

const $ = id => document.getElementById(id);
const shelfCovers = createShelfCovers({ openDocument });
const viewport = $('viewport');
const stage = $('stage');
const note = $('note');
const toc = $('toc');
const tocPane = $('toc-pane');
const tocTab = $('toc-tab');
const notesTab = $('notes-tab');
const readerPage = $('reader');
const appWorkspace = $('app-workspace');
const appPageView = $('app-page-view');
const catalogPage = $('catalog');
const bookWindow = $('book-window');
const readerTools = $('reader-tools');
const selectionTools = $('selection-tools');
const unsavedFishEntries = new Map();
const personalMarkMenu = $('personal-mark-menu');
const personalNote = $('personal-note');
const personalNoteForm = $('personal-note-form');
const bookNotes = $('book-notes');
const toolPanels = [
  [$('reader-appearance'), $('reader-type')],
  [$('toc-toggle'), toc],
  [$('reader-search'), $('reader-search-panel')],
];
const modelSettings = $('model-settings');
const me = $('me');
const mePanels = [...me.querySelectorAll('[data-me-panel]')];
const meNavigation = [...me.querySelectorAll('[data-me-view]')];
$('me-avatar').append($('fish-avatar').content.cloneNode(true));
const readerProfilePrompt = $('reader-profile-prompt');
const bookSettings = $('book-settings');
const importReview = $('import-review');
const articleImport = $('article-import');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const maxFileSize = 40 * 1024 * 1024;
const clientBuild = document.querySelector('meta[name="easy2read-build"]')?.content || '';
const publicConfig = publicPreviewConfig();
const guestReading = Boolean(publicConfig?.guestReading);
const mobileInstall = Boolean(publicConfig?.mobileInstall);
const eInk = publicConfig?.eInk === true;
const volumeKeys = $('eink-volume');
const boldText = $('eink-bold');
let publicGenerationAuthorized = false;
let guestProgressError = '';
if (publicConfig) document.documentElement.dataset.appMode = 'public-preview';
let active;
let opening = 0;
let closingTimer;
let font = Math.max(15, Math.min(32, Number(localStorage.getItem('reader-font')) || 20));
const readerFonts = [
  { id: 'serif', label: '宋体', names: ['Songti SC', 'SimSun', 'Noto Serif CJK SC', 'Noto Serif SC', 'STSong'] },
  { id: 'sans', label: '黑体', names: ['PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Noto Sans SC', 'Heiti SC', 'SimHei'] },
  { id: 'kai', label: '楷体', names: ['Kaiti SC', 'KaiTi', 'STKaiti'] },
  { id: 'fang', label: '仿宋', names: ['FangSong', 'STFangsong', 'FangSong_GB2312'] },
  { id: 'latin', label: '更多字体', names: ['Georgia', 'Times New Roman', 'Arial', 'Verdana'] },
];
const readerPaper = {
  original: {
    day: {
      paper: '#f8f7f2', ink: '#30302d', workspace: '#e9e7df', chat: '#efede6',
      reply: '#fbfaf5', question: '#e2eaed', input: '#f8f7f2',
    },
    night: {
      paper: '#232522', ink: '#e5e7dd', workspace: '#181b17', chat: '#20241f',
      reply: '#2c312a', question: '#2d3c43', input: '#252b25',
    },
  },
  warm: {
    day: {
      paper: '#f4ead6', ink: '#3e3122', workspace: '#e9ddc2', chat: '#efe4cd',
      reply: '#faf1de', question: '#e1e9e5', input: '#f8efdb',
    },
    night: {
      paper: '#2c261e', ink: '#efe0c7', workspace: '#201a14', chat: '#27221b',
      reply: '#372f24', question: '#333d3c', input: '#30291f',
    },
  },
  gray: {
    day: {
      paper: '#eceeec', ink: '#293330', workspace: '#dde3e1', chat: '#e5ebe9',
      reply: '#f3f6f5', question: '#dce8ec', input: '#edf2f1',
    },
    night: {
      paper: '#252a2c', ink: '#dbe4e4', workspace: '#1a1e20', chat: '#22282a',
      reply: '#2e3638', question: '#2b3d47', input: '#293134',
    },
  },
};
const readerSpacing = {
  'reader-line-height': { tight: 1.55, standard: 1.85, loose: 2.12 },
  'reader-letter-spacing': { tight: '-0.025em', standard: 'normal', loose: '0.075em' },
  'reader-page-margin': { tight: 14, standard: 26, loose: 42 },
};
const appearanceLabels = { day: '白天', night: '夜晚' };
const appearanceStorage = 'app-appearance';
const getReaderChoice = (key, options, fallback) => {
  const value = localStorage.getItem(key);
  return options.includes(value) ? value : fallback;
};
let fontFamily = localStorage.getItem('reader-font-family') || 'book';
let fontCategory = localStorage.getItem('reader-font-category') || fontFamily;
let installedReaderFonts;
let paperTheme = getReaderChoice('reader-paper', Object.keys(readerPaper), 'original');
let appearanceMode = initialAppearanceMode();
if (eInk) {
  appearanceMode = 'day';
  paperTheme = 'original';
  readerPaper.original.day = {
    paper: '#fff', ink: '#000', workspace: '#fff', chat: '#fff',
    reply: '#fff', question: '#eee', input: '#fff',
  };
}

function initialAppearanceMode() {
  const app = localStorage.getItem(appearanceStorage);
  const reader = localStorage.getItem('reader-light-mode');
  if (Object.hasOwn(appearanceLabels, app)) return app;
  if (app === 'light') return 'day';
  if (app === 'dark') return 'night';
  if (app === 'system' || reader === 'system') {
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day';
  }
  return reader === 'day' ? 'day' : 'night';
}
const spacing = Object.fromEntries(Object.entries(readerSpacing).map(([key, values]) =>
  [key, getReaderChoice(key, Object.keys(values), 'standard')]));

function readerPalette() {
  return { scheme: appearanceMode, colors: readerPaper[paperTheme][appearanceMode] };
}

function readerFontOptions() {
  if (installedReaderFonts) return installedReaderFonts;
  const canvas = document.createElement('canvas');
  canvas.width = 330;
  canvas.height = 42;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const fingerprint = (font, sample) => {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.font = '24px ' + font;
    context.fillText(sample, 1, 31);
    return context.getImageData(0, 0, canvas.width, canvas.height).data;
  };
  installedReaderFonts = [{ id: 'book', category: 'book', label: '跟随原书' }];
  if (!context) return installedReaderFonts;
  for (const group of readerFonts) {
    const sample = group.id === 'latin' ? 'Sphinx 24% jMW' : '山間有風，月照長河。';
    const fallback = fingerprint('monospace', sample);
    const available = group.names.filter(name =>
      fingerprint(JSON.stringify(name) + ', monospace', sample).some((pixel, index) => pixel !== fallback[index]));
    for (const [index, name] of available.entries()) {
      installedReaderFonts.push({
        id: name, category: group.id, name,
        label: index === 0 && group.id !== 'latin' ? group.label + ' · ' + name : name,
      });
    }
  }
  return installedReaderFonts;
}

function selectedReaderFont() {
  const options = readerFontOptions();
  return options.find(option => option.id === fontFamily) ??
    options.find(option => option.category === fontCategory) ?? options[0];
}

let pageTurnMode = getReaderChoice('reader-turn-mode', ['auto', 'horizontal', 'vertical'], 'auto');
let columnPreference = localStorage.getItem('reader-columns');
if (!['auto', 'one', 'two'].includes(columnPreference)) columnPreference = 'auto';
const chatFontSizes = ['14', '16', '18', '20', '22'];
let chatFont = localStorage.getItem('fish-font-size');
if (!chatFontSizes.includes(chatFont)) chatFont = '16';
const fishDisplayModes = ['chat', 'bubble', 'hidden'];
let fishDisplayMode = localStorage.getItem('fish-display-mode');
if (!fishDisplayModes.includes(fishDisplayMode)) fishDisplayMode = eInk ? 'bubble' : 'chat';
let fishDisplayMenuTrigger;

function syncFishButtonState() {
  const open = $('fish-open');
  const loading = Boolean(active?.loadingVersion != null && !active.catalogPreview);
  open.setAttribute('aria-busy', String(loading));
  if (loading) {
    open.title = '正在生成本页会意';
    open.setAttribute('aria-label', '正在生成本页会意');
  } else {
    open.title = fishDisplayMode === 'hidden' ? '打开伴读显示设置' : '伴读';
    open.setAttribute('aria-label', fishDisplayMode === 'hidden' ? '打开伴读显示设置' : '打开伴读聊天');
  }
}

function syncFishDisplayMenu() {
  const menu = $('fish-display-menu');
  for (const item of menu.querySelectorAll('[data-fish-display]')) {
    item.setAttribute('aria-checked', String(item.dataset.fishDisplay === fishDisplayMode));
  }
  const chatOpen = !$('fish-chat').hidden;
  $('fish-chat-collapse').hidden = !chatOpen;
  $('fish-chat-menu').setAttribute('aria-expanded', String(!menu.hidden));
  const label = fishDisplayMode === 'hidden' ? '伴读已隐藏' :
    fishDisplayMode === 'bubble' ? '伴读使用句旁弹窗' : '伴读使用聊天窗口';
  const open = $('fish-open');
  open.dataset.fishDisplayState = label;
  if (fishDisplayMode === 'hidden') {
    open.setAttribute('aria-controls', 'fish-display-menu');
    open.setAttribute('aria-haspopup', 'menu');
    open.setAttribute('aria-expanded', String(!menu.hidden));
  } else {
    open.setAttribute('aria-controls', 'fish-chat');
    open.removeAttribute('aria-haspopup');
    open.setAttribute('aria-expanded', String(!$('fish-chat').hidden));
  }
  syncFishButtonState();
}

function closeFishDisplayMenu({ restoreFocus = false } = {}) {
  const menu = $('fish-display-menu');
  const trigger = fishDisplayMenuTrigger;
  if (menu.hidden) return;
  menu.hidden = true;
  fishDisplayMenuTrigger = undefined;
  document.removeEventListener('pointerdown', onFishDisplayMenuPointer, true);
  document.removeEventListener('keydown', onFishDisplayMenuKey, true);
  syncFishDisplayMenu();
  if (restoreFocus) trigger?.focus({ preventScroll: true });
}

function openFishDisplayMenu(trigger) {
  const menu = $('fish-display-menu');
  if (!menu.hidden) {
    closeFishDisplayMenu({ restoreFocus: true });
    return;
  }
  fishDisplayMenuTrigger = trigger;
  menu.hidden = false;
  const rect = trigger.getBoundingClientRect();
  const width = Math.min(260, window.innerWidth - 24);
  const right = Math.max(12, Math.min(window.innerWidth - rect.right, window.innerWidth - width - 12));
  menu.style.top = `${Math.max(12, rect.bottom + 6)}px`;
  menu.style.right = `${right}px`;
  syncFishDisplayMenu();
  const selected = menu.querySelector('[data-fish-display][aria-checked="true"]') ??
    menu.querySelector('button:not([hidden])');
  selected?.focus({ preventScroll: true });
  document.addEventListener('pointerdown', onFishDisplayMenuPointer, true);
  document.addEventListener('keydown', onFishDisplayMenuKey, true);
}

function onFishDisplayMenuPointer(event) {
  if ($('fish-display-menu').contains(event.target) || fishDisplayMenuTrigger?.contains(event.target)) return;
  closeFishDisplayMenu();
}

function onFishDisplayMenuKey(event) {
  const menu = $('fish-display-menu');
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeFishDisplayMenu({ restoreFocus: true });
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = [...menu.querySelectorAll('button:not([hidden])')];
  if (!items.length) return;
  event.preventDefault();
  event.stopPropagation();
  const index = items.indexOf(document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
    event.key === 'ArrowDown' ? (index + 1) % items.length :
      (index <= 0 ? items.length : index) - 1;
  items[next].focus({ preventScroll: true });
}

function setFishDisplayMode(mode) {
  if (!fishDisplayModes.includes(mode)) return;
  const changed = mode !== fishDisplayMode;
  const trigger = fishDisplayMenuTrigger;
  fishDisplayMode = mode;
  localStorage.setItem('fish-display-mode', mode);
  if (mode !== 'chat' && !$('fish-chat').hidden) {
    localStorage.setItem('fish-chat-open', 'false');
    closeFishChat();
  }
  if (mode !== 'bubble' && openNoteCfi) closeNote();
  if (mode === 'hidden') localStorage.setItem('fish-chat-open', 'false');
  if (mode === 'chat' && changed && active && $('fish-chat').hidden) {
    localStorage.setItem('fish-chat-open', 'true');
    openFishChat(active);
  }
  closeFishDisplayMenu();
  syncFishDisplayMenu();
  if (fishDisplayMode === 'hidden' || fishDisplayMode === 'bubble') {
    $('fish-open').focus({ preventScroll: true });
  } else if (trigger?.isConnected) {
    trigger.focus({ preventScroll: true });
  } else {
    $('fish-open').focus({ preventScroll: true });
  }
}
let candidateNoteKey;
let toolsTimer;
let pointerAtTop = false;
let previousFocus;
let openNoteCfi;
let openNoteItem;
let noteFeedback;
let noteGeometry;
const noteFeedbackWrites = new Map();
const progressWrites = new Map();
let settingsVersion = 0;
let settingsSave;
let bookSettingsSession;
const bookSettingsWrites = new Map();
let noteHighlight;
let personalSelection;
let personalEditor;
let personalMarkMenuAnnotation;
let personalUndo;
let supplementUndo;
let notesReturnState;
let notesLoadVersion = 0;
let importSession;
let articleRequest;
let catalogController;
let catalogRestoreState = null;
let shelfScrollTop = 0;
let shelfBooks = [];
const importTypes = {
  narrative: '小说或叙事作品', science: '科普', paper: '论文或研究报告',
  reference: '教材或参考资料', other: '其他', unknown: '待确认',
};
const bookRoutePattern = /^#book=(sample|[a-f0-9]{64})$/;
const catalogPreviewStorage = 'easy2read-catalog-preview';

function storeCatalogPreview(record) {
  if (!record?.catalogPreview) return;
  try { sessionStorage.setItem(catalogPreviewStorage, JSON.stringify(record)); } catch {}
}

function savedCatalogPreview(id) {
  try {
    const record = JSON.parse(sessionStorage.getItem(catalogPreviewStorage) || 'null');
    return record?.catalogPreview && record.id === id ? record : null;
  } catch {
    return null;
  }
}

function clearCatalogPreview(id = null) {
  try {
    if (id) {
      const record = JSON.parse(sessionStorage.getItem(catalogPreviewStorage) || 'null');
      if (record?.id !== id) return;
    }
    sessionStorage.removeItem(catalogPreviewStorage);
  } catch {}
}

function bookIdFromHash(hash = location.hash) {
  return bookRoutePattern.exec(hash)?.[1] || null;
}

function routeFromHash(hash = location.hash) {
  const bookId = bookIdFromHash(hash);
  if (bookId) return { page: 'reader', bookId };
  if (hash === '#catalog') return { page: 'catalog', bookId: null };
  return { page: 'shelf', bookId: null };
}

function writeRoute(hash, target, historyApi, { mode = 'replace', state = historyApi.state } = {}) {
  const url = new URL(target.href);
  url.hash = hash;
  const method = mode === 'push' ? 'pushState' : 'replaceState';
  historyApi[method](state, '', url.pathname + url.search + url.hash);
}

function setBookRoute(id, target = location, historyApi = history, options) {
  if (id !== null && !/^(?:sample|[a-f0-9]{64})$/.test(id)) {
    throw new Error('Invalid book route');
  }
  writeRoute(id ? 'book=' + id : '', target, historyApi, options);
}

function setPageRoute(page, target = location, historyApi = history, options) {
  if (!['shelf', 'catalog'].includes(page)) throw new Error('Invalid page route');
  writeRoute(page === 'catalog' ? 'catalog' : '', target, historyApi, options);
}

function setPageNavigation(page) {
  for (const [id, value] of [['nav-shelf', 'shelf'], ['nav-catalog', 'catalog']]) {
    $(id).setAttribute('aria-current', value === page ? 'page' : 'false');
  }
  $('nav-me').setAttribute('aria-current', 'false');
  document.title = `${page === 'catalog' ? '书城' : '书架'} · 鱼悦读 · Joyfin`;
}

async function api(path, options = {}) {
  if (publicConfig?.guestReading) {
    return publicApiRequest(path, options, publicConfig, { allowGeneration: true });
  }
  if (publicConfig) {
    let generationRequest = false;
    if (publicGenerationAuthorized && /\/api\/books\/sample\/(?:supplements|sentence-supplements|paragraph-supplements|manual-supplements)$/.test(path)) {
      try {
        generationRequest = JSON.parse(options.body || '{}').generate === true;
      } catch {}
    }
    try {
      return await publicApiRequest(path, options, publicConfig, {
        allowGeneration: publicGenerationAuthorized,
      });
    } catch (error) {
      if (error.status === 401 && publicAccount) {
        publicAccount.clear();
        void publicAccount.ensureSignedIn();
      }
      throw error;
    } finally {
      if (generationRequest) publicGenerationAuthorized = false;
    }
  }
  const headers = new Headers(options.headers);
  if (clientBuild) headers.set('X-Easy2Read-Build', clientBuild);
  const response = await fetch(path, { ...options, headers });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw Object.assign(new Error(payload.error || '操作失败，请重试。'), {
      status: response.status,
      payload,
    });
  }
  return response.json();
}

const sendJson = (path, method, value, keepalive = false, signal, onBatch) => api(path, {
  method, keepalive, signal, onBatch,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(value),
});
const readerProfile = createReaderProfileClient(api);
const publicAccount = publicConfig && !publicConfig.guestReading ? createPublicAccount({
  button: $('public-account-button'),
  dialog: $('public-account'),
  config: publicConfig,
  onChange: ({ signedIn }) => {
    readerPage.dataset.publicAccount = signedIn ? 'signed-in' : 'guest';
    if (signedIn || !active) return;
    active.version += 1;
    active.manualPending = false;
    active.fishRequest?.abort();
    active.fishRequest = null;
    active.fishMessages?.clear();
    active.fishTurns = [];
    active.fishContext = undefined;
    $('fish-messages').replaceChildren();
    closeFishChat();
    closeNote(true);
    for (const [key, item] of active.items) {
      if (item.origin !== 'manual') continue;
      active.items.delete(key);
      void active.view.deleteAnnotation({ value: item.cfi, key }).catch(() => {});
    }
    active.manualSections?.clear();
  },
}) : null;
const guestGuide = guestReading && !mobileInstall ? createGuestGuide({
  onReplay: () => {
    me.close();
    void showShelf();
  },
  input: $('fish-input'),
  updateComposer: updateFishComposer,
}) : null;
if (guestGuide) {
  $('guest-profile').hidden = false;
  $('guest-guide-replay').onclick = () => guestGuide.replay();
  $('guest-login').onclick = () => {
    const detail = $('guest-login-detail');
    detail.hidden = !detail.hidden;
    $('guest-login').setAttribute('aria-expanded', String(!detail.hidden));
  };
}
$('file').accept += ',' + additionalDocumentTypes;
if (publicConfig) {
  if (mobileInstall) {
    $('me-guest-ai').querySelector('small').textContent = '模型、接口地址、个人密钥和自动洞察范围';
  }
  if (publicConfig.guestReading) {
    $('file').accept = '.epub,.pdf,application/epub+zip,application/pdf,' + additionalDocumentTypes;
    $('analyze-article').textContent = '继续';
  } else {
    for (const id of ['import', 'import-article', 'shelf-import-control']) $(id).hidden = true;
  }
  for (const id of [
    'model-settings-button',
    'reader-profile-heading',
    'app-model-heading',
    'me-feedback',
  ]) $(id).hidden = true;
  $('reader-profile-heading').closest('section').hidden = true;
  $('app-model-heading').closest('section').hidden = true;
}
let readerProfilePromptResolve;
let readerProfilePromptPromise;

function recordActivity(action, bookId, details = {}) {
  void sendJson('/api/activity', 'POST', { action, bookId, ...details }, true).catch(() => {});
}

function randomAnnotationId() {
  return [...crypto.getRandomValues(new Uint8Array(32))]
    .map(value => value.toString(16).padStart(2, '0')).join('');
}

function personalAnnotations(session = active) {
  return [...(session?.personalItems?.values() ?? [])].sort(comparePersonalAnnotations);
}

function supplementMarkKey(item) {
  if (item.markKey) return item.markKey;
  const origin = item.origin === 'manual' ? 'manual' : 'auto';
  const cfi = supplementCfi(item);
  const identity = item.supplementKey ||
    (item.analysisId ? [item.analysisId, item.id].filter(Boolean).join(':') : cfi);
  return `ai-${origin}:${identity || 'unknown'}`;
}

function supplementCfi(item) {
  return item?.cfi || item?.primary?.[0]?.cfi || '';
}

const supplementCopy = {
  auto: {
    title: '会意',
    updated: '会意已更新',
    empty: '这一页，暂无会意',
    unavailable: '会意暂不可用',
  },
  manual: {
    title: 'AI 理解',
    hidden: '已删除一条 AI 理解',
    hideStatus: 'AI 理解已删除',
    hideError: '删除 AI 理解失败，请重试。',
    restored: 'AI 理解已恢复',
    restoreError: '恢复 AI 理解失败，请重试。',
    updated: 'AI 理解已更新',
    empty: '这段文字暂时没有可用解释',
    unavailable: 'AI 理解暂不可用',
  },
};

function supplementCopyFor(value = 'auto') {
  const origin = typeof value === 'string' ? value : value?.origin;
  return origin === 'manual' ? supplementCopy.manual : supplementCopy.auto;
}

function withSupplementIdentity(item, origin = item.origin || 'auto') {
  const value = { ...item, origin };
  value.markKey = supplementMarkKey(value);
  return value;
}

function upsertPersonalAnnotation(session, annotation) {
  if (session !== active) return;
  session.personalItems.set(annotation.id, annotation);
}

function removePersonalAnnotation(session, id) {
  session?.personalItems?.delete(id);
}

function clearPersonalSelection() {
  personalSelection = undefined;
  selectionTools.hidden = true;
}

function closePersonalMarkMenu({ restoreFocus = false } = {}) {
  if (personalMarkMenu.hidden) return;
  personalMarkMenuAnnotation = undefined;
  personalMarkMenu.hidden = true;
  personalMarkMenu.style.removeProperty('left');
  personalMarkMenu.style.removeProperty('top');
  const button = $('delete-personal-mark');
  button.disabled = false;
  button.textContent = '删除划线';
  if (restoreFocus) active?.view?.focus({ preventScroll: true });
}

function placePersonalMarkMenu(range) {
  const boundary = stage.getBoundingClientRect();
  const rects = visibleBookRangeRects(range, boundary);
  if (!rects.length) return false;
  const anchor = rects[0];
  personalMarkMenu.hidden = false;
  const width = personalMarkMenu.offsetWidth;
  const height = personalMarkMenu.offsetHeight;
  const center = (anchor.left + anchor.right) / 2;
  let left = center - width / 2;
  let top = anchor.bottom + 8;
  left = Math.max(boundary.left + 8, Math.min(left, boundary.right - width - 8));
  if (top + height > boundary.bottom - 8) top = anchor.top - height - 8;
  top = Math.max(boundary.top + 8, Math.min(top, boundary.bottom - height - 8));
  personalMarkMenu.style.left = `${left - boundary.left}px`;
  personalMarkMenu.style.top = `${top - boundary.top}px`;
  return true;
}

function openPersonalMarkMenu(annotation, range) {
  closeNote();
  clearPersonalSelection();
  personalMarkMenuAnnotation = annotation;
  if (!placePersonalMarkMenu(range)) {
    personalMarkMenuAnnotation = undefined;
    personalMarkMenu.hidden = true;
    setStatus('暂时无法定位这条划线，请刷新后重试。', true);
    return;
  }
  $('delete-personal-mark').focus({ preventScroll: true });
}

function capturePersonalSelection(session, doc, index) {
  if (!session || session !== active || personalNote.open || !toc.hidden) return null;
  const selected = captureSelection(session.view, index, doc);
  if (!selected) {
    clearPersonalSelection();
    return null;
  }
  personalSelection = {
    ...selected,
    bookId: session.id,
    chapterLabel: session.location?.tocItem?.label || '',
    doc,
  };
  const analysisExcluded = Boolean(session.book.sections?.[index]?.excludeFromAnalysis);
  $('understand-selection').hidden = analysisExcluded;
  $('quote-selection').hidden = analysisExcluded;
  positionPersonalSelection();
  return personalSelection;
}

function positionPersonalSelection() {
  if (!personalSelection) return;
  placeSelectionToolbar(selectionTools, visibleBookRangeRects(personalSelection.range), bookWindow.getBoundingClientRect());
}

function bindPersonalSelection(session, doc, index) {
  let selectionFrame;
  let selectingPointer;
  const refresh = () => {
    cancelAnimationFrame(selectionFrame);
    if (selectingPointer !== undefined || session !== active || personalNote.open || !toc.hidden) return;
    if (doc.getSelection()?.isCollapsed) {
      clearPersonalSelection();
      return;
    }
    selectionFrame = requestAnimationFrame(() => capturePersonalSelection(session, doc, index));
  };
  doc.addEventListener('pointerdown', event => {
    if (!event.isPrimary || session !== active) return;
    selectingPointer = event.pointerId;
    cancelAnimationFrame(selectionFrame);
    clearPersonalSelection();
  });
  const finish = event => {
    if (selectingPointer !== event.pointerId) return;
    selectingPointer = undefined;
    refresh();
  };
  doc.addEventListener('pointerup', finish);
  // Native touch text selection can take over the pointer before its release.
  doc.addEventListener('pointercancel', finish);
  doc.addEventListener('pointermove', event => {
    if (event.pointerType === 'mouse' && !event.buttons) finish(event);
  });
  doc.addEventListener('selectionchange', refresh);
}

function bindPersonalSelectionOnce(session, doc, index) {
  if (session.catalogPreview || !doc) return;
  session.selectionDocs ??= new WeakSet();
  if (session.selectionDocs.has(doc)) return;
  session.selectionDocs.add(doc);
  bindPersonalSelection(session, doc, index);
}

async function loadPersonalAnnotations(session) {
  if (session.catalogPreview) return;
  const token = ++notesLoadVersion;
  try {
    const result = await api(`/api/books/${session.id}/annotations`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (session !== active || token !== notesLoadVersion) return;
    session.noteLoadError = '';
    session.personalItems.clear();
    for (const annotation of result.annotations ?? []) {
      session.personalItems.set(annotation.id, annotation);
    }
    void renderPersonalMarks(session, null, () => session === active && token === notesLoadVersion);
    if (!toc.hidden && !bookNotes.hidden && !bookNotes.hasAttribute('data-overlapping')) {
      renderBookNotes(session);
    }
  } catch (error) {
    if (session === active && token === notesLoadVersion) {
      session.noteLoadError = error.message || '无法读取本书笔记。';
    }
    if (session === active && token === notesLoadVersion &&
        !toc.hidden && !bookNotes.hidden && !bookNotes.hasAttribute('data-overlapping')) {
      renderBookNotes(session);
    }
  }
}

async function renderPersonalMarks(session, index = null, isCurrent = () => true) {
  const run = async () => {
    let rendered = 0;
    for (const annotation of personalAnnotations(session)) {
      if (!isCurrent()) return rendered;
      if (index !== null && annotation.sectionIndex !== index) continue;
      try {
        const resolved = session.view.resolveCFI(annotation.rangeCfi);
        if (index !== null && resolved.index !== index) continue;
        const doc = session.view.renderer.getContents()
          .find(content => content.index === resolved.index)?.doc;
        if (!doc) continue;
        const range = resolved.anchor(doc);
        if (normalizeAnnotationText(range?.toString()) !== normalizeAnnotationText(annotation.quote)) continue;
        const result = await session.view.addAnnotation({
          value: annotation.rangeCfi,
          key: personalAnnotationKey(annotation.id),
        });
        if (result?.rendered) rendered++;
      } catch {
        // The note remains available in the list even when its old CFI cannot be resolved.
      }
    }
    return rendered;
  };
  const task = (session.personalRendering ?? Promise.resolve()).then(run, run);
  session.personalRendering = task.catch(() => {});
  return task;
}

function renderPersonalNoteAi(item) {
  const section = $('personal-note-ai');
  if (!item?.text) {
    section.hidden = true;
    $('personal-note-ai-body').textContent = '';
    $('personal-note-ai-additional').replaceChildren();
    $('personal-note-ai-additional').hidden = true;
    return;
  }
  const copy = supplementCopyFor(item);
  section.hidden = false;
  section.setAttribute('aria-label', copy.title);
  $('personal-note-ai-title').textContent = copy.title;
  $('personal-note-ai-body').textContent = item.text;
  const additional = item.explanations?.slice(1) ?? [];
  $('personal-note-ai-additional').replaceChildren(...additional.map((entry, index) => {
    const row = document.createElement('section');
    const heading = document.createElement('h4');
    const text = document.createElement('p');
    heading.textContent = `另一条解释 ${index + 1}`;
    text.textContent = entry.text;
    row.append(heading, text);
    return row;
  }));
  $('personal-note-ai-additional').hidden = !additional.length;
}

function personalNoteIsDirty(editor) {
  return Boolean(editor && !editor.reading && (
    $('personal-note-body').value.trim() !== String(editor.originalBody ?? '').trim()
  ));
}

function renderPersonalNoteEditor({ syncField = true } = {}) {
  const editor = personalEditor;
  if (!editor) return;
  const annotation = editor.annotation;
  const editing = !editor.reading;
  const savedBody = editor.body ?? annotation?.body ?? '';
  const field = $('personal-note-body');
  if (syncField && field.value !== savedBody) field.value = savedBody;
  const visibleBody = field.value.trim();
  const chapter = annotation?.chapterLabel ?? editor.selection?.chapterLabel ?? '';
  $('personal-note-title').textContent = editing
    ? annotation ? '编辑批注' : '写批注'
    : annotation?.body ? '我的批注' : '我的划线';
  $('personal-note-quote').textContent = annotation?.quote ?? editor.selection?.quote ?? '';
  $('personal-note-chapter').textContent = chapter;
  $('personal-note-chapter').hidden = !chapter;
  $('personal-note-view').hidden = editing;
  $('personal-note-body-text').textContent = savedBody;
  $('personal-note-empty').hidden = Boolean(savedBody);
  field.hidden = !editing;
  field.disabled = Boolean(editor.saving);
  $('close-personal-note').disabled = Boolean(editor.saving);
  $('delete-personal-note').hidden = !annotation;
  $('delete-personal-note').textContent = editor.confirmDelete ? '确认删除' :
    annotation?.body ? '删除批注与划线' : '删除划线';
  $('delete-personal-note').dataset.confirming = String(Boolean(editor.confirmDelete));
  $('delete-personal-note').disabled = Boolean(editor.saving);
  $('edit-personal-note').hidden = editing || !annotation;
  $('edit-personal-note').textContent = annotation?.body ? '编辑批注' : '添加批注';
  $('cancel-personal-note').hidden = !editing;
  $('cancel-personal-note').textContent = editor.confirmDiscard ? '放弃修改' : '取消';
  $('cancel-personal-note').disabled = Boolean(editor.saving);
  $('save-personal-note').hidden = !editing;
  $('save-personal-note').textContent = annotation ? '保存修改' :
    visibleBody ? '保存批注' : '保存划线';
  $('save-personal-note').disabled = Boolean(editor.saving) ||
    Boolean(annotation && !personalNoteIsDirty(editor));
  $('personal-note-status').textContent = editor.status || '';
  renderPersonalNoteAi(editor.aiItem);
}

function openPersonalEditor(annotation, {
  selection = null, aiItem = null, focusInput = false, reading = Boolean(annotation), status = '',
} = {}) {
  closeNote();
  clearPersonalSelection();
  personalEditor = {
    annotation,
    selection,
    aiItem,
    reading,
    body: annotation?.body ?? '',
    originalBody: annotation?.body ?? '',
    saving: false,
    confirmDelete: false,
    confirmDiscard: false,
    status,
    returnFocus: document.activeElement,
  };
  renderPersonalNoteEditor();
  personalNote.showModal();
  if (!reading || focusInput) {
    $('personal-note-body').focus({ preventScroll: true });
  } else personalNote.focus({ preventScroll: true });
}

function closePersonalEditor(force = false) {
  if (!personalNote.open) return;
  const editor = personalEditor;
  if (editor?.saving) return;
  if (editor) editor.confirmDelete = false;
  if (personalNoteIsDirty(editor) && !force && !editor.confirmDiscard) {
    personalEditor.confirmDiscard = true;
    personalEditor.status = '修改尚未保存。再次关闭会放弃这次修改。';
    renderPersonalNoteEditor({ syncField: false });
    return;
  }
  personalNote.close();
}

function updatePersonalAnnotation(annotation) {
  upsertPersonalAnnotation(active, annotation);
  personalEditor = personalEditor ? { ...personalEditor, annotation, reading: true, body: annotation.body,
    originalBody: annotation.body, status: '', saving: false, confirmDelete: false, confirmDiscard: false } : personalEditor;
  renderPersonalNoteEditor();
  void renderPersonalMarks(active);
  personalNote.focus({ preventScroll: true });
}

async function savePersonalNote() {
  const editor = personalEditor;
  if (!editor || !active) return;
  if (editor.saving) return;
  const session = active;
  if (editor.reading) return;
  const body = $('personal-note-body').value.trim();
  if (editor.annotation && !personalNoteIsDirty(editor)) return;
  editor.saving = true;
  editor.confirmDelete = false;
  editor.confirmDiscard = false;
  editor.status = '正在保存…';
  renderPersonalNoteEditor({ syncField: false });
  try {
    let annotation;
    if (editor.annotation) {
      const result = await sendJson(
        `/api/books/${session.id}/annotations/${editor.annotation.id}`,
        'PATCH',
        { body, revision: editor.annotation.revision },
      );
      annotation = result.annotation;
    } else {
      const selection = editor.selection;
      const id = randomAnnotationId();
      const result = await sendJson(`/api/books/${session.id}/annotations`, 'POST', {
        id,
        rangeCfi: selection.rangeCfi,
        sectionIndex: selection.index,
        chapterLabel: selection.chapterLabel,
        quote: selection.quote,
        body,
      });
      annotation = result.annotation;
      if (active !== session) return;
      if (personalEditor !== editor) {
        upsertPersonalAnnotation(session, annotation);
        void renderPersonalMarks(session);
        return;
      }
      if (annotation.id !== id && annotation.body !== body) {
        upsertPersonalAnnotation(active, annotation);
        editor.annotation = annotation;
        editor.originalBody = annotation.body;
        editor.reading = false;
        editor.status = '这个位置已有批注；你的草稿尚未覆盖它，可检查后再次保存。';
        return;
      }
    }
    if (active !== session) return;
    if (personalEditor !== editor) {
      upsertPersonalAnnotation(session, annotation);
      void renderPersonalMarks(session);
      return;
    }
    editor.confirmDiscard = false;
    updatePersonalAnnotation(annotation);
  } catch (error) {
    if (active !== session || personalEditor !== editor) return;
    if (error.status === 409 && error.payload?.annotation && editor.annotation) {
      editor.annotation = error.payload.annotation;
      editor.originalBody = error.payload.annotation.body;
      editor.reading = false;
      editor.status = '另一页面已更新这条批注；当前草稿仍在输入框中，可检查后再次保存。';
    } else {
      editor.status = error.message || '保存失败，请重试。';
    }
  } finally {
    if (active === session && personalEditor === editor) {
      editor.saving = false;
      renderPersonalNoteEditor({ syncField: false });
    }
  }
}

function enterPersonalNoteEdit() {
  const editor = personalEditor;
  if (!editor?.annotation || !editor.reading) return;
  editor.reading = false;
  editor.confirmDiscard = false;
  editor.confirmDelete = false;
  editor.status = '';
  renderPersonalNoteEditor();
  $('personal-note-body').focus({ preventScroll: true });
}

async function markPersonalSelection() {
  const selection = personalSelection;
  if (!selection || !active) return;
  const existing = active.personalItems.get(
    [...active.personalItems.values()].find(item => item.rangeCfi === selection.rangeCfi)?.id,
  );
  if (existing) {
    openPersonalEditor(existing, { reading: true });
    return;
  }
  try {
    const id = randomAnnotationId();
    const result = await sendJson(`/api/books/${active.id}/annotations`, 'POST', {
      id,
      rangeCfi: selection.rangeCfi,
      sectionIndex: selection.index,
      chapterLabel: selection.chapterLabel,
      quote: selection.quote,
      body: '',
    });
    upsertPersonalAnnotation(active, result.annotation);
    await renderPersonalMarks(active);
    clearPersonalSelection();
    setStatus('划线已保存');
  } catch (error) {
    reportReaderFailure('annotation_failure');
  }
}

function clearUndoPrompts() {
  clearTimeout(personalUndo?.timer);
  clearTimeout(supplementUndo?.timer);
  personalUndo = undefined;
  supplementUndo = undefined;
  $('annotation-undo').hidden = true;
}

function showPersonalUndo(annotation, bookId = active?.id) {
  clearTimeout(supplementUndo?.timer);
  supplementUndo = undefined;
  clearTimeout(personalUndo?.timer);
  personalUndo = { annotation, bookId, timer: setTimeout(() => {
    if (personalUndo?.annotation.id === annotation.id) {
      personalUndo = undefined;
      $('annotation-undo').hidden = true;
    }
  }, 8000) };
  $('annotation-undo-text').textContent = annotation.body ? '已删除批注与划线' : '已删除划线';
  $('annotation-undo').hidden = false;
}

async function deletePersonalMark() {
  const annotation = personalMarkMenuAnnotation;
  const session = active;
  if (!annotation || !session) return;
  const button = $('delete-personal-mark');
  button.disabled = true;
  button.textContent = '正在删除…';
  try {
    const result = await sendJson(
      `/api/books/${session.id}/annotations/${annotation.id}`,
      'DELETE',
      { revision: annotation.revision },
    );
    await session.view.deleteAnnotation({
      value: annotation.rangeCfi,
      key: personalAnnotationKey(annotation.id),
    }).catch(() => {});
    removePersonalAnnotation(session, annotation.id);
    if (active !== session) return;
    if (personalMarkMenuAnnotation?.id === annotation.id) closePersonalMarkMenu();
    showPersonalUndo(result.deleted ?? annotation, session.id);
    setStatus('已删除划线');
    await renderPersonalMarks(session).catch(() => {});
  } catch (error) {
    if (active !== session || personalMarkMenuAnnotation?.id !== annotation.id) return;
    button.disabled = false;
    button.textContent = '重试删除划线';
    reportReaderFailure('annotation_failure');
  }
}

function showSupplementUndo(item, revision, bookId = active?.id) {
  const copy = supplementCopyFor(item);
  clearTimeout(personalUndo?.timer);
  clearTimeout(supplementUndo?.timer);
  personalUndo = undefined;
  supplementUndo = { item, revision, bookId, timer: setTimeout(() => {
    if (supplementUndo?.item.markKey === item.markKey) {
      supplementUndo = undefined;
      $('annotation-undo').hidden = true;
    }
  }, 8000) };
  $('annotation-undo-text').textContent = copy.hidden;
  $('annotation-undo').hidden = false;
}

async function hideOpenSupplement() {
  const item = openNoteItem;
  const session = active;
  if (item?.origin !== 'manual' || !item.supplementKey || !session) return;
  const copy = supplementCopyFor(item);
  const button = $('hide-supplement');
  button.disabled = true;
  try {
    const result = await sendJson(
      `/api/books/${session.id}/supplements/${item.supplementKey}`,
      'PATCH',
      {
        hidden: true,
        origin: item.origin,
        analysisId: item.analysisId ?? null,
        noteId: item.id,
        passageCfi: item.supplementPassageCfi ?? item.cfi,
        quote: item.supplementQuote ?? item.primary?.[0]?.quote ?? item.text ?? '',
      },
    );
    if (active !== session) return;
    session.hiddenSupplements.add(item.supplementKey);
    session.items.delete(item.markKey);
    await session.view.deleteAnnotation({ value: item.cfi, key: item.markKey }).catch(() => {});
    closeNote();
    await renderParagraphNotes(session, null, () => active === session);
    showSupplementUndo(item, result.supplement?.revision ?? result.revision, session.id);
    setStatus(copy.hideStatus);
  } catch (error) {
    if (active === session) setStatus(error.message || copy.hideError, true);
  } finally {
    button.disabled = false;
  }
}

async function undoSupplementHide() {
  const hidden = supplementUndo;
  const session = active;
  if (!hidden || !session) return;
  const copy = supplementCopyFor(hidden.item);
  clearTimeout(hidden.timer);
  supplementUndo = undefined;
  $('annotation-undo').hidden = true;
  try {
    const bookId = hidden.bookId || session.id;
    const result = await sendJson(
      `/api/books/${bookId}/supplements/${hidden.item.supplementKey}`,
      'PATCH',
      {
        hidden: false,
        origin: hidden.item.origin,
        analysisId: hidden.item.analysisId ?? null,
        noteId: hidden.item.id,
        passageCfi: hidden.item.supplementPassageCfi ?? hidden.item.cfi,
        quote: hidden.item.supplementQuote ?? hidden.item.primary?.[0]?.quote ?? hidden.item.text ?? '',
        ...(Number.isInteger(hidden.revision) && { revision: hidden.revision }),
      },
    );
    if (active?.id !== bookId) return result;
    session.hiddenSupplements.delete(hidden.item.supplementKey);
    await renderParagraphNotes(session, null, () => active === session);
    setStatus(copy.restored);
    return result;
  } catch (error) {
    if (active === session) setStatus(error.message || copy.restoreError, true);
  }
}

function undoLastDelete() {
  if (supplementUndo) void undoSupplementHide();
  else void undoPersonalDelete();
}

function requestDeletePersonalNote() {
  const editor = personalEditor;
  if (!editor?.annotation || editor.saving) return;
  if (!editor.confirmDelete) {
    editor.confirmDelete = true;
    editor.confirmDiscard = false;
    editor.status = editor.annotation.body
      ? '再次确认会同时删除批注和原文划线。'
      : '再次确认会删除这条原文划线。';
    renderPersonalNoteEditor({ syncField: false });
    return;
  }
  void deletePersonalNote();
}

async function deletePersonalNote() {
  const editor = personalEditor;
  const annotation = editor?.annotation;
  if (!annotation || !active) return;
  const session = active;
  editor.saving = true;
  editor.confirmDelete = false;
  editor.status = '正在删除…';
  renderPersonalNoteEditor({ syncField: false });
  try {
    const result = await sendJson(
      `/api/books/${session.id}/annotations/${annotation.id}`,
      'DELETE',
      { revision: annotation.revision },
    );
    await session.view.deleteAnnotation({
      value: annotation.rangeCfi,
      key: personalAnnotationKey(annotation.id),
    }).catch(() => {});
    removePersonalAnnotation(session, annotation.id);
    if (active !== session) return;
    if (personalEditor !== editor) {
      void renderPersonalMarks(session);
      return;
    }
    personalNote.close();
    showPersonalUndo(result.deleted, session.id);
    setStatus('已删除');
  } catch (error) {
    if (personalEditor !== editor) return;
    if (error.status === 409 && error.payload?.annotation) {
      editor.annotation = error.payload.annotation;
      editor.body = error.payload.annotation.body;
      editor.originalBody = error.payload.annotation.body;
      editor.status = '另一页面已更新这条批注；已显示最新版本，请确认后再删除。';
    } else {
      editor.status = error.message || '删除失败，请重试。';
    }
  } finally {
    if (active === session && personalEditor === editor) {
      editor.saving = false;
      renderPersonalNoteEditor({ syncField: false });
    }
  }
}

async function undoPersonalDelete() {
  const state = personalUndo;
  const deleted = state?.annotation;
  if (!deleted || !active) return;
  const bookId = state.bookId || active.id;
  clearTimeout(state.timer);
  personalUndo = undefined;
  $('annotation-undo').hidden = true;
  try {
    const result = await sendJson(`/api/books/${bookId}/annotations`, 'POST', {
      id: deleted.id,
      rangeCfi: deleted.rangeCfi,
      sectionIndex: deleted.sectionIndex,
      chapterLabel: deleted.chapterLabel,
      quote: deleted.quote,
      body: deleted.body,
    });
    if (active?.id !== bookId) return result;
    upsertPersonalAnnotation(active, result.annotation);
    await renderPersonalMarks(active);
    setStatus('已撤销删除');
    return result;
  } catch (error) {
    if (active?.id === bookId) setStatus(error.message || '无法撤销删除。', true);
  }
}

function combinedBookNotes(session) {
  const annotations = personalAnnotations(session).map(item => ({
    ...item,
    kind: item.body?.trim() ? 'annotation' : 'highlight',
  }));
  const bookmarks = (session.bookmarks ?? []).map(bookmark => ({
    ...bookmark,
    kind: 'bookmark',
    rangeCfi: bookmark.cfi,
  }));
  return [...annotations, ...bookmarks].sort(comparePersonalAnnotations);
}

function renderBookNotes(session = active) {
  if (!session) return;
  const list = $('book-notes-list');
  const status = $('book-notes-status');
  const entries = combinedBookNotes(session);
  const kindLabels = { highlight: '划线', annotation: '批注', bookmark: '书签' };
  list.replaceChildren(...entries.map(entry => {
    const row = document.createElement('li');
    const button = document.createElement('button');
    const meta = document.createElement('div');
    const kind = document.createElement('span');
    const chapter = document.createElement('p');
    button.type = 'button';
    meta.className = 'book-note-meta';
    kind.className = 'book-note-kind';
    kind.dataset.kind = entry.kind;
    kind.textContent = kindLabels[entry.kind];
    chapter.className = 'book-notes-chapter';
    chapter.textContent = entry.chapterLabel || `第 ${entry.sectionIndex + 1} 节`;
    meta.append(chapter, kind);
    button.append(meta);
    if (entry.quote) {
      const quote = document.createElement('p');
      quote.className = 'book-notes-preview';
      quote.textContent = entry.quote;
      button.append(quote);
    }
    if (entry.kind === 'annotation' && entry.body?.trim()) {
      const body = document.createElement('p');
      body.className = 'book-notes-note-preview';
      body.textContent = entry.body;
      button.append(body);
    }
    button.onclick = () => {
      const state = { bookId: session.id, scroll: list.scrollTop };
      closeBookNotes();
      if (entry.kind === 'bookmark') {
        if (active !== session || session.navigateBusy) return;
        notesReturnState = state;
        void navigate(session, async () => {
          if (!await session.view.goTo(entry.cfi)) throw new Error('无法定位书签。');
          if (active === session) session.view.focus({ preventScroll: true });
        });
      } else {
        void goToPersonalAnnotation(session, entry, state);
      }
    };
    row.append(button);
    return row;
  }));
  if (session.noteLoadError) {
    const row = document.createElement('li');
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = '重新读取笔记';
    retry.onclick = () => void loadPersonalAnnotations(session);
    row.append(retry);
    list.append(row);
  }
  if (session.bookmarkError) {
    const row = document.createElement('li');
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = '重新读取书签';
    retry.onclick = () => void loadBookBookmarks(session);
    row.append(retry);
    list.append(row);
  }
  const issues = [
    session.noteLoadError ? '部分笔记暂时无法读取。' : '',
    session.bookmarkError ? '部分书签暂时无法读取。' : '',
  ].filter(Boolean).join(' ');
  if (!session.bookmarks && !session.bookmarkError) {
    status.textContent = '正在读取笔记…';
  } else if (entries.length) {
    status.textContent = `${entries.length} 条笔记${issues ? ' ' + issues : ''}`;
  } else {
    status.textContent = issues ? `本书还没有笔记。${issues}` : '本书还没有笔记。';
  }
  if (notesReturnState?.bookId === session.id) {
    list.scrollTop = notesReturnState.scroll;
  }
}

function setReaderIndexTab(tab) {
  const notes = tab === 'notes';
  tocPane.hidden = notes;
  bookNotes.hidden = !notes;
  tocTab.setAttribute('aria-selected', String(!notes));
  notesTab.setAttribute('aria-selected', String(notes));
  tocTab.tabIndex = notes ? -1 : 0;
  notesTab.tabIndex = notes ? 0 : -1;
}

function prepareReaderNotes(session = active) {
  if (!session) return;
  closeNote();
  clearPersonalSelection();
  bookNotes.removeAttribute('data-overlapping');
  $('book-notes-status').textContent = '正在读取笔记…';
  $('book-notes-list').replaceChildren();
  renderBookNotes(session);
  void loadPersonalAnnotations(session);
  if (!session.bookmarks) void loadBookBookmarks(session);
}

function openReaderIndex(tab = 'toc', session = active) {
  if (!session) return;
  setToolPanel(toc);
  setReaderIndexTab(tab);
  if (tab === 'notes') prepareReaderNotes(session);
}

function openBookNotes(session = active) {
  openReaderIndex('notes', session);
}

function closeBookNotes() {
  setToolPanel(null);
  $('toc-toggle').focus({ preventScroll: true });
}

function readerBookmarkTarget(session) {
  const location = session.location;
  if (!location?.cfi) return null;
  const { range } = location;
  const sectionIndex = location.section?.current ?? session.view.resolveCFI(location.cfi).index;
  const chapterLabel = String(location.tocItem?.label ?? '').slice(0, 300);
  if (!range) return { cfi: location.cfi, sectionIndex, chapterLabel, quote: '' };
  const anchor = range.cloneRange();
  anchor.collapse(true);
  return {
    cfi: session.view.getCFI(sectionIndex, anchor), sectionIndex, chapterLabel,
    quote: range.toString().replace(/\s+/g, ' ').trim().slice(0, 160),
  };
}

function readerCurrentBookmark(session, target, visible = session.location?.range) {
  const bookmarks = session.bookmarks ?? [];
  const exact = bookmarks.find(bookmark => bookmark.cfi === target.cfi);
  if (exact || !visible) return exact;
  const doc = visible.startContainer.ownerDocument;
  return bookmarks.find(bookmark => {
    if (bookmark.sectionIndex !== target.sectionIndex) return false;
    try {
      const range = session.view.resolveCFI(bookmark.cfi).anchor(doc);
      return range && visible.comparePoint(range.startContainer, range.startOffset) === 0 &&
        (range.startContainer !== visible.endContainer || range.startOffset !== visible.endOffset);
    } catch {
      return false;
    }
  });
}

function syncReaderBookmark(session) {
  if (active !== session) return;
  const button = $('reader-bookmark');
  if (session.catalogPreview) {
    button.disabled = true;
    button.setAttribute('aria-pressed', 'false');
    button.title = '加入书架后可用';
    return;
  }
  const target = readerBookmarkTarget(session);
  const saved = Boolean(target && readerCurrentBookmark(session, target));
  button.disabled = !target || Boolean(session.bookmarkLoading || session.bookmarkSaving);
  button.setAttribute('aria-pressed', String(saved));
  button.title = session.bookmarkError ? '重新读取书签' : saved ? '移除书签' : '添加书签';
}

function syncPreviewControls(session = active) {
  const preview = Boolean(session?.catalogPreview);
  const add = $('reader-add-shelf');
  add.hidden = !preview;
  add.disabled = Boolean(session?.addingToShelf);
  add.toggleAttribute('aria-busy', Boolean(session?.addingToShelf));
  add.title = session?.addingToShelf ? '正在加入书架' : '加入书架';
  $('fish-open').disabled = preview && Boolean(publicAccount);
  $('fish-input').readOnly = preview;
  $('fish-input').placeholder = preview ? '加入书架后可继续提问' : '问问大鱼…';
  updateFishComposer();
  notesTab.disabled = preview;
  if (preview) syncReaderBookmark(session);
}

function setPageLoading(session, loading, version = session?.version) {
  if (!session) return;
  if (loading) {
    session.loadingVersion = version ?? 0;
  } else {
    if (version !== undefined && session.loadingVersion !== version) return;
    session.loadingVersion = undefined;
  }
  if (session === active) syncFishButtonState();
}

function refreshBookmarkList(session) {
  if (active !== session) return;
  syncReaderBookmark(session);
  if (!toc.hidden && !bookNotes.hidden && !bookNotes.hasAttribute('data-overlapping')) {
    renderBookNotes(session);
  }
}

function loadBookBookmarks(session) {
  if (session.catalogPreview) return Promise.resolve();
  if (session.bookmarkLoading) return session.bookmarkLoading;
  session.bookmarkError = '';
  session.bookmarkLoading = api(`/api/books/${session.id}/bookmarks`).then(({ bookmarks }) => {
    session.bookmarks = bookmarks;
  }).catch(() => {
    session.bookmarkError = '暂时无法读取书签。';
    reportReaderFailure('bookmark_read', session);
  }).finally(() => {
    session.bookmarkLoading = null;
    refreshBookmarkList(session);
  });
  refreshBookmarkList(session);
  return session.bookmarkLoading;
}

async function toggleReaderBookmark() {
  const session = active;
  if (!session || session.catalogPreview || session.bookmarkLoading || session.bookmarkSaving) return;
  const target = readerBookmarkTarget(session);
  const visible = session.location?.range;
  if (!target) return;
  if (!session.bookmarks) await loadBookBookmarks(session);
  if (active !== session || !session.bookmarks) return;
  if (session.bookmarkSaving) return;
  const saved = readerCurrentBookmark(session, target, visible);
  session.bookmarkSaving = true;
  refreshBookmarkList(session);
  try {
    const payload = saved ? { cfi: saved.cfi, saved: false } : { ...target, saved: true };
    const { bookmarks } = await sendJson(`/api/books/${session.id}/bookmarks`, 'PUT', payload);
    session.bookmarks = bookmarks;
    if (active === session) setStatus(saved ? '已移除书签。' : '已添加书签。');
  } catch {
    reportReaderFailure('bookmark_update', session);
  } finally {
    session.bookmarkSaving = false;
    refreshBookmarkList(session);
  }
}

function highlightPersonalAnnotation(session, annotation) {
  try {
    const resolved = session.view.resolveCFI(annotation.rangeCfi);
    const doc = session.view.renderer.getContents()
      .find(content => content.index === resolved.index)?.doc;
    const range = resolved.anchor(doc);
    const frame = doc?.defaultView;
    const highlights = frame?.CSS?.highlights;
    if (!range || !highlights || !frame.Highlight) return;
    const highlight = new frame.Highlight(range);
    highlights.set('personal-focus', highlight);
    setTimeout(() => {
      if (highlights.get('personal-focus') === highlight) highlights.delete('personal-focus');
    }, 1800);
  } catch {
    // Navigation and the persistent underline still provide a usable fallback.
  }
}

async function goToPersonalAnnotation(session, annotation, listState = null) {
  try {
    await session.view.goTo(annotation.rangeCfi);
    if (session !== active) return;
    notesReturnState = listState;
    highlightPersonalAnnotation(session, annotation);
    await renderPersonalMarks(session);
  } catch {
    reportReaderFailure('navigation_failure', session);
  }
}

function openOverlappingPersonalNotes(session, annotations) {
  closeNote();
  $('book-notes-status').textContent = '这里有多条个人批注，请选择一条查看。';
  bookNotes.setAttribute('data-overlapping', '');
  $('book-notes-list').replaceChildren(...annotations.map(annotation => {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = annotation.quote;
    button.onclick = () => {
      closeBookNotes();
      openPersonalEditor(annotation, { reading: true });
    };
    row.append(button);
    return row;
  }));
  setToolPanel(toc);
  setReaderIndexTab('notes');
  notesTab.focus({ preventScroll: true });
}

const guestModelConfigureLabel = '配置个人 API Key';

function guestBudgetBlocked(error) {
  return ['guest_budget_paused', 'guest_budget_disabled'].includes(error.payload?.code);
}

function reportReaderFailure(code, session = active) {
  if (session?.record?.guestImportedBook) return;
  if (publicConfig && !publicConfig.hostedApi) return;
  void fetch('/api/reader-failures', {
    method: 'POST', keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bookId: session?.id, code }),
  }).catch(() => {});
}

function setStatus(text, retry = false, configure = false, failed = false) {
  if (configure && active && !publicConfig) {
    if (active.book.isPDF) {
      active.pdfAnalysisNeedsModel = true;
      $('pdf-configure-analysis').hidden = !$('pdf-text-status').hidden;
    }
    if (!active.aiSetupPromptShown && !isModelSettingsOpen()) {
      active.aiSetupPromptShown = true;
      $('reader-ai-setup').hidden = false;
    }
    $('reader-live').textContent = text;
    return;
  }
  if (retry || configure || failed) {
    $('reader-live').textContent = '';
    reportReaderFailure(configure ? 'companion_unconfigured' : 'reading_failure');
    return;
  }
  $('reader-live').textContent = text;
}

const modelPresets = {
  deepseek: {
    name: 'DeepSeek', key: 'DeepSeek API 密钥',
    chat: { url: 'https://api.deepseek.com/chat/completions', name: 'deepseek-flash' },
    responses: { url: 'https://api.deepseek.com/responses', name: 'deepseek-flash' },
  },
  opencode: {
    name: 'OpenCode Go', key: 'OpenCode API 密钥',
    chat: { url: 'https://opencode.ai/inference/go/openai/v1/chat/completions', name: 'deepseek-v4.1-flash' },
    responses: { url: 'https://opencode.ai/inference/go/openai/v1/responses', name: 'deepseek-v4.1-flash' },
  },
};
const modelTemplateNames = { chat: 'OpenAI 模板', responses: 'Responses 模板' };
let modelSettingsDraft;

function modelPresetForUrl(value) {
  const url = URL.parse(value?.trim() || '')?.href;
  return Object.keys(modelPresets).find(id =>
    Object.keys(modelTemplateNames).some(protocol => modelPresets[id][protocol].url === url));
}

function setModelKeyHint() {
  if (!modelSettingsDraft) return;
  const { saved } = modelSettingsDraft;
  const url = URL.parse($('model-url').value.trim())?.href;
  const savedUrl = URL.parse(saved?.url || '')?.href;
  const provider = modelPresetForUrl(url);
  const hasKey = Boolean(saved?.hasKey && (url === savedUrl || (provider && provider === modelPresetForUrl(savedUrl))));
  $('model-key').placeholder = hasKey ? '已保存，留空则沿用' : '输入你的 API 密钥';
  $('clear-model-key-label').hidden = !hasKey;
  if (!hasKey) $('clear-model-key').checked = false;
  $('model-key').disabled = $('save-model').disabled || $('clear-model-key').checked;
  $('clear-model-key').disabled = $('save-model').disabled || !hasKey;
}

function syncModelChoices() {
  if (!modelSettingsDraft) return;
  const { protocol, template } = modelSettingsDraft;
  const provider = modelPresetForUrl($('model-url').value);
  for (const id of Object.keys(modelTemplateNames)) $('model-template-' + id).checked = id === template;
  for (const id of Object.keys(modelPresets)) $('model-provider-' + id).checked = id === provider;
  $('model-key-field-label').textContent = modelPresets[provider]?.key || 'API 密钥';
  const templateLabel = protocol ? modelTemplateNames[protocol] : '沿用自动选择接口格式';
  $('model-composition').textContent = templateLabel + ' · ' + (modelPresets[provider]?.name || '自定义接口');
  setModelKeyHint();
}

function renderModelSettings(settings) {
  modelSettingsDraft.saved = settings;
  modelSettingsDraft.protocol = settings.protocol;
  modelSettingsDraft.template = settings.protocol || (URL.parse(settings.url)?.pathname.endsWith('/responses') ? 'responses' : 'chat');
  $('model-url').value = settings.url;
  $('model-name').value = settings.name;
  $('model-key').value = '';
  $('clear-model-key').checked = false;
  syncModelChoices();
  renderMeModelSummary(settings);
}

function chooseModelTemplate(template) {
  const provider = modelPresetForUrl($('model-url').value);
  if (provider && template !== modelSettingsDraft.template) {
    const preset = modelPresets[provider];
    if ($('model-name').value === preset[modelSettingsDraft.template].name) $('model-name').value = preset[template].name;
    $('model-url').value = preset[template].url;
  }
  if (!provider) $('model-settings-advanced').open = true;
  modelSettingsDraft.protocol = modelSettingsDraft.template = template;
  $('model-settings-status').textContent = '';
  syncModelChoices();
}

function chooseModelProvider(provider) {
  const previous = modelPresetForUrl($('model-url').value);
  if (previous === provider) return;
  const { template } = modelSettingsDraft;
  const preset = modelPresets[provider][template];
  modelSettingsDraft.protocol = template;
  $('model-url').value = preset.url;
  $('model-name').value = preset.name;
  $('model-key').value = '';
  $('clear-model-key').checked = false;
  $('model-settings-status').textContent = '';
  syncModelChoices();
}

function setSettingsBusy(busy) {
  for (const id of ['model-url', 'model-name', 'test-model', 'save-model',
    'model-template-chat', 'model-template-responses', 'model-provider-deepseek', 'model-provider-opencode']) {
    $(id).disabled = busy;
  }
  setModelKeyHint();
}

function settingsError(error) {
  if (error.status === 404) return '当前版本缺少模型设置接口，请重启鱼悦读服务后再试。';
  if (error.name === 'TimeoutError') return '服务响应超时，请重试。';
  return error.message || '无法连接服务，请重试。';
}

function modelSettingsPayload() {
  return {
    url: $('model-url').value,
    name: $('model-name').value,
    apiKey: $('model-key').value,
    clearKey: $('clear-model-key').checked,
    protocol: modelSettingsDraft.protocol,
  };
}

function isModelSettingsOpen() {
  return modelSettings.open || Boolean(modelSettingsDraft?.inline && me.open);
}

function endModelSettings() {
  settingsVersion++;
  modelSettingsDraft = undefined;
  $('model-key').value = '';
}

function leaveModelSettingsPage() {
  if (!modelSettingsDraft?.inline) return;
  endModelSettings();
  modelSettings.append($('model-form'));
  $('me-model-heading').hidden = true;
}

async function openModelSettings({ inline = false } = {}) {
  if (isModelSettingsOpen()) return;
  const version = ++settingsVersion;
  modelSettingsDraft = { inline, template: 'chat' };
  closeNote();
  const status = $('model-settings-status');
  const form = $('model-form');
  form.reset();
  $('model-settings-advanced').open = false;
  setSettingsBusy(true);
  syncModelChoices();
  status.textContent = '正在读取设置…';
  if (inline) {
    $('me-model-mount').append(form);
    $('me-model-heading').hidden = false;
    $('me-model-title').focus();
  } else modelSettings.showModal();
  recordActivity('model_settings_opened');
  try {
    await settingsSave?.catch(() => {});
    if (version !== settingsVersion) return;
    const settings = await api('/api/model-settings', { signal: AbortSignal.timeout(10_000) });
    if (version !== settingsVersion || !isModelSettingsOpen()) return;
    renderModelSettings(settings);
    status.textContent = '';
  } catch (error) {
    if (version === settingsVersion && isModelSettingsOpen()) status.textContent = settingsError(error);
  } finally {
    if (version === settingsVersion && isModelSettingsOpen()) setSettingsBusy(false);
  }
}

function validateModelSettings() {
  if (!$('model-url').checkValidity() || !$('model-name').checkValidity()) $('model-settings-advanced').open = true;
  return $('model-form').reportValidity();
}

function renderBookSettings(session) {
  const { settings, busy } = session;
  const hasBackground = Boolean(settings?.background);
  const disabled = busy || !settings;
  $('spoiler-free').disabled = disabled;
  $('save-book-settings').disabled = disabled;
  $('reset-book-settings').disabled = disabled;
  $('generate-book-background').disabled = disabled;
  $('generate-book-background').textContent = hasBackground ? '重新生成' : '生成背景';
  $('book-background').hidden = !hasBackground;
  $('book-background').textContent = settings?.background || '';
  const type = $('book-settings-type');
  type.hidden = !settings?.type;
  type.textContent = settings?.type ?
    `内容类型：${importTypes[settings.type] || importTypes.unknown} · 建议${settings.recommendedSpoilerFree ? '开启' : '关闭'}防剧透。${settings.typeReason || ''}` : '';
  $('retry-book-settings').hidden = busy || Boolean(settings);
}

function isCurrentBookSettings(session) {
  return bookSettings.open && bookSettingsSession === session;
}

function setBookSettingsValues(settings) {
  $('spoiler-free').checked = settings.spoilerFree !== false;
}

async function loadBookSettings(session) {
  session.busy = true;
  renderBookSettings(session);
  const status = $('book-settings-status');
  status.textContent = '正在读取书籍设置…';
  try {
    await bookSettingsWrites.get(session.id)?.catch(() => {});
    if (!isCurrentBookSettings(session)) return;
    session.settings = await api(session.path, { signal: AbortSignal.timeout(10_000) });
    if (!isCurrentBookSettings(session)) return;
    setBookSettingsValues(session.settings);
    status.textContent = '';
  } catch (error) {
    if (isCurrentBookSettings(session)) status.textContent = bookSettingsError(error);
  } finally {
    session.busy = false;
    if (isCurrentBookSettings(session)) renderBookSettings(session);
  }
}

function openBookSettings(book) {
  if (bookSettings.open) return;
  const session = { id: book.id, book, path: `/api/books/${book.id}/settings` };
  bookSettingsSession = session;
  $('book-settings-name').textContent = book.title;
  setBookSettingsValues({ });
  bookSettings.showModal();
  recordActivity('book_settings_opened', book.id);
  void loadBookSettings(session);
}

function bookSettingsError(error) {
  if (error.name === 'TimeoutError') return '服务响应超时，请重试。';
  if (!error.status) return '无法连接服务，请重试。';
  return error.message;
}

function isReviewingImport(session) {
  return importSession === session && importReview.open;
}

function renderImport(session) {
  if (!isReviewingImport(session)) return;
  $('import-review-status').textContent = session.status;
  $('import-review-form').hidden = !session.draft || Boolean(session.existing);
  $('import-background').hidden = Boolean(guestReading || session.directImport || !session.draft?.background);
  for (const id of ['import-title', 'import-author', 'import-type', 'import-spoiler', 'confirm-import']) {
    $(id).disabled = session.busy || !session.draft;
  }
  $('retry-import-analysis').hidden = !session.source || !session.retryAnalysis || session.busy;
  $('import-model-settings').hidden = !session.retryAnalysis || session.busy;
  $('open-existing-import').hidden = !session.existing;
  $('close-import-review').disabled = Boolean(session.saving);
}

function reviewImportValues() {
  return {
    title: $('import-title').value.trim().toWellFormed(),
    author: $('import-author').value.trim().toWellFormed(),
    type: $('import-type').value,
    spoilerFree: $('import-spoiler').checked,
  };
}

function showImportDraft(session, draft, values) {
  session.draft = draft;
  const reviewed = values ?? draft;
  $('import-title').value = reviewed.title;
  $('import-author').value = reviewed.author;
  $('import-type').value = reviewed.type;
  $('import-spoiler').checked = reviewed.spoilerFree;
  const excerpts = [];
  for (const [field, label] of [['title', '标题'], ['author', '作者']]) {
    const evidence = draft[field + 'Evidence'];
    const note = values ? '已采用你填写的信息。' :
      session.source[field] ? '来自文件信息。' :
      !draft[field] ? `未能确定${label}，请核对或填写。` :
      evidence ? '根据正文推测，请核对。' : '由模型建议，请核对。';
    $('import-' + field + '-source').textContent = note;
    if (!values && !session.source[field] && evidence) excerpts.push(`${label}：${evidence}`);
  }
  $('import-metadata').open = false;
  $('import-metadata').hidden = excerpts.length === 0;
  $('import-metadata-text').textContent = excerpts.join('\n');
  $('import-reason').textContent =
    `建议：${importTypes[draft.type] || importTypes.unknown}，${draft.spoilerFree ? '开启' : '关闭'}防剧透。${draft.reason || ''}`;
  $('import-background-text').textContent = draft.background ?? '';
}

function recoverImportAnalysis(session, error, values) {
  session.retryAnalysis = true;
  session.status = bookSettingsError(error);
  if (error.payload?.code !== 'model_unconfigured' && error.status !== 502) return;
  const { title, author } = session.source;
  const manual = values ?? {
    title: title || session.file.name.replace(/\.(epub|mobi|azw3?)$/i, '').slice(0, 180),
    author: author || '', type: 'unknown', spoilerFree: true,
  };
  showImportDraft(session, { ...manual, manual: true }, values);
  if (!values) {
    $('import-title-source').textContent = title ? '来自文件信息。' : '请核对标题。';
    $('import-author-source').textContent = author ? '来自文件信息。' : '作者可留空。';
  }
  $('import-reason').textContent = '';
  session.status = error.status === 409
    ? '尚未配置模型。确认后即可阅读，稍后可在书籍设置中生成背景。'
    : '暂时无法生成背景。可以先确认信息并阅读，也可以重新分析。';
}

async function requestImportAnalysis(session, values) {
  const payload = values ? { ...session.source, title: values.title, author: values.author, confirmedMetadata: true } :
    session.source;
  const signal = session.controller.signal;
  return sendJson('/api/import-analysis', 'POST', payload, false, signal);
}

function showExistingImport(session, record) {
  session.existing = record;
  session.retryAnalysis = false;
  session.status = '这本书已在书架，继续阅读将打开原有记录。';
}

async function openImportedRecord(session, record) {
  if (!isReviewingImport(session)) return;
  importSession = undefined;
  importReview.close();
  if (me.open) me.close();
  if (session.fromArticle) $('article-import-form').reset();
  const token = opening;
  await shelfCovers.capture(session.book, record.id);
  if (opening !== token) { session.book?.destroy(); return; }
  await openBook(record, session.book);
}

async function analyzeImport(session) {
  if (!isReviewingImport(session) || session.busy || !session.source) return;
  const values = session.draft && reviewImportValues();
  session.busy = true;
  session.status = '正在分析背景、内容类型和防剧透建议…';
  renderImport(session);
  try {
    if (!session.draft) {
      const signal = AbortSignal.any([session.controller.signal, AbortSignal.timeout(10_000)]);
      const books = await api('/api/books', { signal });
      if (!isReviewingImport(session)) return;
      const existing = books.find(book => book.id === session.source.bookId);
      if (existing) {
        showExistingImport(session, existing);
        return;
      }
    }
    const draft = await requestImportAnalysis(session, values);
    if (!isReviewingImport(session)) return;
    showImportDraft(session, draft, values);
    session.retryAnalysis = false;
    session.status = '请确认书籍信息和防剧透设置。';
  } catch (error) {
    if (!isReviewingImport(session)) return;
    recoverImportAnalysis(session, error, values);
  } finally {
    session.busy = false;
    renderImport(session);
  }
}

async function beginImport(file, articleMetadata) {
  if (importSession || importReview.open) return;
  const session = { file, fromArticle: Boolean(articleMetadata), controller: new AbortController(),
    busy: true, status: '正在读取文件…' };
  importSession = session;
  $('shelf-status').textContent = '';
  $('import-review-form').hidden = true;
  $('import-background').open = false;
  importReview.showModal();
  renderImport(session);
  try {
    const converted = file instanceof File && await convertDocumentForImport(file);
    if (!isReviewingImport(session)) return;
    if (converted) session.file = converted.file;
    const { book, ...source } = await inspectImport(session.file, converted?.metadata ?? articleMetadata,
      { privateImport: Boolean(guestReading), sample: !converted });
    if (!isReviewingImport(session)) { book.destroy(); return; }
    session.book = book;
    let hash = await crypto.subtle.digest('SHA-256', await session.file.arrayBuffer());
    if (guestReading) {
      const privateId = new TextEncoder().encode('joyfin-guest-import:' +
        Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join(''));
      hash = await crypto.subtle.digest('SHA-256', privateId);
    }
    if (!isReviewingImport(session)) return;
    const bookId = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    session.source = { ...source, bookId };
    session.directImport = Boolean(converted || source.format === 'pdf');
    session.busy = false;
    if (guestReading || session.directImport) {
      const books = await api('/api/books');
      if (!isReviewingImport(session)) return;
      const existing = books.find(book => book.id === bookId);
      if (existing) showExistingImport(session, existing);
      else {
        const title = source.title || file.name.replace(/\.(?:epub|pdf)$/i, '').slice(0, 180) || '未命名文档';
        showImportDraft(session, { title, author: source.author, type: 'unknown', spoilerFree: true });
        if (!source.title) $('import-title-source').textContent = '请确认或填写标题。';
        $('import-author-source').textContent = source.author ? '来自文件信息。' : '作者可留空。';
        $('import-reason').textContent = '';
        session.status = mobileInstall ? '文档和阅读记录保存在本机。'
          : guestReading ? '文档和阅读记录保存在当前浏览器。' : '请确认文档的书籍信息。';
      }
      return;
    }
    await analyzeImport(session);
  } catch (error) {
    if (!isReviewingImport(session)) return;
    session.status = error.message;
  } finally {
    session.busy = false;
    renderImport(session);
  }
}

async function confirmImport() {
  const session = importSession;
  if (!session || !isReviewingImport(session) || !session.draft || session.busy) return;
  const values = reviewImportValues();
  if (!values.title) {
    session.status = '请填写标题。';
    renderImport(session);
    $('import-title').focus();
    return;
  }
  session.busy = true;
  const savedDraft = session.draft;
  let analyzing = false;
  try {
    if (!guestReading && !session.directImport && !savedDraft.manual && (session.retryAnalysis || values.title !== savedDraft.title || values.author !== savedDraft.author)) {
      analyzing = true;
      session.status = '正在根据确认的信息更新背景…';
      renderImport(session);
      const draft = await requestImportAnalysis(session, values);
      if (!isReviewingImport(session)) return;
      showImportDraft(session, draft, values);
      session.retryAnalysis = false;
      analyzing = false;
    }
    session.saving = true;
    session.status = '正在保存到书架…';
    renderImport(session);
    const record = guestReading ? await saveGuestImportedBook(session.file, {
      id: session.source.bookId, ...values, format: session.source.format,
      formatVersion: session.source.formatVersion, mediaType: session.source.mediaType,
      storageExt: session.source.extension.replace(/^\./, ''),
    }) : await api('/api/books', {
      method: 'POST', body: session.file,
      headers: { 'Content-Type': session.source.mediaType,
        ...(session.draft.draftId && { 'X-Import-Draft': session.draft.draftId }),
        ...(session.draft.manual && { 'X-Import-Mode': 'manual' }),
        'X-Book-Title': encodeURIComponent(values.title),
        'X-Book-Author': encodeURIComponent(values.author),
        'X-Book-Type': values.type,
        'X-Spoiler-Free': String(values.spoilerFree),
        'X-Document-Format': session.source.format,
        'X-Document-Version': session.source.formatVersion || '',
        'X-Document-Extension': session.source.extension || '' },
      signal: AbortSignal.timeout(45_000),
    });
    if (record.alreadyImported) showExistingImport(session, record);
    else await openImportedRecord(session, record);
  } catch (error) {
    if (!isReviewingImport(session)) return;
    if (analyzing) return recoverImportAnalysis(session, error, values);
    session.retryAnalysis = !guestReading && !session.directImport && (session.draft.manual || error.status === 409);
    session.status = guestReading ? (error.message || '无法保存到当前浏览器，请重试。') : bookSettingsError(error);
  } finally {
    session.busy = false;
    session.saving = false;
    renderImport(session);
  }
}

async function writeBookSettings(session, action) {
  if (!isCurrentBookSettings(session) || session.busy || !session.settings) return;
  const generating = action === 'generate';
  const resetting = action === 'reset';
  const status = $('book-settings-status');
  session.busy = true;
  renderBookSettings(session);
  status.textContent = generating ? '正在生成书籍背景…' : resetting ? '正在恢复默认设置…' : '正在保存设置…';
  const save = () => api(session.path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      generateBackground: session.settings.generateBackground,
      useBackground: session.settings.useBackground === true,
      spoilerFree: $('spoiler-free').checked,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const write = (async () => {
    if (generating) {
      return api(`/api/books/${session.id}/background`, { method: 'POST' });
    }
    if (resetting) return api(session.path, { method: 'DELETE', signal: AbortSignal.timeout(10_000) });
    return save();
  })();
  bookSettingsWrites.set(session.id, write);
  try {
    session.settings = await write;
    session.book.spoilerFree = session.settings.spoilerFree !== false;
    if (!isCurrentBookSettings(session)) return;
    if (!generating) setBookSettingsValues(session.settings);
    status.textContent = generating ? '背景已保存。' : resetting ? '已恢复本书的默认设置。' : '设置已保存。';
  } catch (error) {
    if (isCurrentBookSettings(session)) status.textContent = bookSettingsError(error);
  } finally {
    bookSettingsWrites.delete(session.id);
    session.busy = false;
    if (isCurrentBookSettings(session)) renderBookSettings(session);
  }
}

function focusOpenedNote() {
  note.tabIndex = -1;
  note.focus({ preventScroll: true });
}

function closeNote(animate = false) {
  candidateNoteKey = undefined;
  // Closing also cancels a note whose target document is still loading.
  if (active) active.linkRequest = (active.linkRequest || 0) + 1;
  if (note.hidden) return;
  if (animate && !openNoteCfi) return;
  clearTimeout(closingTimer);
  openNoteCfi = undefined;
  openNoteItem = undefined;
  noteFeedback = undefined;
  noteGeometry = undefined;
  noteHighlight?.delete('reading-note');
  noteHighlight = undefined;
  delete stage.dataset.lift;
  if (animate) previousFocus?.focus({ preventScroll: true });
  note.inert = true;
  const finish = () => { note.hidden = true; };
  if (animate && !eInk && !reduceMotion.matches) closingTimer = setTimeout(finish, 290);
  else finish();
  scheduleToolsHide();
}

// Intersect the EPUB frame with its visible clipping ancestors.
function visibleFrameBounds(frame, boundary) {
  const bounds = { left: boundary.left, right: boundary.right, top: boundary.top, bottom: boundary.bottom };
  for (let node = frame; node && node !== stage; node = node.parentElement || node.getRootNode()?.host) {
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    if (node === frame || /^(hidden|clip|scroll|auto)$/.test(style.overflowX)) {
      bounds.left = Math.max(bounds.left, rect.left);
      bounds.right = Math.min(bounds.right, rect.right);
    }
    if (node === frame || /^(hidden|clip|scroll|auto)$/.test(style.overflowY)) {
      bounds.top = Math.max(bounds.top, rect.top);
      bounds.bottom = Math.min(bounds.bottom, rect.bottom);
    }
  }
  return bounds;
}

function visibleBookRangeRects(range, boundary = stage.getBoundingClientRect()) {
  const frame = range?.startContainer?.ownerDocument?.defaultView?.frameElement;
  if (!frame?.isConnected || !frame.clientWidth || !frame.clientHeight) return [];
  const visible = visibleFrameBounds(frame, boundary);
  const frameBox = frame.getBoundingClientRect();
  const scaleX = frameBox.width / frame.clientWidth;
  const scaleY = frameBox.height / frame.clientHeight;
  return Array.from(range.getClientRects(), rect => ({
    left: Math.max(visible.left, frameBox.left + rect.left * scaleX),
    right: Math.min(visible.right, frameBox.left + rect.right * scaleX),
    top: Math.max(visible.top, frameBox.top + rect.top * scaleY),
    bottom: Math.min(visible.bottom, frameBox.top + rect.bottom * scaleY),
  })).filter(rect => rect.right > rect.left && rect.bottom > rect.top);
}

function notePlacement(height, top, bottom, naturalHeight) {
  const inset = 8, gap = 10;
  const below = Math.max(0, height - bottom - gap - inset);
  const above = Math.max(0, top - gap - inset);
  const showAbove = below < naturalHeight && above > below;
  const space = showAbove ? above : below;
  // If neither side can fit the content, overlap the quote instead of
  // collapsing the note to a sliver; long content scrolls within the stage.
  const maxHeight = space >= naturalHeight ? space : Math.max(0, height - inset * 2);
  const renderedHeight = Math.min(naturalHeight, maxHeight);
  const preferredTop = showAbove ? top - gap - renderedHeight : bottom + gap;
  return { side: showAbove ? 'above' : 'below', maxHeight,
    top: Math.max(inset, Math.min(preferredTop, height - renderedHeight - inset)) };
}

function spreadNote(visible, stageBox, gap, rects, point) {
  const middle = (visible.left + visible.right) / 2;
  const fromLeft = (point?.x ?? (rects[0].left + rects[0].right) / 2) < middle;
  const leftEdge = fromLeft ? middle + gap / 2 : visible.left + gap / 2;
  const rightEdge = fromLeft ? visible.right - gap / 2 : middle - gap / 2;
  const width = Math.min(rightEdge - leftEdge, 490);
  return {
    left: (fromLeft ? leftEdge : rightEdge - width) - stageBox.left,
    width,
    side: fromLeft ? 'right' : 'left',
    anchor: (point?.y ?? (rects[0].top + rects[0].bottom) / 2) - stageBox.top,
  };
}

function sideNotePlacement(height, anchor, naturalHeight, side) {
  const maxHeight = Math.max(0, height - 16);
  const renderedHeight = Math.min(naturalHeight, maxHeight);
  const top = Math.max(8, Math.min(anchor - 32, height - renderedHeight - 8));
  const pointer = Math.max(12, Math.min(anchor - top, renderedHeight - 12));
  return { side, maxHeight, top, pointer };
}

function closeFishChat() {
  if (active && !$('fish-chat').hidden) active.fishAtEnd = fishAtEnd();
  $('fish-chat').hidden = true;
  $('fish-open').setAttribute('aria-expanded', 'false');
  readerPage.removeAttribute('data-fish-chat');
  syncFishDisplayMenu();
  workspace.layout({ notify: false });
  if (active) {
    applyLayout(active);
    active.view.focus({ preventScroll: true });
  }
}

function openFishChat(session) {
  const wasClosed = $('fish-chat').hidden;
  $('fish-chat').hidden = false;
  $('fish-open').setAttribute('aria-expanded', 'true');
  readerPage.setAttribute('data-fish-chat', '');
  syncFishDisplayMenu();
  session.fishMessages ??= new Map();
  if (wasClosed) {
    workspace.layout({ notify: false });
    applyLayout(session);
  }
  if (wasClosed && session.fishAtEnd !== false) showLatestFishMessage();
  updateFishComposer();
  return wasClosed;
}

function setFishMarkdown(content, text, enabled = true) {
  content.classList.toggle('fish-markdown', enabled);
  if (enabled) content.innerHTML = renderChatMarkdown(String(text ?? ''));
  else content.textContent = text;
}

function fishTextBubble(text, fromUser, references = [], destination = $('fish-messages')) {
  const message = document.createElement('article');
  message.className = 'fish-message fish-arrive' + (fromUser ? ' fish-user' : '');
  message.setAttribute('aria-label', fromUser ? '你' : '大鱼');
  const bubble = document.createElement('div');
  bubble.className = 'fish-bubble';
  const content = document.createElement(fromUser ? 'p' : 'div');
  if (fromUser) content.textContent = text;
  else {
    content.className = 'fish-chat-text';
    if (text) setFishMarkdown(content, text);
  }
  if (references.length) {
    const sent = document.createElement('div');
    sent.className = 'fish-sent-references';
    sent.setAttribute('aria-label', '已发送的引用');
    sent.append(...references.map(reference => fishReferenceText(reference)));
    bubble.append(sent);
  }
  bubble.append(content);
  if (!fromUser) message.append($('fish-avatar').content.cloneNode(true));
  message.append(bubble);
  destination.append(message);
  return { message, bubble, content };
}

function fishAtEnd() {
  if ($('fish-chat').hidden) return active?.fishAtEnd !== false;
  const list = $('fish-messages');
  return list.scrollHeight - list.scrollTop - list.clientHeight < 28;
}

function showLatestFishMessage() {
  const list = $('fish-messages');
  list.scrollTop = list.scrollHeight;
  $('fish-new-messages').hidden = true;
  if (active) active.fishAtEnd = true;
}

function fishMessageChanged(follow) {
  if (follow && !$('fish-chat').hidden) showLatestFishMessage();
  else if (!follow) $('fish-new-messages').hidden = false;
}

function fishReferenceText(reference, draft = false) {
  const card = document.createElement('div');
  const author = document.createElement('span');
  author.className = 'fish-reference-label';
  const withInsight = draft && reference.role === 'assistant' && reference.quote;
  author.textContent = withInsight ? '原文与解读' : reference.role === 'source' ? '原文' : reference.role === 'user' ? '你' : '大鱼';
  const excerpt = document.createElement('div');
  excerpt.className = 'fish-reference-text';
  if (reference.role === 'assistant' && !withInsight) setFishMarkdown(excerpt, reference.text);
  else excerpt.textContent = withInsight ? reference.quote : reference.text;
  card.append(author, excerpt);
  return card;
}

function renderFishReferences(session) {
  $('fish-chat').toggleAttribute('data-about-chat', Boolean(session?.analysisExcluded));
  const list = $('fish-references');
  list.replaceChildren();
  for (const reference of session?.analysisExcluded ? [] : session?.fishReferences ?? []) {
    const card = fishReferenceText(reference, true);
    card.className = 'fish-reference';
    card.dataset.referenceId = reference.id;
    card.onclick = event => {
      if (event.pointerType !== 'touch' && !matchMedia('(hover: none)').matches) return;
      for (const other of list.children) other.classList.toggle('fish-reference-active', other === card);
    };
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'fish-reference-remove';
    remove.textContent = '×';
    remove.setAttribute('aria-label', '移除引用 ' + (reference.quote || reference.text).slice(0, 30));
    remove.onclick = event => {
      event.stopPropagation();
      const next = card.nextElementSibling ?? card.previousElementSibling;
      const focused = remove.matches(':focus-visible');
      session.fishReferences = session.fishReferences.filter(item => item.id !== reference.id);
      card.remove();
      list.hidden = !list.childElementCount;
      $('fish-reference-status').textContent = '';
      if (focused) (next?.querySelector('button') ?? $('fish-input')).focus({ preventScroll: true });
    };
    card.append(remove);
    list.append(card);
  }
  list.hidden = !list.childElementCount;
  $('fish-reference-status').textContent = '';
}

function addFishReference(session, reference) {
  if (session.analysisExcluded) return;
  const list = $('fish-references');
  const references = session.fishReferences ??= [];
  const existing = Array.from(list.children).find(card => card.dataset.referenceId === reference.id);
  if (existing) {
    $('fish-reference-status').textContent = '已引用这条消息。';
    list.scrollTop += existing.getBoundingClientRect().top - list.getBoundingClientRect().top;
    return;
  }
  const total = [...references, reference].reduce((size, item) =>
    size + item.text.length + (item.quote?.length ?? 0) + (item.contextText?.length ?? 0), 0);
  if (references.length === 8 || total > 10000 || reference.text.length > 2400 ||
      reference.quote?.length > 1200 || reference.cfi?.length > 2048) {
    $('fish-reference-status').textContent = '引用过多或过长，请减少引用。最多 8 条，每条消息最多 2400 字。';
    return;
  }
  references.push(reference);
  renderFishReferences(session);
  list.scrollTop = list.scrollHeight;
}

function followUpNote() {
  const session = active;
  const item = openNoteItem;
  if (!session || !item || session.catalogPreview || session.analysisExcluded || $('note-followup').hidden) return;
  // A dashed underline may mark just one phrase. Only expand to a complete
  // sentence when its range and text agree, never to a surrounding paragraph.
  const sentence = item.sentenceCfi && item.sourceSentence && item.sourceSentence.length <= 1200 &&
    candidateRange(session, item)?.toString().trim() === item.sourceSentence;
  const cfi = sentence ? item.sentenceCfi : supplementCfi(item);
  const quote = sentence ? item.sourceSentence : item.primary?.[0]?.quote || item.quote;
  const text = [item.text, ...(item.explanations?.slice(1).map(entry => entry.text) ?? [])].join('\n\n');
  const existing = session.fishReferences?.find(reference =>
    reference.role === 'assistant' && reference.cfi === cfi && reference.text === text);
  closeNote();
  const wasClosed = openFishChat(session);
  addFishReference(session, existing ?? { id: randomAnnotationId(), role: 'assistant', text, quote, cfi });
  $('fish-input').focus({ preventScroll: true });
  // A stacked composer reduces the visible book area. Keep the selected text in view.
  if (wasClosed) {
    void session.view.goTo(cfi).then(() => {
      if (session === active) highlightPersonalAnnotation(session, { rangeCfi: cfi });
    }).catch(() => {
      if (session === active) $('fish-reference-status').textContent = '原文位置暂不可用。';
    });
  }
}

function quoteSelection(event) {
  const session = active;
  const selection = personalSelection;
  if (!session || !selection || session.id !== selection.bookId ||
      session.book.sections?.[selection.index]?.excludeFromAnalysis) return;
  if (selection.quote.length > 1200) {
    setStatus('原文引用最多 1200 字，请缩短选区。', false, false, true);
    return;
  }
  const contextText = selectionChatContext(selection.range, selection.quote);
  closeNote();
  clearPersonalSelection();
  selection.doc.getSelection()?.removeAllRanges();
  openFishChat(session);
  const duplicate = session.fishReferences?.find(reference =>
    reference.role === 'source' && reference.cfi === selection.rangeCfi);
  const id = duplicate?.id ?? 'fish-' + (session.fishMessageSequence = (session.fishMessageSequence ?? 0) + 1);
  addFishReference(session, {
    id,
    role: 'source',
    text: selection.quote,
    quote: selection.quote,
    cfi: selection.rangeCfi,
    ...(contextText && { contextText }),
  });
  if (event.detail === 0 || matchMedia('(pointer: fine)').matches) $('fish-input').focus({ preventScroll: true });
}

function makeFishMessageReferencable(session, row, role, text, source = {}) {
  if (guestGuide) return;
  row.message.querySelector('.fish-action')?.remove();
  const id = 'fish-' + (session.fishMessageSequence = (session.fishMessageSequence ?? 0) + 1);
  const reference = { id, role, text, ...source };
  row.message.dataset.messageId = id;
  const action = document.createElement('button');
  action.className = 'fish-action';
  action.type = 'button';
  action.textContent = '引用';
  action.onclick = () => {
    addFishReference(session, reference);
    row.message.classList.remove('fish-action-visible');
  };
  row.content.onclick = event => {
    if (event.target.closest('a')) return;
    if (event.pointerType === 'touch' || matchMedia('(hover: none)').matches) {
      const reveal = !row.message.classList.contains('fish-action-visible');
      for (const other of $('fish-messages').querySelectorAll('.fish-action-visible')) {
        other.classList.remove('fish-action-visible');
      }
      row.message.classList.toggle('fish-action-visible', reveal);
    }
  };
  row.message.append(action);
}

function updateFishComposer() {
  const busy = Boolean(active?.fishRequest || active?.fishHistoryOpening || active?.catalogPreview);
  const input = $('fish-input');
  $('fish-send').disabled = busy || !input.value.trim();
  for (const button of $('fish-messages').querySelectorAll('.fish-retry')) button.disabled = busy;
}

function fishFeedbackIcon(direction) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', direction === 'up'
    ? 'M7.5 10.5 11 4.4c.4-.7 1.5-.5 1.7.3l.3 1.1-.7 3.2h5.2c1.2 0 2 1.1 1.7 2.2l-1.5 6.4a1.8 1.8 0 0 1-1.8 1.4H7.5m0-8.5H4v8.7h3.5m0-8.7v8.7'
    : 'M7.5 13.5 11 19.6c.4.7 1.5.5 1.7-.3l.3-1.1-.7-3.2h5.2c1.2 0 2-1.1 1.7-2.2l-1.5-6.4a1.8 1.8 0 0 0-1.8-1.4H7.5m0 8.5H4V4.8h3.5m0 8.7V4.8');
  svg.append(path);
  return svg;
}

function chatFeedbackDetails(session, { answerId = '', sourceSentence = '', anchorText = '', question = '', answerText = '' }) {
  const cfi = session.fishContext?.cfi;
  return {
    type: session.id === 'sample' ? 'sample-insight' : 'fish-chat',
    chapterLabel: session.location?.tocItem?.label?.slice(0, 300) || '',
    ...(cfi && { cfi }),
    sourceSentence: sourceSentence.slice(0, 10_000),
    anchorText: anchorText.slice(0, 4_000),
    question: question.slice(0, 4_000),
    answerText: answerText.slice(0, 4_000),
    ...(answerId && { answerId, answerVersion: 'fish-chat-v1' }),
  };
}

function attachFishFeedback(session, row, { identity, snapshot }) {
  if (!identity) return;
  const controls = document.createElement('div');
  controls.className = 'fish-feedback';
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', '评价这条回答');
  const state = { identity, snapshot, saved: null, busy: true, status: '' };
  const buttons = {};
  for (const direction of ['up', 'down']) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.vote = direction;
    button.setAttribute('aria-label', direction === 'up' ? '有帮助' : '有问题');
    button.title = direction === 'up' ? '有帮助' : '有问题';
    button.append(fishFeedbackIcon(direction));
    button.onclick = async () => {
      if (state.busy || !state.saved) return;
      const vote = state.saved.vote === direction ? null : direction;
      state.busy = true;
      render();
      try {
        state.saved = await sendJson(`/api/books/${session.id}/note-feedback`, 'PUT', {
          ...identity,
          snapshot,
          vote,
          comment: '',
        }, true, AbortSignal.timeout(10_000));
        state.status = vote ? '' : '已撤销评价';
      } catch (error) {
        state.status = error.message || '评价保存失败，请重试。';
      } finally {
        state.busy = false;
        render();
      }
    };
    buttons[direction] = button;
    controls.append(button);
  }
  const status = document.createElement('span');
  status.className = 'fish-feedback-status';
  status.setAttribute('role', 'status');
  controls.append(status);
  function render() {
    for (const [direction, button] of Object.entries(buttons)) {
      button.disabled = state.busy || !state.saved;
      button.setAttribute('aria-pressed', String(state.saved?.vote === direction));
    }
    status.textContent = state.status;
  }
  row.bubble.append(controls);
  render();
  void sendJson(`/api/books/${session.id}/note-feedback/read`, 'POST', identity, false,
    AbortSignal.timeout(10_000))
    .then(saved => {
      state.saved = saved;
      state.status = '';
    })
    .catch(() => {
      state.status = '评价读取失败';
    })
    .finally(() => {
      state.busy = false;
      render();
    });
}

function fishRetry(row, label, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'fish-retry';
  button.textContent = label;
  button.onclick = action;
  row.bubble.append(button);
  return button;
}

function showUnsavedFishEntry(row, action) {
  row.bubble.querySelector('.fish-save-error')?.remove();
  const status = document.createElement('div');
  status.className = 'fish-save-error';
  status.setAttribute('role', 'status');
  status.textContent = '本次记录未保存';
  row.bubble.append(status);
  status.append(fishRetry(row, '重试保存', action));
}

function unsavedFishEntry(session, entry, operation) {
  let entries = unsavedFishEntries.get(session.id);
  if (operation) {
    if (!entries) unsavedFishEntries.set(session.id, entries = new Map());
    entries.set(entry.id, { entry, operation });
  } else {
    entries?.delete(entry.id);
    if (!entries?.size) unsavedFishEntries.delete(session.id);
  }
}

async function persistFishEntry(session, entry, row, render = () => {}) {
  let stored;
  try {
    stored = publicAccount ? entry : await saveChat(session.id, entry);
  } catch {
    unsavedFishEntry(session, entry, 'save');
  }
  render(stored ?? entry);
  if (stored) {
    unsavedFishEntry(session, entry);
    row?.bubble.querySelector('.fish-save-error')?.remove();
    return;
  }
  const current = active?.id === session.id && active;
  const visibleRow = current?.fishHistoryRows?.get(entry.id);
  if (visibleRow) {
    showUnsavedFishEntry(visibleRow, () => void persistFishEntry(current, entry, visibleRow));
  }
}

function paintFishReply(session, row, turn, error, { feedback = false } = {}) {
  row.bubble.replaceChildren(row.content);
  row.content.className = 'fish-chat-text';
  row.message.classList.remove('fish-pending');
  if (turn.reply) {
    setFishMarkdown(row.content, turn.reply);
    makeFishMessageReferencable(session, row, 'assistant', turn.reply, turn.source);
    if (feedback && turn.answerId) attachFishFeedback(session, row, {
      identity: { answerId: turn.answerId },
      snapshot: chatFeedbackDetails(session, {
        answerId: turn.answerId,
        sourceSentence: turn.source?.sourceSentence || turn.source?.quote || '',
        anchorText: turn.source?.anchorText || turn.source?.quote || '',
        question: turn.payload.message,
        answerText: turn.reply,
      }),
    });
    return;
  }
  row.content.textContent = error?.message || '回复已中断，可以重试。';
  const configureGuestKey = guestReading && error && guestBudgetBlocked(error);
  if (configureGuestKey || (!guestReading && error &&
      (error.payload?.code === 'model_unconfigured' || /尚未配置|未配置模型/.test(error.message)))) {
    fishRetry(row, configureGuestKey ? guestModelConfigureLabel : '配置模型',
      configureGuestKey ? () => openMe('guest-ai', { preferPersonal: true }) : () => void openModelSettings());
  }
  fishRetry(row, '重试', () => void requestFishReply(session, turn, row));
}

async function requestFishReply(session, turn, row) {
  if (session !== active || session.fishRequest || session.catalogPreview) return;
  if (fishIncludesExcludedSource(session, turn.payload, turn.payload.references)) {
    $('fish-reference-status').textContent = '书前说明不参与 AI 分析。';
    return;
  }
  const controller = new AbortController();
  session.fishRequest = controller;
  updateFishComposer();
  let attempt = turn;
  try {
    if (!publicAccount) {
      try {
        attempt = await claimChatTurn(session.id, { ...turn, attemptId: randomAnnotationId() });
      } catch {
        unsavedFishEntry(session, turn, 'request');
        if (session === active) {
          row.bubble.replaceChildren(row.content);
          row.content.className = 'fish-chat-text';
          row.content.textContent = '问题已保留，保存后发送。';
          showUnsavedFishEntry(row, () => void requestFishReply(session, turn, row));
        }
        return;
      }
      unsavedFishEntry(session, turn);
      if (!attempt) {
        const current = await getChat(session.id, turn.id).catch(() => null);
        if (session === active) {
          if (current?.reply && current.explicitReferences.length) session.fishContext = fishTurnContext(current);
          paintFishReply(session, row, current?.reply ? current : turn,
            new Error('这个问题正在另一处等待回复，稍后可以重试。'));
        }
        return;
      }
    }
    if (session === active) {
      row.bubble.replaceChildren(row.content);
      row.content.className = 'fish-chat-text fish-waiting';
      const dots = Array.from({ length: 3 }, () => {
        const dot = document.createElement('span');
        dot.setAttribute('aria-hidden', 'true');
        return dot;
      });
      const status = document.createElement('span');
      status.className = 'visually-hidden';
      status.textContent = '大鱼正在回复';
      row.content.replaceChildren(...dots, status);
      row.message.classList.add('fish-pending');
    }
    const previous = publicAccount
      ? session.fishTurns.filter(item => item.key === turn.key && item.reply).slice(-4)
      : await recentChatTurns(session.id, turn.key);
    const history = previous.flatMap(item => [{ role: 'user', content: item.payload.message },
      { role: 'assistant', content: item.reply.slice(0, 4000) }]);
    controller.signal.throwIfAborted();
    const { reply, answerId } = await sendJson(`/api/books/${session.id}/fish-chat`, 'POST',
      { ...turn.payload, history }, false, controller.signal);
    await persistFishEntry(session, { ...attempt, reply, answerId, status: 'complete' }, row, answered => {
      Object.assign(turn, answered);
      const current = active?.id === session.id && active;
      const target = current?.fishHistoryRows?.get(turn.id);
      if (!target) return;
      const follow = fishAtEnd();
      if (turn.explicitReferences.length) {
        current.fishContext = fishTurnContext(turn);
      }
      paintFishReply(current, target, answered, answered.reply ? undefined :
        new Error('这个问题正在另一处等待回复，稍后可以重试。'), { feedback: true });
      fishMessageChanged(follow);
    });
  } catch (error) {
    const failed = { ...attempt, status: 'failed' };
    if (session === active) {
      const follow = fishAtEnd();
      paintFishReply(session, row, failed, error);
      fishMessageChanged(follow);
    }
    await persistFishEntry(session, failed, row);
  } finally {
    if (session.fishRequest === controller) session.fishRequest = null;
    if (session === active) updateFishComposer();
  }
}

function sendFishMessage(event) {
  event.preventDefault();
  const session = active;
  const input = $('fish-input');
  const message = input.value.trim();
  if (!session || session.fishRequest || session.fishHistoryOpening ||
      session.catalogPreview || !message) return;
  const aboutChat = Boolean(session.analysisExcluded);
  const references = aboutChat ? [] : (session.fishReferences ?? []).map(reference => ({ ...reference }));
  const useExampleReply = !aboutChat && !references.length && guestGuide?.step === 5 &&
    session.id === publicConfig.bookId && message === exampleQuestion;
  const context = useExampleReply
    ? session.guestGuideFishContext ?? { quote: guideQuote, explanation: guideExplanation }
    : aboutChat ? null : session.fishContext;
  const {
    quote = '', explanation = '', cfi, key: contextKey,
    sourceSentence = '', anchorText = '', references: previousReferences,
  } = context ?? {};
  const contextReferences = references.length ? references : useExampleReply ? undefined : previousReferences;
  if (fishIncludesExcludedSource(session, contextReferences?.length ? {} : { cfi }, contextReferences)) {
    $('fish-reference-status').textContent = '书前说明不参与 AI 分析。';
    return;
  }
  const guestModelAvailable = guestReading && guestModelAvailableFor(session);
  const hasSource = Boolean(quote || contextReferences?.some(reference => reference.quote && reference.cfi));
  if (guestReading && !useExampleReply && ((!aboutChat && !hasSource) || !guestModelAvailable)) {
    $('fish-reference-status').textContent = guestModelAvailable
      ? '先引用一句原文，或点正文里的虚线，再提问。' : guestModelUnavailableText(session);
    if (!guestModelAvailable && mobileInstall) openMe('guest-ai');
    else if (!guestModelAvailable && session.id !== 'sample') {
      setStatus(guestModelUnavailableText(session), false, true, true);
    }
    return;
  }
  const id = randomAnnotationId();
  const key = aboutChat ? 'about-joyfin' : references.length ? `turn:${id}` : contextKey;
  const explicitSource = references.find(reference => reference.role === 'source');
  const source = explicitSource ? { quote: explicitSource.quote, cfi: explicitSource.cfi }
    : !references.length && quote && cfi
    ? { quote, cfi, sourceSentence, anchorText }
    : {};
  const turn = { id, key, sentAt: Date.now(), type: 'turn', status: 'pending',
    importInstance: session.record?.importInstance,
    explicitReferences: references, source, payload: aboutChat ? { message, scope: 'about-joyfin' } : { message,
    ...(contextReferences ? { references: contextReferences } :
      {
        quote: quote.slice(0, 4000),
        explanation: explanation.slice(0, 4000),
        ...(cfi && { cfi }),
      }) } };
  if (publicAccount && !useExampleReply) (session.fishTurns ??= []).push(turn);
  input.value = '';
  if (!aboutChat) session.fishReferences = [];
  renderFishReferences(session);
  guestGuide?.questionSent();
  if (useExampleReply) {
    fishTextBubble(message, true);
    fishTextBubble(exampleReply, false);
    updateFishComposer();
  } else {
    const row = renderFishTurn(session, turn);
    void requestFishReply(session, turn, row);
  }
  showLatestFishMessage();
}

function fishIncludesExcludedSource(session, source, references = []) {
  if (!session.book?.sections?.some(section => section.excludeFromAnalysis)) return false;
  return [source, ...(references ?? [])].some(({ cfi }) => {
    if (!cfi) return false;
    try {
      return session.book.sections[session.view.resolveCFI(cfi).index]?.excludeFromAnalysis;
    } catch {
      return false;
    }
  });
}

function fishSourceLink(session, source, context) {
  const reference = document.createElement('button');
  reference.type = 'button';
  reference.className = 'fish-quote';
  reference.textContent = source.quote;
  reference.title = '回到原文';
  reference.onclick = async () => {
    if (session !== active) return;
    if (context) session.fishContext = context;
    const unavailable = () => {
      if (session === active) $('fish-reference-status').textContent = '原文位置暂不可用。';
    };
    try {
      const located = session.view.resolveCFI(source.cfi);
      if (!Number.isInteger(located?.index) || !session.book.sections[located.index]) {
        unavailable();
        return;
      }
      await navigate(session, () => session.view.goTo(source.cfi));
      if (session !== active) return;
      const doc = session.view.renderer.getContents().find(item => item.index === located.index)?.doc;
      const range = doc && located.anchor?.(doc);
      if (!range || (!range.collapsed &&
          !normalizeAnnotationText(range.toString()).includes(normalizeAnnotationText(source.quote)))) {
        unavailable();
        return;
      }
      highlightPersonalAnnotation(session, { rangeCfi: source.cfi });
    } catch {
      unavailable();
    }
  };
  return reference;
}

function renderFishTurn(session, turn, destination) {
  const references = turn.explicitReferences ?? [];
  const user = fishTextBubble(turn.payload.message, true, references, destination);
  const sources = (references.length ? references : turn.payload.references ?? [turn.source])
    .filter(source => source?.quote && source.cfi);
  if (sources.length) user.bubble.prepend(...sources.map(source => fishSourceLink(session, source, fishTurnContext(turn))));
  makeFishMessageReferencable(session, user, 'user', turn.payload.message, turn.source);
  const row = fishTextBubble('', false, [], destination);
  (session.fishHistoryRows ??= new Map()).set(turn.id, row);
  return row;
}

function fishTurnContext({ key, source, payload }) {
  return { ...source, key, quote: payload.quote ?? source?.quote, cfi: payload.cfi ?? source?.cfi,
    explanation: payload.explanation, references: payload.references };
}

function renderFishExplanation(session, entry, destination) {
  const row = fishTextBubble(entry.text, false, [], destination);
  if (entry.source?.quote && entry.source.cfi) {
    row.bubble.prepend(fishSourceLink(session, entry.source, entry.context));
  }
  (session.fishHistoryRows ??= new Map()).set(entry.id, row);
  if (entry.context?.key) {
    (session.fishMessages ??= new Map()).set(entry.context.key, row.message);
  }
  makeFishMessageReferencable(session, row, 'assistant', entry.text, entry.source);
  return row;
}

function renderFishHistoryEntry(session, entry, destination, unsaved) {
  const existing = session.fishHistoryRows?.get(entry.id);
  if (existing) return;
  const row = entry.type === 'turn'
    ? renderFishTurn(session, entry, destination) : renderFishExplanation(session, entry, destination);
  if (entry.type === 'turn') paintFishReply(session, row, entry);
  if (unsaved === 'request') {
    row.bubble.replaceChildren(row.content);
    row.content.className = 'fish-chat-text';
    row.content.textContent = '问题已保留，保存后发送。';
    showUnsavedFishEntry(row, () => void requestFishReply(session, entry, row));
  } else if (unsaved) {
    showUnsavedFishEntry(row, () => void persistFishEntry(session, entry, row));
  }
}

async function loadFishHistory(session, initial = false) {
  if (publicAccount || !session || session.fishHistoryLoading || (!initial && !session.fishHistoryCursor)) return;
  session.fishHistoryLoading = true;
  const messages = $('fish-messages');
  const showOlder = session.fishHistoryMore ??= document.createElement('button');
  const readFailure = '暂时无法读取在此浏览器保存的对话。';
  showOlder.type = 'button';
  showOlder.className = 'fish-retry fish-history-more';
  showOlder.textContent = '加载更早的记录';
  showOlder.onclick = () => void loadFishHistory(session);
  showOlder.disabled = true;
  try {
    const { entries, nextCursor } = await listChat(session.id, { before: session.fishHistoryCursor });
    if (session !== active) return;
    session.fishHistoryCursor = nextCursor;
    if (initial && !session.fishContext) {
      const last = entries.findLast(entry => entry.type === 'explanation' ||
        (entry.reply && entry.payload?.scope !== 'about-joyfin'));
      if (last) session.fishContext = last.type === 'explanation' ? last.context : fishTurnContext(last);
    }
    const older = document.createDocumentFragment();
    const unsaved = initial ? unsavedFishEntries.get(session.id) : undefined;
    for (const entry of entries) {
      const pending = unsaved?.get(entry.id);
      renderFishHistoryEntry(session, pending?.entry ?? entry, older, pending?.operation);
    }
    for (const { entry, operation } of unsaved?.values() ?? []) {
      renderFishHistoryEntry(session, entry, older, operation);
    }
    const height = messages.scrollHeight;
    const scroll = messages.scrollTop;
    showOlder.remove();
    messages.prepend(older);
    if (nextCursor) messages.prepend(showOlder);
    if ($('fish-reference-status').textContent === readFailure) $('fish-reference-status').textContent = '';
    if (initial) showLatestFishMessage();
    else messages.scrollTop = scroll + messages.scrollHeight - height;
  } catch {
    if (session === active) {
      $('fish-reference-status').textContent = readFailure;
      showOlder.textContent = '重试读取记录';
      showOlder.onclick = () => void loadFishHistory(session, initial);
      messages.prepend(showOlder);
      if (initial) {
        for (const { entry, operation } of unsavedFishEntries.get(session.id)?.values() ?? []) {
          renderFishHistoryEntry(session, entry, messages, operation);
        }
      }
    }
  } finally {
    session.fishHistoryLoading = false;
    showOlder.disabled = false;
  }
}

function archiveFishExplanation(session, item, range, row, archivedContext) {
  if (publicAccount || (item.guestGuideQuote && guestGuide?.step >= 3)) return;
  const context = archivedContext ?? {
    key: supplementMarkKey(item),
    quote: range?.toString().trim() || item.primary?.[0]?.quote,
    cfi: supplementCfi(item),
    explanation: item.text,
    sourceSentence: item.sourceSentence || '',
    anchorText: item.supplementQuote || '',
  };
  if (!context.quote || !context.cfi) return;
  const { quote, cfi } = context;
  const id = chatExplanationId(context);
  if (session.fishHistoryRows?.has(id)) return;
  const entry = { id, type: 'explanation', sentAt: Date.now(), source: { quote, cfi }, context,
    importInstance: session.record?.importInstance,
    text: [item.text, ...(item.explanations?.slice(1).map(part => part.text) ?? [])].join('\n\n') };
  if (!row) row = renderFishExplanation(session, entry);
  session.fishMessages ??= new Map();
  (session.fishHistoryRows ??= new Map()).set(id, row);
  void persistFishEntry(session, entry, row);
}

const firstChapterReadingNotes = [
  ['borrowed-myth', '“通灵”之说', '“通灵”指事物有了灵性。作者借这样的神话讲故事，把难以用日常经验说明的事放在虚构的叙述里。'],
  ['stone-title', '撰此《石头记》一书也', '“撰”就是写作。《石头记》是此处交代的书名，也与即将讲到的石头有关。'],
  ['hidden-name', '故曰“甄士隐”云云', '“故曰”是“所以叫作”，“云云”相当于“诸如此类”。作者用人物名字接住上文“真事隐”的谐音。'],
  ['women', '觉其行止见识皆出于我之上', '“行止”指平常的举动和为人。叙述者回顾旧识，觉得那些女子的为人和见识都超过了自己。'],
  ['dwelling', '茅椽蓬牖，瓦灶绳床', '茅草屋顶、蓬草遮窗、瓦灶和绳编的床，这四样东西一起写出居处的简陋。'],
  ['half-fiction', '假语村言', '这里指借虚构、用浅近的口吻来讲故事。它也与上文的“真事隐”相照应。'],
  ['purpose', '此书立意本旨', '“立意本旨”是全书的根本用意。叙述者提醒读者留意一再出现的“梦”和“幻”。'],
  ['storyteller', '列位看官', '说书人称呼听众的开场白。小说在这里仿佛转成说书人口吻，直接向读者发问。'],
  ['unused-stone', '独自己无材不堪入选', '“不堪”在这里是“不够资格”。众石都被选去补天，唯有这块石头觉得自己无用。'],
  ['red-dust', '打动凡心', '“凡心”是对人间生活的向往。这块已有灵性的石头，听到富贵繁华后也想亲自去体验。'],
  ['inscription', '须得再镌上数字', '“镌”是刻，“数字”在这里是几个字。僧人打算在玉上刻字，使人看出它不同寻常。'],
  ['poem', '倩谁记去作奇传', '“倩”是请人帮忙。这句诗问：能请谁把这些经历记下，写成一段不同寻常的故事？'],
  ['transcript', '不敢稍加穿凿', '“穿凿”是牵强附会或硬加改变。石头说，关于人物的悲欢和际遇，它尽量按亲历所见来写。'],
  ['poem-opening', '满纸荒唐言，一把辛酸泪', '上句写故事表面离奇，下句写写作者心里的辛酸。两句放在一起，提示读者离奇故事中也有真切感受。'],
  ['officialdom', '不以功名为念', '甄士隐不把科举得名或仕途升迁挂在心上。他更喜欢赏花、种竹和吟诗。'],
  ['travel', '各干营生去罢', '“营生”这里指各自要办的事。两人说定分头行动，过后再会合。'],
  ['stranded', '淹蹇住了', '“淹”有滞留的意思，“蹇”指处境不顺。这里是说贾雨村进京遇阻，只好暂时住下来。'],
  ['exams', '春闱一战', '“春闱”指春季举行的会试。“一战”是比喻，甄士隐劝雨村进京参加这场考试。'],
  ['lantern-show', '社火花灯', '“社火”是节庆里的民间表演，“花灯”是元宵供观赏的彩灯，合在一起写出街上的节日热闹。'],
  ['song', '好便是了，了便是好', '道人把“好”和“了”放在一起说。“了”在这里有放下和了结之意，他借这句绕口话引出歌的名字。'],
  ['marriage', '都是为他人作嫁衣裳', '字面上是辛苦做衣却给别人穿用。此处用它比喻自己忙碌争求，所得最后归了别人。'],
];

function guestChapterMarks(session, doc, index) {
  const tutorial = ['intro', publicConfig.guideQuote || guideQuote, publicConfig.guideExplanation || guideExplanation];
  const pending = new Map([tutorial, ...firstChapterReadingNotes].map(([id, quote, text]) => [id, { quote, text }]));
  const items = [];
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  let node;
  while (pending.size && (node = walker.nextNode())) {
    if (!node.parentElement.closest('p')) continue;
    for (const [id, { quote, text }] of pending) {
      const start = node.data.indexOf(quote);
      if (start < 0) continue;
      const range = doc.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + quote.length);
      const cfi = session.view.getCFI(index, range);
      items.push({
        id: `red-chamber-${id}`,
        markKey: `ai-auto:red-chamber-${id}`,
        guestGuideQuote: id === 'intro',
        cfi, text,
        primary: [{ cfi, quote, visible: true, range }],
      });
      pending.delete(id);
    }
  }
  return items;
}

async function markGuestChapter(session, index, { redraw = false } = {}) {
  if (session !== active || index !== session.guestStartIndex) return;
  const doc = session.view.renderer.getContents().find(content => content.index === index)?.doc;
  if (!doc?.body) return;
  session.guestAnchors ??= new WeakMap();
  if (!session.guestAnchors.has(doc)) session.guestAnchors.set(doc, guestChapterMarks(session, doc, index));
  const items = session.guestAnchors.get(doc);
  const isCurrent = () => session === active && session.view.renderer.getContents().some(content => content.doc === doc);
  await queueMarkWork(session, async () => {
    for (const item of items) {
      if (!isCurrent()) return;
      await renderMark(session, item, { redraw, isCurrent });
    }
  });
  if (!isCurrent()) return;
  const tutorial = items.find(item => item.guestGuideQuote);
  if (tutorial && session.items.has(tutorial.markKey)) {
    const range = tutorial.primary[0].range;
    if (session.guestGuideRange !== range) {
      session.guestGuideRange = range;
      guestGuide.anchor(() => openCandidateExplanation(session, tutorial, range), () => visibleBookRangeRects(range));
    } else guestGuide.refresh();
    return tutorial;
  }
}

function showFishMessage(session, item, range, { reveal = true } = {}) {
  if (!range) return;
  const cfi = supplementCfi(item);
  const quote = range.toString().trim() || item.primary?.[0]?.quote;
  if (!quote || !cfi) return false;
  if (reveal) closeNote();
  const wasClosed = reveal && openFishChat(session);
  const markKey = supplementMarkKey(item);
  session.fishContext = {
    key: markKey,
    quote,
    cfi,
    explanation: item.text,
    sourceSentence: item.sourceSentence || '',
    anchorText: item.supplementQuote || quote,
  };
  if (item.guestGuideQuote) session.guestGuideFishContext = session.fishContext;
  let message = session.fishMessages.get(markKey);
  let historyRow;
  const returnToQuote = async () => {
    if (active !== session) return;
    try {
      await session.view.goTo(cfi);
      if (active === session) highlightPersonalAnnotation(session, { rangeCfi: cfi });
    } catch {
      if (active === session) setStatus('原文位置暂不可用。', true);
    }
  };
  if (message) {
    message.classList.remove('fish-focus', 'fish-arrive');
    void message.offsetWidth;
    message.classList.add('fish-focus');
  } else {
    const explanations = [item.text, ...(item.explanations?.slice(1).map(entry => entry.text) ?? [])];
    const messageText = explanations.join('\n\n');
    const row = fishTextBubble(messageText, false);
    historyRow = row;
    message = row.message;
    if (item.origin === 'manual') {
      const sourceLabel = document.createElement('span');
      sourceLabel.className = 'fish-source-label';
      sourceLabel.textContent = supplementCopyFor(item).title;
      row.bubble.prepend(sourceLabel);
    }
    const reference = document.createElement('button');
    reference.type = 'button';
    reference.className = 'fish-quote';
    reference.title = '回到原文';
    reference.textContent = quote;
    reference.onclick = returnToQuote;
    if (guestGuide) row.bubble.prepend(reference);
    else row.bubble.append(reference);
    makeFishMessageReferencable(session, row, 'assistant', messageText, { quote, cfi });
    const feedbackIdentity = item.analysisId ? { analysisId: item.analysisId, noteId: item.id } :
      item.pageStart && item.pageEnd ? {
        pageStart: item.pageStart, pageEnd: item.pageEnd, cfi: item.cfi, text: item.text,
      } : null;
    attachFishFeedback(session, row, {
      identity: feedbackIdentity,
      snapshot: chatFeedbackDetails(session, {
        sourceSentence: item.sourceSentence || '',
        anchorText: item.supplementQuote || quote,
        answerText: item.text,
      }),
    });
    session.fishMessages.set(markKey, message);
  }
  if (!$('fish-chat').hidden) {
    const list = $('fish-messages');
    const viewport = list.getBoundingClientRect();
    const bounds = message.getBoundingClientRect();
    if (bounds.top < viewport.top) list.scrollTop += bounds.top - viewport.top;
    else if (bounds.bottom > viewport.bottom) list.scrollTop += bounds.bottom - viewport.bottom;
    if (fishAtEnd()) $('fish-new-messages').hidden = true;
    if (wasClosed && !item.guestGuideQuote) void returnToQuote();
    else highlightPersonalAnnotation(session, { rangeCfi: cfi });
  } else {
    session.fishAtEnd = true;
  }
  archiveFishExplanation(session, item, range, historyRow ?? {
    message, bubble: message.querySelector('.fish-bubble'),
  }, session.fishContext);
  if (guestGuide) {
    if (item.guestGuideQuote && guestGuide.step >= 3) guestGuide.explanationShown();
    updateFishComposer();
  }
  return true;
}

function candidateRange(session, item) {
  const cfi = item?.sentenceCfi || supplementCfi(item);
  if (!cfi) return null;
  try {
    const resolved = session.view.resolveCFI(cfi);
    const contents = session.view.renderer.getContents();
    const doc = (contents.find(content => content.index === resolved.index) || contents[0])?.doc;
    const range = doc ? resolved.anchor(doc) : null;
    return range && !range.collapsed ? range : null;
  } catch {
    return null;
  }
}

function openCandidateExplanation(session, item, range, point) {
  if (!item || fishDisplayMode === 'hidden' && !(item.guestGuideQuote && guestGuide?.step >= 3)) return false;
  const initial = range || candidateRange(session, item);
  if (!initial) {
    setStatus('暂时无法定位这条会意，请刷新后重试。', true);
    return false;
  }
  if (fishDisplayMode === 'chat' || item.guestGuideQuote && guestGuide?.step >= 3) {
    return showFishMessage(session, item, initial);
  }
  let opened = lift(item, initial, undefined, point);
  if (!opened) {
    const fallback = candidateRange(session, item);
    if (fallback && fallback !== initial) opened = lift(item, fallback, undefined, point);
  }
  if (!opened) {
    setStatus('暂时无法定位这条会意，请刷新后重试。', true);
    return false;
  }
  const key = supplementMarkKey(item);
  if (openNoteCfi === key) {
    candidateNoteKey = key;
    archiveFishExplanation(session, item, initial);
  }
  return true;
}

function handleAnnotationHits(session, hits, point) {
  if (session !== active || session.annotationClick?.skip) return;
  closePersonalMarkMenu();
  const click = session.annotationClick || (session.annotationClick = {
    hit: false, skip: false, stacked: false, synthetic: true,
  });
  click.hit = true;
  click.stacked = true;
  if (click.synthetic) {
    queueMicrotask(() => {
      if (session.annotationClick === click) session.annotationClick = null;
    });
  }
  const notes = hits.flatMap(({ key }) => {
    if (!key?.startsWith('personal:')) return [];
    const annotation = session.personalItems.get(key.slice('personal:'.length));
    return annotation ? [annotation] : [];
  });
  const aiItems = hits.map(({ key }) => session.items.get(key)).filter(Boolean);
  const aiItem = aiItems.find(item => item.origin === 'manual') ?? aiItems[0];
  if (aiItem && !notes.length) {
    const hit = hits.find(({ key }) => session.items.get(key) === aiItem);
    openCandidateExplanation(session, aiItem, hit?.range, point);
  } else if (notes.length === 1) {
    const [annotation] = notes;
    if (annotation.body?.trim()) {
      const markKey = personalAnnotationKey(annotation.id);
      const range = hits.find(hit => hit.key === markKey)?.range;
      const explanations = aiItem ? [annotation, ...(aiItem.explanations?.length ? aiItem.explanations : [aiItem])] : undefined;
      lift({ markKey, text: annotation.body, explanations }, range, undefined, undefined, { annotation, relatedAi: aiItem });
    } else openPersonalMarkMenu(annotation, hits.find(hit => hit.key === personalAnnotationKey(annotation.id))?.range);
  } else if (notes.length > 1) {
    openOverlappingPersonalNotes(session, notes);
  }
}

function handleAnnotationPress(session, value, range) {
  if (session !== active || session.annotationClick?.skip || session.annotationClick?.stacked ||
      !session.items.has(value)) return;
  if (session.annotationClick) session.annotationClick.hit = true;
  openCandidateExplanation(session, session.items.get(value), range);
}

function lift(item, range, paragraphNotes = active?.paragraphNotes.get(item.paragraphNotesKey || item.paragraphCfi), point,
  { replace = false, annotation, relatedAi } = {}) {
  const markKey = supplementMarkKey(item);
  if (openNoteCfi === markKey && !note.hidden && !replace) { closeNote(true); return true; }
  const replacing = replace && !note.hidden && !note.inert;
  const doc = range?.startContainer.ownerDocument;
  const win = doc?.defaultView;
  const frame = win?.frameElement;
  if (!frame) return false;
  const boundary = stage.getBoundingClientRect();
  const visible = visibleFrameBounds(frame, boundary);
  const frameBox = frame.getBoundingClientRect();
  // Fixed-layout EPUB frames can be scaled by Foliate.
  const scaleX = frameBox.width / frame.clientWidth || 1;
  const scaleY = frameBox.height / frame.clientHeight || 1;
  const rects = Array.from(range.getClientRects(), rect => ({
    left: Math.max(visible.left, frameBox.left + rect.left * scaleX),
    right: Math.min(visible.right, frameBox.left + rect.right * scaleX),
    top: Math.max(visible.top, frameBox.top + rect.top * scaleY),
    bottom: Math.min(visible.bottom, frameBox.top + rect.bottom * scaleY),
  })).filter(rect => rect.right > rect.left && rect.bottom > rect.top);
  if (!rects.length) return false;
  const click = point && {
    x: frameBox.left + point.x * scaleX,
    y: frameBox.top + point.y * scaleY,
  };

  if (!replacing) {
    closeNote();
    previousFocus = viewport.querySelector('foliate-view');
  }
  if (win.CSS?.highlights && win.Highlight) {
    noteHighlight = win.CSS.highlights;
    noteHighlight.set('reading-note', new win.Highlight(range));
  }

  const renderer = active.view.renderer;
  const spread = !active.view.isFixedLayout && renderer.heads?.length === 2 &&
    win.getComputedStyle(doc.body).writingMode === 'horizontal-tb';
  const gap = parseFloat(win.getComputedStyle(doc.documentElement).columnGap) || 0;
  const inset = 8;
  const last = rects.at(-1);
  const middle = (visible.left + visible.right) / 2;
  const onLeft = (last.left + last.right) / 2 < middle;
  const columnLeft = spread && !onLeft ? middle + gap / 2 : visible.left;
  const columnRight = spread && onLeft ? middle - gap / 2 : visible.right;
  const columnRects = spread ? rects.filter(rect => rect.right > columnLeft && rect.left < columnRight) : rects;
  const first = columnRects.reduce((first, rect) => rect.top < first.top ? rect : first, last);
  const top = first.top - boundary.top;
  const bottom = Math.max(...columnRects.map(rect => rect.bottom), last.bottom) - boundary.top;
  const opposite = spread && spreadNote(visible, boundary, gap, rects, click);
  const width = opposite ? opposite.width : Math.min(390, columnRight - columnLeft - inset * 2);
  const left = opposite ? opposite.left : Math.max(inset, columnLeft - boundary.left + inset,
    Math.min(last.left - boundary.left, columnRight - boundary.left - width - inset));
  const replyAnchor = rect => Math.max(16, Math.min(width - 16,
    (rect.left + rect.right) / 2 - boundary.left - left));
  const copy = supplementCopyFor(item);
  const bookFootnote = supplementCfi(item).startsWith('footnote:');
  note.dataset.reply = annotation ? 'personal' : 'ai';
  $('note-title').textContent = annotation ? '个人批注' : bookFootnote ? '书内注释' : copy.title;
  $('note-followup').hidden = Boolean(annotation || bookFootnote || item.placeholder || item.pending ||
    active.catalogPreview || active.analysisExcluded || !supplementCfi(item) ||
    !(item.primary?.[0]?.quote || item.quote));
  $('note-votes').setAttribute('aria-label', '评价' + copy.title);
  const edit = $('edit-reply');
  edit.hidden = !annotation;
  edit.onclick = annotation ? () => {
    const returnFocus = previousFocus;
    openPersonalEditor(annotation, { reading: false, focusInput: true, aiItem: relatedAi });
    personalEditor.returnFocus = returnFocus;
  } : null;
  setFishMarkdown($('explanation'), item.text, !annotation && !bookFootnote && !item.placeholder);
  $('retry-selection-understanding').hidden = true;
  $('retry-selection-understanding').onclick = null;
  const additional = item.explanations?.slice(1) ?? [];
  $('additional-explanations').replaceChildren(...additional.map((entry, index) => {
    const section = document.createElement('section');
    section.className = 'additional-explanation';
    const heading = document.createElement('h3');
    heading.textContent = annotation ? supplementCopyFor(relatedAi || item).title : `另一条解释 ${index + 1}`;
    const body = document.createElement('div');
    body.className = 'explanation';
    setFishMarkdown(body, entry.text);
    section.append(heading, body);
    return section;
  }));
  $('additional-explanations').hidden = !additional.length;
  $('note-footnotes').hidden = true;
  $('note-footnote-texts').replaceChildren();
  $('supplement-actions').hidden = item.origin !== 'manual' || !item.analysisId || !item.supplementKey;
  note.toggleAttribute('aria-busy', Boolean(item.pending));
  $('note-references').hidden = Boolean(annotation);
  if (!annotation) showNoteLinks(active, item, paragraphNotes);
  openNoteFeedback(active.id, item);
  $('note-body').scrollTop = 0;
  note.style.width = width + 'px';
  note.style.left = left + 'px';
  noteGeometry = { height: boundary.height, top, bottom, opposite,
    aboveAnchor: replyAnchor(first), belowAnchor: replyAnchor(last) };
  note.hidden = false;
  placeNote();
  openNoteCfi = markKey;
  openNoteItem = item;
  scheduleToolsHide();
  // Commit the resting position before starting the transition.
  void note.offsetWidth;
  stage.dataset.lift = 'open';
  note.inert = false;
  if (!annotation && !bookFootnote && (!active.spoilerFree || active.id === 'sample')) {
    const sentence = item.sentenceCfi && active.view.resolveCFI(item.sentenceCfi).anchor(doc);
    void showRangeFootnotes(active, sentence || range, noteGeometry);
  }
  focusOpenedNote();
  const details = item.analysisId ? {
    paragraphId: item.paragraphId, analysisId: item.analysisId, noteId: item.id,
  } : undefined;
  if (!annotation) recordActivity('note_opened', active?.id, details);
  return true;
}

async function showRangeFootnotes(session, range, geometry) {
  const index = session.indices.get(range.startContainer.ownerDocument);
  const texts = await readRangeFootnotes(session.book, session.book.sections[index], range);
  if (active !== session || noteGeometry !== geometry || !texts.length) return;
  $('note-footnote-texts').replaceChildren(...texts.map(text => {
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    return paragraph;
  }));
  $('note-footnotes').hidden = false;
  placeNote();
}

function placeNote() {
  if (!noteGeometry) return;
  const { height, top, bottom, opposite, aboveAnchor, belowAnchor } = noteGeometry;
  const body = $('note-body');
  const naturalHeight = note.offsetHeight + body.scrollHeight - body.clientHeight;
  const placement = opposite
    ? sideNotePlacement(height, opposite.anchor, naturalHeight, opposite.side)
    : notePlacement(height, top, bottom, naturalHeight);
  if (opposite) note.style.setProperty('--note-pointer', placement.pointer + 'px');
  else note.style.setProperty('--reply-anchor', (placement.side === 'above' ? aboveAnchor : belowAnchor) + 'px');
  note.dataset.side = placement.side;
  note.style.maxHeight = placement.maxHeight + 'px';
  note.style.top = placement.top + 'px';
}

function showNoteLinks(session, item, paragraphNotes) {
  const details = $('note-references');
  const links = new Map();
  for (const anchor of item.evidence ?? []) {
    if (anchor.cfi !== item.cfi) links.set(anchor.cfi, {
      label: '定位原文 · ' + preview(anchor.quote, 32),
      action: () => visitEvidence(session, anchor.cfi),
    });
  }
  for (const relatedId of item.relatedNoteIds ?? []) {
    const related = paragraphNotes?.find(candidate => candidate.id === relatedId);
    const anchor = related?.primary.find(candidate => links.has(candidate.cfi)) ?? related?.primary[0];
    if (anchor) links.set(anchor.cfi, {
      label: '打开另一条解释 · ' + preview(anchor.quote, 32),
      action: () => visitEvidence(session, anchor.cfi, { ...related, ...anchor, id: related.id }, paragraphNotes),
    });
  }
  $('note-links').replaceChildren(...Array.from(links.values(), ({ label, action }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = () => void action();
    return button;
  }));
  details.open = false;
  details.hidden = !links.size;
}

function renderNoteFeedback(state) {
  if (noteFeedback !== state) return;
  const unavailable = state.busy || !state.saved;
  for (const vote of ['up', 'down']) {
    const button = $('note-' + vote);
    button.disabled = unavailable;
    button.setAttribute('aria-pressed', String(state.saved?.vote === vote));
  }
  $('note-comment-form').hidden = !state.editing;
  $('note-comment').disabled = unavailable;
  $('save-note-comment').disabled = unavailable;
  $('retry-note-feedback').hidden = state.busy || Boolean(state.saved);
  const status = $('note-feedback-status');
  status.textContent = state.status;
  status.hidden = !state.status;
  placeNote();
}

async function loadNoteFeedback(state) {
  state.busy = true;
  state.status = '';
  renderNoteFeedback(state);
  try {
    await noteFeedbackWrites.get(state.key)?.catch(() => {});
    if (noteFeedback !== state) return;
    state.saved = await sendJson(state.path + '/read', 'POST', state.identity, false, AbortSignal.timeout(10_000));
    if (noteFeedback !== state) return;
    state.editing = state.saved.vote === 'down';
    $('note-comment').value = state.saved.comment;
  } catch {
    state.status = '评价读取失败，请重试。';
  } finally {
    state.busy = false;
    renderNoteFeedback(state);
  }
}

function openNoteFeedback(bookId, item) {
  const identity = item.analysisId ? { analysisId: item.analysisId, noteId: item.id } :
    item.pageStart && item.pageEnd ? {
      pageStart: item.pageStart, pageEnd: item.pageEnd, cfi: item.cfi, text: item.text,
    } : null;
  $('note-feedback').hidden = !identity;
  $('note-comment').value = '';
  if (!identity) return;
  const path = '/api/books/' + bookId + '/note-feedback';
  const sourceDoc = item.primary?.[0]?.range?.startContainer?.ownerDocument;
  const contents = active?.view?.renderer?.getContents?.() ?? [];
  const sectionIndex = sourceDoc && active?.indices
    ? active.indices.get(sourceDoc)
    : contents.length === 1 ? contents[0].index : undefined;
  const snapshot = {
    type: bookId === 'sample' ? 'sample-insight' :
      item.origin === 'manual' ? 'manual-understanding' : 'automatic-insight',
    chapterLabel: active?.location?.tocItem?.label?.slice(0, 300) || '',
    ...(Number.isInteger(sectionIndex) && { sectionIndex }),
    cfi: item.sentenceCfi || item.paragraphCfi || item.supplementPassageCfi,
    sourceSentence: item.sourceSentence || item.evidence?.[0]?.quote || '',
    anchorText: item.supplementQuote || item.primary?.[0]?.quote || '',
    answerText: item.text,
    answerVersion: item.analysisId || '',
  };
  const state = { path, identity, snapshot, key: JSON.stringify([bookId, identity]), status: '' };
  noteFeedback = state;
  void loadNoteFeedback(state);
}

async function saveNoteFeedback(vote, comment, { editing = false, savingComment = false, closeAfterSave = false } = {}) {
  const state = noteFeedback;
  if (!state?.saved || state.busy) return;
  const commentField = $('note-comment');
  const restoreFocus = closeAfterSave && document.activeElement === commentField;
  state.busy = true;
  state.editing = editing;
  state.status = '';
  renderNoteFeedback(state);
  const write = sendJson(state.path, 'PUT', {
    ...state.identity,
    ...(state.snapshot && { snapshot: state.snapshot }),
    vote,
    comment,
  }, true, AbortSignal.timeout(10_000));
  noteFeedbackWrites.set(state.key, write);
  try {
    state.saved = await write;
    if (noteFeedback !== state) return;
    commentField.value = state.saved.comment;
    if (vote === 'down') state.status = savingComment ? '批注已保存。' : '评价已保存。';
    if (closeAfterSave) closeNote(true);
  } catch {
    state.status = '保存失败，请重试。';
  } finally {
    state.busy = false;
    noteFeedbackWrites.delete(state.key);
    renderNoteFeedback(state);
    if (restoreFocus && noteFeedback === state && document.activeElement === document.body) {
      commentField.focus({ preventScroll: true });
    }
  }
}

function preview(text, limit) {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? clean.slice(0, limit) + '…' : clean;
}

function leaveEvidence(session) {
  if (!session.evidenceReturn) return;
  clearEvidenceHighlight(session);
  session.evidenceReturn = null;
  $('return-from-evidence').hidden = true;
}

function clearEvidenceHighlight(session) {
  session.evidenceDocument?.defaultView.CSS?.highlights?.delete('evidence');
  session.evidenceDocument = null;
  session.view.deselect();
}

async function visitEvidence(session, cfi, related, paragraphNotes) {
  if (session !== active || session.navigateBusy) return;
  session.navigateBusy = true;
  session.evidenceReturn ??= session.location;
  $('return-from-evidence').hidden = !session.evidenceReturn;
  closeNote();
  try {
    clearEvidenceHighlight(session);
    const resolved = await session.view.goTo(cfi);
    if (session !== active) return;
    const doc = session.view.renderer.getContents().find(content => content.index === resolved?.index)?.doc;
    const range = doc && resolved.anchor(doc);
    if (!range) throw new Error('Evidence range missing');
    if (related) lift(related, range, paragraphNotes);
    else {
      const frame = doc.defaultView;
      if (frame.CSS?.highlights && frame.Highlight) {
        frame.CSS.highlights.set('evidence', new frame.Highlight(range));
        session.evidenceDocument = doc;
      } else doc.getSelection()?.addRange(range);
    }
  } catch {
    if (session === active) setStatus('暂时无法定位相关原文', false, false, true);
  } finally {
    session.navigateBusy = false;
  }
}

async function returnFromEvidence(session) {
  if (!session || session !== active || !session.evidenceReturn || session.navigateBusy) return;
  session.navigateBusy = true;
  closeNote();
  try {
    const destination = session.evidenceReturn.cfi;
    if (!await session.view.goTo(destination)) throw new Error('Reading position missing');
    if (session === active) {
      leaveEvidence(session);
      void saveLocation(session);
    }
  } catch {
    if (session === active) setStatus('暂时无法返回原阅读位置', false, false, true);
  } finally {
    session.navigateBusy = false;
  }
}

function dashedUnderline(rects, { writingMode }) {
  const svg = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
  const group = svg('g');
  group.setAttribute('stroke', 'var(--reading-auto-mark, #4d755d)');
  group.setAttribute('stroke-width', '1.2');
  group.setAttribute('stroke-dasharray', '3 3');
  const vertical = writingMode?.startsWith('vertical');
  for (const rect of rects) {
    if (!rect.width || !rect.height) continue;
    const line = svg('line');
    const [x1, y1, x2, y2] = vertical
      ? [rect.right, rect.top, rect.right, rect.bottom]
      : [rect.left, rect.bottom + 1, rect.right, rect.bottom + 1];
    for (const [key, value] of Object.entries({ x1, y1, x2, y2 })) line.setAttribute(key, value);
    group.append(line);
  }
  return group;
}

function manualUnderline(rects, { writingMode }) {
  const svg = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
  const group = svg('g');
  group.setAttribute('stroke', 'var(--reading-manual-mark, #715b91)');
  group.setAttribute('stroke-width', '1.45');
  group.setAttribute('stroke-dasharray', '7 4');
  const vertical = writingMode?.startsWith('vertical');
  for (const rect of rects) {
    if (!rect.width || !rect.height) continue;
    const line = svg('line');
    const [x1, y1, x2, y2] = vertical
      ? [rect.right - 3, rect.top, rect.right - 3, rect.bottom]
      : [rect.left, rect.bottom + 4, rect.right, rect.bottom + 4];
    for (const [key, value] of Object.entries({ x1, y1, x2, y2 })) line.setAttribute(key, value);
    group.append(line);
  }
  return group;
}

function personalUnderline(rects, { writingMode }) {
  const svg = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
  const group = svg('g');
  group.setAttribute('stroke', 'var(--reading-personal-mark, #976129)');
  group.setAttribute('stroke-width', '1.5');
  const vertical = writingMode?.startsWith('vertical');
  for (const rect of rects) {
    if (!rect.width || !rect.height) continue;
    const line = svg('line');
    const [x1, y1, x2, y2] = vertical
      ? [rect.right, rect.top, rect.right, rect.bottom]
      : [rect.left, rect.bottom, rect.right, rect.bottom];
    for (const [key, value] of Object.entries({ x1, y1, x2, y2 })) line.setAttribute(key, value);
    group.append(line);
  }
  return group;
}

function setToc(open) {
  if (open) openReaderIndex('toc');
  else setToolPanel(null);
}

function toolPanelTrigger(panel) {
  return toolPanels.find(([, target]) => target === panel)?.[0];
}

function setToolPanel(panel) {
  for (const [button, target] of toolPanels) {
    target.hidden = target !== panel;
    button.setAttribute('aria-expanded', String(target === panel));
  }
  if (panel) revealTools();
  else scheduleToolsHide();
}

function scheduleToolsHide() {
  clearTimeout(toolsTimer);
  if (eInk) return;
  if (readerPage.hidden || readerPage.dataset.tools !== 'visible' ||
      pointerAtTop || openNoteCfi || modelSettings.open ||
      toolPanels.some(([, panel]) => !panel.hidden) ||
      readerPage.querySelector('#reader-tools :focus-visible, #prev:focus-visible, #next:focus-visible')) return;
  toolsTimer = setTimeout(() => { delete readerPage.dataset.tools; }, 3000);
}

function revealTools() {
  if (readerPage.hidden) return;
  readerPage.dataset.tools = 'visible';
  scheduleToolsHide();
}

function tapReadingSpace() {
  if (eInk && readerPage.dataset.tools === 'visible') delete readerPage.dataset.tools;
  else revealTools();
}

function isBlankBookClick(doc, x, y) {
  const element = doc.elementFromPoint(x, y);
  if (!element || element.closest('a, button, input, img, svg, video, audio, canvas, ruby')) return false;
  const caret = doc.caretRangeFromPoint?.(x, y);
  const node = caret?.startContainer;
  if (node?.nodeType !== Node.TEXT_NODE) return true;
  const offset = caret.startOffset;
  const range = doc.createRange();
  range.setStart(node, Math.max(0, offset - 1));
  range.setEnd(node, Math.min(node.length, offset + 1));
  return !Array.from(range.getClientRects()).some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
}

function renderToc(items, session) {
  const list = document.createElement('ul');
  for (const entry of items) {
    const li = document.createElement('li');
    if (entry.href) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = entry.label;
      button.onclick = () => navigate(session, () => session.view.goTo(entry.href));
      li.append(button);
    } else li.append(entry.label);
    if (entry.subitems?.length) li.append(renderToc(entry.subitems, session));
    list.append(li);
  }
  return list;
}

function readingColumns(width, fontSize, chatOpen = false, preference = 'auto') {
  if (preference === 'one') return 1;
  // Foliate reserves half the gap at each outer edge as well as a full gutter.
  const gap = .0625;
  const available = Math.min(width * (1 - gap), 1120);
  const lineWidth = available / 2 - available * gap / (1 - gap);
  const compact = chatOpen || preference === 'two';
  const minWidth = compact ? 720 : 1024;
  const charsPerLine = compact ? 16 : 20;
  return width >= minWidth && lineWidth >= fontSize * charsPerLine ? 2 : 1;
}

function applyLayout(session, updateStyles = false) {
  const { view } = session;
  if (!view.renderer || view.isFixedLayout) return;
  if (session.book?.isPDF) {
    if (updateStyles) applyStyles(view);
    return;
  }
  const columns = readingColumns(stage.clientWidth, font,
    readerPage.hasAttribute('data-fish-chat'), columnPreference);
  const columnsChanged = session.columns !== columns;
  if (columnsChanged) {
    session.columns = columns;
    view.renderer.setAttribute('max-column-count', String(columns));
    view.renderer.toggleAttribute('reader-spread', columns === 2);
    view.renderer.setAttribute('reader-page-numbers', '');
  }
  const scrolling = columns === 1 && !eInk && pageTurnMode === 'auto';
  if (scrolling !== (view.renderer.getAttribute('flow') === 'scrolled')) {
    if (scrolling) view.renderer.setAttribute('flow', 'scrolled');
    else view.renderer.removeAttribute('flow');
  }
  const margin = spacing['reader-page-margin'];
  const gap = columns === 2 ? { tight: '4%', standard: '6.25%', loose: '9%' }[margin]
    : { tight: '2.5%', standard: '4%', loose: '8%' }[margin];
  const currentDocument = view.renderer.getContents?.()[0]?.doc;
  const writingMode = currentDocument?.defaultView?.getComputedStyle(currentDocument.body).writingMode;
  const availableInline = writingMode?.startsWith('vertical') ? stage.clientHeight : stage.clientWidth;
  // Foliate uses this value both as the column-width limit and to decide
  // how many columns fit. Half the available inline size permits two pages
  // while allowing their content to follow the resized book window.
  const measure = Math.max(1, Math.floor(availableInline / columns)) + 'px';
  if (view.renderer.getAttribute('max-inline-size') !== measure) view.renderer.setAttribute('max-inline-size', measure);
  if (view.renderer.getAttribute('gap') !== gap) view.renderer.setAttribute('gap', gap);
  const inset = readerSpacing['reader-page-margin'][margin] + 'px';
  if (view.renderer.getAttribute('margin') !== inset) view.renderer.setAttribute('margin', inset);
  if (updateStyles) {
    applyStyles(view);
    if (session.location) view.renderer.render();
  }
}

function applyStyles(view) {
  const theme = getComputedStyle(readerPage);
  const token = name => theme.getPropertyValue(name).trim();
  const cjk = view.language?.isCJK;
  const { scheme, colors: { paper, ink } } = readerPalette();
  const family = selectedReaderFont();
  const fontOverride = family.name
    ? `font-family: ${JSON.stringify(family.name)}, ${token(family.category === 'serif' || family.category === 'kai' ||
      family.category === 'fang' ? '--reader-cjk' : '--reader-latin')} !important;` : '';
  const lineHeight = readerSpacing['reader-line-height'][spacing['reader-line-height']];
  const letterSpacing = readerSpacing['reader-letter-spacing'][spacing['reader-letter-spacing']];
  view.renderer.setStyles?.(`
    :root { color-scheme: ${scheme === 'night' ? 'dark' : 'light'}; line-break: strict; }
    html, body { background: ${paper} !important; }
    body { color: ${ink} !important;
      ${fontOverride}
      font-size: ${font}px !important; line-height: ${cjk ? lineHeight : lineHeight - .2} !important;
      letter-spacing: ${letterSpacing}; }
    body :is(p, li, blockquote) { color: inherit !important; font-size: inherit !important; line-height: inherit !important; letter-spacing: inherit !important; ${fontOverride} }
    ${eInk ? `
      html { scroll-behavior: auto !important; }
      * { animation: none !important; transition: none !important; text-shadow: none !important; }
      body :is(p, li, blockquote, h1, h2, h3, span) { color: #000 !important; }
      ${boldText.checked ? 'body, body :is(p, li, blockquote, span) { font-weight: 700 !important; }' : ''}
      img, video, svg { filter: grayscale(1); }
    ` : ''}
    :is(section[epub\\:type~="chapter"], body[epub\\:type~="chapter"]) > :is(h1, h2):first-child,
    body > :is(h1, h2):first-child { margin-block: 1.6em 1.25em; break-after: avoid; }
    a { color: ${scheme === 'night' ? '#a9d6bd' : token('--green')}; }
    ::highlight(evidence) { background: #f0dfa0; color: #302c23; }
    ::highlight(reading-note) { color: #1c362e; background-color: #d6eadf !important; }
    ${scheme === 'night' ? '::highlight(personal-focus) { background-color: #ecd499 !important; color: #292820; }' : ''}
  `);
}

function rangesOverlap(left, right) {
  if (!left || !right) return false;
  try {
    return left.compareBoundaryPoints(Range.START_TO_END, right) > 0 &&
      right.compareBoundaryPoints(Range.START_TO_END, left) > 0;
  } catch {
    return false;
  }
}

function groupSentenceNotes(notes) {
  const grouped = new Map();
  for (const item of notes) {
    const key = item.sentenceCfi || item.paragraphCfi;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(item);
  }
  return [...grouped.entries()].map(([sentenceCfi, entries]) => {
    const ordered = entries.map((item, index) => ({
      ...item,
      sentenceCfi,
      explanationIndex: item.explanationIndex ?? index,
    })).sort((left, right) => {
      const length = right.primary[0].quote.length - left.primary[0].quote.length;
      return length || left.explanationIndex - right.explanationIndex;
    });
    return {
      ...ordered[0],
      cfi: supplementCfi(ordered[0]),
      sentenceCfi,
      explanations: ordered,
    };
  });
}

function overlapsExistingMark(session, passage, origin = 'auto') {
  return [...session.items.values()].some(item => item.origin === origin &&
    rangesOverlap(item.primary?.[0]?.range, passage.range));
}

async function renderMark(session, item, { redraw = false, isCurrent = () => true } = {}) {
  const passage = item.primary?.[0];
  if (!passage?.visible) return false;
  if (item.supplementKey && session.hiddenSupplements?.has(item.supplementKey)) return false;
  const markKey = supplementMarkKey(item);
  const existing = session.items.has(markKey);
  if (existing && !redraw) return false;
  if (!existing && overlapsExistingMark(session, passage, item.origin || 'auto')) return false;
  try {
    const result = await session.view.addAnnotation({ value: passage.cfi, key: markKey });
    if (result?.rendered === false) return false;
    if (!isCurrent() || session.hiddenSupplements?.has(item.supplementKey)) {
      await session.view.deleteAnnotation({ value: passage.cfi, key: markKey }).catch(() => {});
      return false;
    }
    session.items.set(markKey, { ...item, ...passage, origin: item.origin || 'auto', markKey });
    return !existing;
  } catch {
    return false;
  }
}

function queueMarkWork(session, work) {
  const prior = Promise.all([session.marksClearing, session.marksRendering]);
  const task = prior.then(work);
  session.marksRendering = task.catch(() => {});
  return task;
}

function visibleSupplementMarks(session) {
  const visible = session.location?.range;
  return [...session.items.values()].filter(item => {
    const range = item.primary?.[0]?.range;
    return !range || !visible || overlapsVisible(range, visible);
  });
}

function updateSupplementButton(session) {
  return visibleSupplementMarks(session).length > 0;
}

function renderParagraphNotes(session, index = null, isCurrent = () => true) {
  return queueMarkWork(session, async () => {
    if (!isCurrent()) return 0;
    let applied = 0;
    for (const notes of session.paragraphNotes.values()) {
      const visible = notes.filter(item =>
        !item.supplementKey || !session.hiddenSupplements?.has(item.supplementKey));
      for (const item of groupSentenceNotes(visible)) {
        if (!isCurrent()) return applied;
        const passage = item.primary?.[0];
        if (!passage?.visible) continue;
        if (index !== null) {
          try {
            if (session.view.resolveCFI(passage.cfi).index !== index) continue;
          } catch {
            continue;
          }
        }
        if (await renderMark(session, item, { redraw: index !== null, isCurrent })) applied++;
      }
    }
    if (isCurrent()) updateSupplementButton(session);
    return applied;
  });
}

function clearMarks(session, automaticOnly = false) {
  const items = [];
  for (const [key, item] of session.items) {
    if (automaticOnly && item.origin !== 'auto') continue;
    items.push(item);
    session.items.delete(key);
  }
  const remove = () => Promise.all(items.map(item => {
    const key = item.markKey || supplementMarkKey(item);
    return session.view.deleteAnnotation({ value: item.cfi, key }).catch(console.error);
  }));
  const prior = Promise.all([
    session.marksClearing ?? Promise.resolve(),
    session.marksRendering ?? Promise.resolve(),
  ]);
  const task = prior.then(remove, remove);
  session.marksClearing = task.catch(() => {});
  return task;
}

function analysisDelay(reason) {
  return reason === 'scroll' ? 180 : 0;
}

function relocate(session, detail, generate = true, delay = 180) {
  if (session !== active) return;
  if (detail.reason === 'layout' && !session.layoutAnalysisPending && session.location &&
      detail.cfi === session.location.cfi &&
      detail.fraction === session.location.fraction &&
      detail.size === session.location.size) return;
  closeNote();
  closePersonalMarkMenu();
  clearTimeout(session.timer);
  const version = ++session.version;
  session.guestInsightAbort?.abort();
  clearTimeout(session.guestInsightTimer);
  const previousDoc = session.location?.range?.startContainer?.ownerDocument;
  const currentDoc = detail.range?.startContainer?.ownerDocument;
  if (session.id === 'sample' || !previousDoc || previousDoc !== currentDoc) {
    clearMarks(session);
    session.paragraphNotes?.clear();
    session.prefetchedPages = null;
  }
  session.location = detail;
  if (session.book?.isPDF) syncPdfControls(session);
  const index = currentDoc && session.indices?.get(currentDoc);
  const analysisExcluded = Boolean(session.book?.sections?.[index ?? detail.section?.current]?.excludeFromAnalysis);
  if (analysisExcluded !== Boolean(session.analysisExcluded)) {
    session.analysisExcluded = analysisExcluded;
    renderFishReferences(session);
  }
  session.syncBookmarks?.();
  updateSupplementButton(session);
  session.shouldGenerate = !analysisExcluded && (session.shouldGenerate || generate);
  if (analysisExcluded) setPageLoading(session, false, session.loadingVersion);
  else if (!session.catalogPreview && (!guestReading || session.id === 'sample')) setPageLoading(session, true, version);
  const fraction = Math.min(1, Math.max(0, detail.fraction || 0));
  $('progress').textContent = Math.round(fraction * 100) + '%';
  $('reading-meter').value = fraction;
  $('chapter').textContent = detail.tocItem?.label || '';
  void saveLocation(session);
  const pdfText = session.book?.isPDF && currentDoc?.querySelector('[data-pdf-text]');
  const imageOnly = Boolean(pdfText && !pdfText.textContent.trim());
  if (session.book?.isPDF) {
    $('pdf-text-status').hidden = !imageOnly;
    $('pdf-configure-analysis').hidden = imageOnly || !session.pdfAnalysisNeedsModel;
  }
  setStatus(imageOnly ? '本页没有可提取的文字' : '');
  session.timer = setTimeout(() => {
    if (active !== session || version !== session.version) return;
    const shouldGenerate = session.shouldGenerate;
    session.shouldGenerate = false;
    if (analysisExcluded) return;
    if (imageOnly) {
      setPageLoading(session, false, version);
      if (shouldGenerate && !guestReading) scheduleSentencePrefetch(session, () => active === session && version === session.version);
      return;
    }
    if (guestReading && session.id !== 'sample') {
      if (index != null) {
        if (guestGuide) void markGuestChapter(session, index);
        scheduleGuestInsights(session, version, index, detail.range, shouldGenerate);
      }
    } else if (!session.catalogPreview) void analyze(session, version, !guestReading && shouldGenerate);
  }, delay);
}

function saveLocation(session) {
  if (session.catalogPreview || session.guestGuideReplay) return Promise.resolve();
  const { cfi, fraction } = session.evidenceReturn || session.searchReturn || session.location || {};
  if (!cfi) return Promise.resolve();
  const progress = Math.min(1, Math.max(0, fraction || 0));
  const payload = { location: cfi, progress };
  const existing = progressWrites.get(session.id);
  if (existing) {
    existing.next = payload;
    return existing.promise;
  }
  if (session.savedLocation?.location === cfi && session.savedLocation.progress === progress) return Promise.resolve();
  const state = { next: payload };
  progressWrites.set(session.id, state);
  state.promise = (async () => {
    try {
      while (state.next) {
        const latest = state.next;
        state.next = undefined;
        if (session.savedLocation?.location === latest.location && session.savedLocation.progress === latest.progress) continue;
        try {
          await sendJson(`/api/books/${session.id}/location`, 'PUT', latest, true);
          session.savedLocation = latest;
          if (guestReading) guestProgressError = '';
        } catch {
          // The server may have stored the position before the response was lost.
          session.savedLocation = undefined;
          reportReaderFailure('reading_progress', session);
          if (guestReading) {
            guestProgressError = '本次进度未保存。';
            if (active !== session && !$('shelf').hidden) $('shelf-status').textContent = guestProgressError;
          }
        }
      }
    } finally {
      progressWrites.delete(session.id);
    }
  })();
  return state.promise;
}

function flushReadingProgress() {
  if (!active) return;
  clearTimeout(active.timer);
  void saveLocation(active);
}

async function buildSentenceTargets(session, index, range) {
  if (session.book?.sections?.[index]?.excludeFromAnalysis) return [];
  const extractionStarted = performance.now();
  const doc = range.startContainer.ownerDocument;
  const pdfText = session.book.isPDF && doc.querySelector('[data-pdf-text]');
  if (pdfText) {
    range = doc.createRange();
    range.selectNodeContents(pdfText);
  }
  const rawTargets = pageSentenceTargets(session.view, index, range, {
    spoilerFree: session.spoilerFree,
  });
  return Promise.all(rawTargets.map(async target => {
    const enriched = await withParagraphFootnotes(session.book, session.view, doc, target);
    const preceding = await Promise.all(target.preceding.map(async previous => {
      const wrapped = {
        text: previous.quote,
        anchors: [{ id: 0, cfi: previous.cfi, quote: previous.quote }],
      };
      const value = await withParagraphFootnotes(session.book, session.view, doc, wrapped);
      return {
        cfi: previous.cfi,
        quote: previous.quote,
        ...(value.anchors[0].note && { note: value.anchors[0].note }),
      };
    }));
    return { ...enriched, preceding, readOnly: target.readOnly, extractionMs: performance.now() - extractionStarted };
  }));
}

async function analyze(session, version, generate) {
  if (session.analysisExcluded) return;
  const isCurrent = () => active === session && version === session.version;
  setPageLoading(session, true, version);
  if (session.spoilerSettingsChanged) {
    setStatus(session.spoilerSettingsChanged, false, false, true);
    setPageLoading(session, false, version);
    return;
  }
  try {
    const { range } = session.location || {};
    const index = range && session.indices.get(range.startContainer.ownerDocument);
    if (index == null) {
      if (isCurrent()) setStatus('本页没有可定位的正文');
      return;
    }
    const chapter = session.location?.tocItem?.label?.slice(0, 180);
    if (session.id !== 'sample') {
      const targets = await buildSentenceTargets(session, index, range);
      if (!isCurrent()) return;
      if (!targets.length) {
        setStatus(updateSupplementButton(session) ? '' : session.book.isPDF ? '本页没有可提取的文字' : '本页没有可定位的正文');
        if (generate) scheduleSentencePrefetch(session, isCurrent);
        return;
      }
      await analyzeSentencePage(session, version, targets, chapter, generate);
      return;
    }
    const payload = pageText(session.view, index, range);
    if (!payload) return;
    if (generate) setStatus('正在检查本页…');
    const result = await sendJson(`/api/books/${session.id}/supplements`, 'POST', { ...payload, generate, chapter });
    if (!isCurrent()) return;
    for (const item of result.items) {
      if (!isCurrent()) return;
      const candidate = payload.candidates.find(x => x.cfi === item.cfi && x.quote === item.quote);
      if (!candidate) continue;
      const value = withSupplementIdentity({
        ...item,
        pageStart: payload.start,
        pageEnd: payload.end,
      });
      session.items.set(value.markKey, value);
      await session.view.addAnnotation({ value: item.cfi, key: value.markKey });
    }
    if (!isCurrent()) return;
    setStatus(result.state === 'unconfigured' ? '尚未配置模型' :
      session.items.size ? '' : supplementCopy.auto.empty,
      false, result.state === 'unconfigured');
  } catch {
    if (isCurrent()) {
      reportReaderFailure('companion_failure', session);
    }
  } finally {
    setPageLoading(session, false, version);
  }
}

function requestSentencePage(session, targets, chapter, generate, refresh = false,
  { traceClient = true, signal, onBatch } = {}) {
  if (session.book?.isPDF && targets.length) {
    const index = session.view.resolveCFI(targets[0].cfi).index;
    chapter = session.book.pageList[index]?.label;
  }
  if (session.book?.isPDF && targets.length > 100) {
    return (async () => {
      const result = { state: 'ready', sentences: [] };
      for (let offset = 0; offset < targets.length; offset += 100) {
        if (signal?.aborted) throw signal.reason;
        const batch = await requestSentencePage(session, targets.slice(offset, offset + 100),
          chapter, generate, refresh, { traceClient, signal, onBatch });
        result.sentences.push(...batch.sentences);
        if (batch.state !== 'ready') result.state = batch.state;
      }
      return result;
    })();
  }
  return sendJson(`/api/books/${session.id}/sentence-supplements`, 'POST', {
    targets: targets.map(target => ({
      id: target.id,
      cfi: target.cfi,
      text: target.text,
      anchors: target.anchors,
      paragraphCfi: target.paragraphCfi,
      preceding: target.preceding,
      readOnly: target.readOnly,
    })),
    chapter,
    generate,
    refresh,
    spoilerFree: session.spoilerFree,
    traceClient,
    strategy: { name: 'page-sentence-coverage', version: 1 },
  }, false, signal, onBatch);
}

function guestModelAvailableFor(session, model = readGuestModel()) {
  if (mobileInstall) return model.source === 'personal' && Boolean(model.key);
  return session.id !== 'sample' && (model.source === 'personal' ||
    (session.id === publicConfig.bookId && Boolean(publicConfig.generationUrl)));
}

function guestModelUnavailableText(session) {
  if (mobileInstall) return '请在「我的 → 外观与伴读 → AI 与伴读」配置自己的模型和 API Key。';
  return session.id !== 'sample' && session.id !== publicConfig.bookId
    ? '这本书可使用个人 API Key 进行 AI 伴读。' : '在线 AI 暂不可用，可以继续阅读。';
}

function scheduleGuestInsights(session, version, index, range, shouldGenerate) {
  const prefs = readGuestModel();
  if (guestGuide?.step || session.catalogPreview) return;
  const controller = new AbortController();
  session.guestInsightAbort = controller;
  const signal = controller.signal;
  const isCurrent = () => session === active && version === session.version && !signal.aborted;
  const generate = shouldGenerate && (mobileInstall || !session.record.guestImportedBook) && prefs.automatic && guestModelAvailableFor(session, prefs);
  const chapter = session.view.getTOCItem(index, range)?.label?.slice(0, 180);
  const processRange = async (visible, requestGeneration) => {
    const targets = pageSentenceTargets(session.view, index, visible, { spoilerFree: session.spoilerFree });
    if (!targets.length) return;
    const byId = new Map(targets.map(target => [target.id, target]));
    const apply = async sentences => {
      for (const analysis of sentences) {
        if (!isCurrent()) return;
        const target = byId.get(analysis.id);
        if (target && analysis.covered) await applySentenceAnalysis(session, target, analysis, isCurrent);
      }
    };
    const { sentences } = await requestSentencePage(session, targets, chapter, requestGeneration, false,
      { traceClient: false, signal, onBatch: requestGeneration ? apply : undefined });
    if (!requestGeneration) await apply(sentences);
  };
  const generatePages = async () => {
    const nearby = session.view.renderer.getNearbyVisibleRanges?.(prefs) ?? [];
    for (const visible of [range, ...nearby]) {
      if (!isCurrent()) return;
      if (visible !== range) await processRange(visible, false);
      if (!isCurrent()) return;
      await processRange(visible, true);
    }
  };
  const reportFailure = error => {
    if (isCurrent() && error.status !== 409) reportReaderFailure('companion_failure', session);
  };
  void processRange(range, false).then(() => {
    if (generate && isCurrent()) {
      session.guestInsightTimer = setTimeout(() => void generatePages().catch(reportFailure), 650);
    }
  }).catch(reportFailure);
}

async function prefetchAdjacentPdfPages(session, index, isCurrent) {
  // Local prefetch follows source-page boundaries even in reflow mode.
  const state = session.pdfPrefetched ??= new Set();
  for (const page of [index + 1, index - 1]) {
    const section = session.book.sections[page];
    if (!isCurrent()) return;
    if (!section || state.has(page)) continue;
    state.add(page);
    try {
      const doc = await section.createDocument();
      if (!isCurrent()) { state.delete(page); return; }
      const range = doc.createRange();
      range.selectNodeContents(doc.body);
      const targets = await buildSentenceTargets(session, page, range);
      if (!isCurrent()) { state.delete(page); return; }
      if (!targets.length) continue;
      const options = { traceClient: false };
      const cached = await requestSentencePage(session, targets, undefined, false, false, options);
      if (!isCurrent()) { state.delete(page); return; }
      const missing = writableSentenceMisses(cached, new Map(targets.map(target => [target.id, target])));
      if (!missing.length) {
        if (cached.state === 'unconfigured') state.delete(page);
        continue;
      }
      const result = await requestSentencePage(session, missing, undefined, true, false, options);
      if (!result.sentences.every(analysis => analysis.covered)) state.delete(page);
    } catch {
      state.delete(page);
    }
  }
}

function prefetchSurroundingSentencePages(session) {
  const renderer = session.view.renderer;
  const current = renderer.getContents?.()[0];
  if (!current?.doc || current.doc !== session.location?.range?.startContainer?.ownerDocument) return;
  const ranges = renderer.getSurroundingVisibleRanges?.();
  if (!ranges) return;
  const state = session.prefetchedPages ??= { done: new Set(), tasks: new Map() };
  const isCurrent = () => active === session && session.prefetchedPages === state &&
    session.location?.range?.startContainer?.ownerDocument === current.doc;
  for (const range of [ranges.previous, ranges.next]) {
    if (!range) continue;
    let key;
    try {
      key = `${current.index}:${session.view.getCFI(current.index, range)}`;
    } catch {
      continue;
    }
    if (state.done.has(key) || state.tasks.has(key)) continue;
    const task = (async () => {
      const targets = await buildSentenceTargets(session, current.index, range);
      if (!isCurrent() || !targets.length) return;
      const chapter = session.view.getTOCItem(current.index, range)?.label?.slice(0, 180);
      const byId = new Map(targets.map(target => [target.id, target]));
      const apply = async result => {
        for (const analysis of result.sentences) {
          if (!isCurrent()) return;
          const target = byId.get(analysis.id);
          if (target && analysis.covered) {
            await applySentenceAnalysis(session, target, analysis, isCurrent, 'auto', target.cfi, { prefetch: true });
          }
        }
        if (isCurrent()) updateSupplementButton(session);
      };
      const options = { traceClient: false };
      const cached = await requestSentencePage(session, targets, chapter, false, false, options);
      await apply(cached);
      if (!isCurrent()) return;
      const missing = writableSentenceMisses(cached, byId);
      if (!missing.length) {
        state.done.add(key);
        return;
      }
      const generated = await requestSentencePage(session, missing, chapter, true, false, options);
      await apply(generated);
      if (isCurrent() && generated.sentences.every(analysis => analysis.covered)) state.done.add(key);
    })().catch(error => {
      console.error('Could not prefetch the adjacent page', error);
    }).finally(() => state.tasks.delete(key));
    state.tasks.set(key, task);
  }
}

function scheduleSentencePrefetch(session, isCurrent) {
  requestAnimationFrame(() => setTimeout(() => {
    if (!isCurrent()) return;
    if (session.book?.isPDF) {
      const index = session.location?.section?.current;
      if (Number.isInteger(index)) void prefetchAdjacentPdfPages(session, index, isCurrent);
    } else prefetchSurroundingSentencePages(session);
  }, 0));
}

function writableSentenceMisses(result, byId) {
  return result.sentences
    .filter(analysis => analysis.state === 'idle' && !analysis.covered)
    .map(analysis => byId.get(analysis.id))
    .filter(target => target && !target.readOnly);
}

function applySentenceAnalysis(session, target, analysis, isCurrent, origin = 'auto', storageKey = target.cfi,
  { prefetch = false } = {}) {
  return queueMarkWork(session, async () => {
    if (!isCurrent() || (prefetch && session.paragraphNotes.has(storageKey))) return 0;
    return updateSentenceMark(session, target, analysis, isCurrent, origin, storageKey);
  });
}

function sentenceSupplementNotes(session, target, analysis, origin, storageKey) {
  const notes = [];
  for (const item of analysis.items ?? []) {
    const passage = target.anchors[0] && locatePassage(session.view, target.anchors[0], {
      anchorId: 0,
      start: item.passage?.start,
      end: item.passage?.end,
      quote: item.passage?.quote,
    });
    if (!passage || (origin !== 'auto' && !passage.visible)) continue;
    notes.push(withSupplementIdentity({
      id: item.id,
      text: item.explanation,
      sourceSentence: target.text,
      paragraphCfi: target.cfi,
      paragraphNotesKey: storageKey,
      sentenceCfi: target.cfi,
      paragraphId: analysis.paragraphId,
      analysisId: analysis.analysisId,
      supplementKey: item.supplementKey,
      supplementPassageCfi: item.supplementPassageCfi ?? item.passage?.cfi,
      supplementQuote: item.passage?.quote,
      primary: [{ ...passage, visible: true }],
      evidence: (item.evidence ?? []).map(evidence => ({
        cfi: evidence.cfi,
        quote: evidence.quote,
      })),
      relatedNoteIds: item.relatedNoteIds ?? [],
      explanationIndex: notes.length,
    }, origin));
  }
  return notes;
}

async function updateSentenceMark(session, target, analysis, isCurrent, origin, storageKey) {
  const notes = sentenceSupplementNotes(session, target, analysis, origin, storageKey);
  const previous = session.paragraphNotes.get(storageKey) ?? [];
  const isShown = item => !session.hiddenSupplements?.has(item.supplementKey);
  // A cache response omits hidden items. Retain local copies for undo at this revision.
  for (const item of previous) {
    if (item.analysisId === analysis.analysisId && !isShown(item) &&
        !notes.some(note => note.id === item.id)) notes.push(item);
  }
  const visible = notes.filter(isShown);
  const [group] = groupSentenceNotes(visible);
  const currentNotes = previous.filter(isShown);
  if (origin === 'auto' && group && session.items.has(supplementMarkKey(group)) &&
      currentNotes.length === visible.length && currentNotes.every((item, index) =>
        item.analysisId === visible[index].analysisId && item.id === visible[index].id &&
        supplementMarkKey(item) === supplementMarkKey(visible[index]))) return 1;

  for (const [key, existing] of session.items) {
    if (existing.sentenceCfi !== target.cfi || existing.origin !== origin) continue;
    session.items.delete(key);
    await session.view.deleteAnnotation({ value: existing.cfi, key });
    if (!isCurrent()) return 0;
  }
  session.paragraphNotes.set(storageKey, notes);
  if (!group) return 0;
  const applied = await renderMark(session, group, { redraw: true, isCurrent });
  return applied ? 1 : 0;
}

async function enrichSelectionTarget(session, target) {
  let doc = target.range?.startContainer?.ownerDocument;
  if (!doc && target.anchors[0]) {
    const resolved = session.view.resolveCFI(target.anchors[0].cfi);
    doc = session.view.renderer.getContents().find(content => content.index === resolved.index)?.doc;
  }
  const enriched = await withParagraphFootnotes(session.book, session.view, doc, target);
  const preceding = await Promise.all((target.preceding ?? []).map(async previous => {
    const wrapped = {
      text: previous.quote,
      anchors: [{ id: 0, cfi: previous.cfi, quote: previous.quote }],
    };
    const value = await withParagraphFootnotes(session.book, session.view, doc, wrapped);
    return {
      cfi: previous.cfi,
      quote: previous.quote,
      ...(value.anchors[0]?.note && { note: value.anchors[0].note }),
    };
  }));
  return { ...enriched, preceding };
}

function manualTargetFromSupplement(session, supplement) {
  const resolved = session.view.resolveCFI(supplement.rangeCfi);
  const doc = session.view.renderer.getContents().find(content => content.index === resolved.index)?.doc;
  const range = doc && resolved.anchor(doc);
  if (!range) return null;
  return selectionAnalysisTarget(session.view, resolved.index, range, {
    spoilerFree: session.spoilerFree,
    rangeCfi: supplement.rangeCfi,
  });
}

function manualPendingItem(selection, text = '正在理解这段文字…', pending = true) {
  return {
    id: 'manual-pending',
    text,
    cfi: selection.rangeCfi,
    origin: 'manual',
    markKey: `manual-pending:${selection.rangeCfi}`,
    placeholder: true,
    pending,
    primary: [{
      cfi: selection.rangeCfi,
      quote: selection.quote,
      visible: true,
      range: selection.range,
    }],
  };
}

async function applyManualSupplement(session, supplement, isCurrent) {
  const target = manualTargetFromSupplement(session, supplement);
  if (!target) return 0;
  const analysis = {
    cfi: target.cfi,
    paragraphId: supplement.paragraphId,
    analysisId: supplement.analysisId,
    items: supplement.items ?? [],
  };
  return applySentenceAnalysis(
    session,
    target,
    analysis,
    isCurrent,
    'manual',
    `manual:${target.cfi}`,
  );
}

async function loadManualSupplements(session, index, isCurrent = () => true) {
  let state = session.manualSections?.get(index);
  if (!state) {
    state = {
      promise: api(`/api/books/${session.id}/manual-supplements?sectionIndex=${index}`),
    };
    session.manualSections?.set(index, state);
  }
  try {
    const result = await state.promise;
    if (!isCurrent()) return [];
    const supplements = result.selections ?? [];
    for (const supplement of supplements) {
      if (!isCurrent()) return [];
      await applyManualSupplement(session, supplement, isCurrent);
    }
    if (isCurrent()) updateSupplementButton(session);
    return supplements;
  } catch (error) {
    session.manualSections?.delete(index);
    throw error;
  }
}

async function understandSelection(selection = personalSelection) {
  const session = active;
  if (!selection || !session || session.manualPending || session.book?.sections?.[selection.index]?.excludeFromAnalysis) return;
  const inChat = fishDisplayMode === 'chat';
  const button = $('understand-selection');
  let version = session.version;
  const hasSelectionDocument = () => session.view.renderer.getContents().some(({ doc }) => doc === selection.doc);
  const isCurrent = () => active === session && session.manualPending &&
    (inChat || (!session.analysisExcluded && version === session.version));
  const canMark = () => isCurrent() && (!inChat || hasSelectionDocument());
  let pendingRow;
  const showFailure = message => {
    const retrySelection = row => {
      if (active !== session || session.manualPending) return;
      if (!hasSelectionDocument() || session.analysisExcluded) {
        setStatus('请回到原文并重新选择这段文字。', false, false, true);
        return;
      }
      row?.message.remove();
      void understandSelection(selection);
    };
    if (pendingRow) {
      const row = pendingRow;
      pendingRow = undefined;
      row.content.textContent = message;
      row.message.classList.remove('fish-pending');
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'fish-retry';
      retry.textContent = '重试';
      retry.onclick = () => retrySelection(row);
      row.bubble.append(retry);
    } else if (lift(manualPendingItem(selection, message, false), selection.range, undefined, undefined, { replace: true })) {
      const retry = $('retry-selection-understanding');
      retry.hidden = false;
      retry.onclick = () => retrySelection();
      placeNote();
    }
    reportReaderFailure('selection_failure', session);
  };
  session.manualPending = true;
  button.disabled = true;
  button.dataset.state = 'loading';
  button.setAttribute('aria-label', 'AI 理解中');
  try {
    if (!await ensureReaderProfileForGeneration() || active !== session || session.analysisExcluded) return;
    version = session.version;
    if (!canMark()) return;
    const target = selectionAnalysisTarget(session.view, selection.index, selection.range, {
      spoilerFree: session.spoilerFree,
      rangeCfi: selection.rangeCfi,
    });
    if (!target) {
      setStatus('这段选区暂时无法定位。', true);
      return;
    }
    if (inChat) {
      closeNote();
      openFishChat(session);
      pendingRow = fishTextBubble('', false);
      pendingRow.content.textContent = '正在理解这段文字…';
      pendingRow.message.classList.add('fish-pending');
      showLatestFishMessage();
    } else {
      lift(manualPendingItem(selection), selection.range, undefined, undefined, { replace: true });
    }
    setStatus('正在理解选中的文字…');
    clearPersonalSelection();
    const enriched = await enrichSelectionTarget(session, target);
    if (!canMark()) return;
    const result = await sendJson(`/api/books/${session.id}/manual-supplements`, 'POST', {
      selection: {
        rangeCfi: selection.rangeCfi,
        sectionIndex: selection.index,
        chapterLabel: selection.chapterLabel || '',
        quote: selection.quote,
        paragraphCfi: enriched.paragraphCfi,
      },
      target: {
        id: enriched.id,
        cfi: enriched.cfi,
        text: enriched.text,
        anchors: enriched.anchors,
        paragraphCfi: enriched.paragraphCfi,
        preceding: enriched.preceding,
        readOnly: false,
      },
      contextText: enriched.contextText || [
        ...enriched.preceding.map(item => item.quote),
        enriched.text,
      ].join(' '),
      chapter: selection.chapterLabel?.slice(0, 180) || '',
      generate: true,
      refresh: false,
      spoilerFree: session.spoilerFree,
      traceClient: true,
    });
    if (!isCurrent()) return;
    const supplement = result.selection ?? result.supplement ?? result;
    if (result.state === 'unconfigured' || supplement.state === 'unconfigured') {
      showFailure('尚未配置模型，请先在模型设置中完成配置。');
      return;
    }
    if (result.state === 'failed' || supplement.state === 'failed') {
      showFailure(result.message || '这段文字的 AI 理解生成失败，请重试。');
      return;
    }
    const items = supplement.items ?? [];
    for (const item of items) session.hiddenSupplements.delete(item.supplementKey);
    if (supplementUndo?.bookId === session.id &&
        items.some(item => item.supplementKey === supplementUndo.item.supplementKey)) clearUndoPrompts();
    const storageKey = `manual:${enriched.cfi}`;
    const analysis = {
      cfi: enriched.cfi,
      paragraphId: supplement.paragraphId,
      analysisId: supplement.analysisId,
      items,
    };
    const applied = canMark() && await applySentenceAnalysis(
      session,
      enriched,
      analysis,
      canMark,
      'manual',
      storageKey,
    );
    if (!isCurrent()) return;
    if (canMark()) updateSupplementButton(session);
    const cache = session.manualSections?.get(selection.index);
    if (cache?.promise) {
      const existing = await cache.promise.catch(() => ({ selections: [] }));
      if (!isCurrent()) return;
      const supplements = existing.selections ?? [];
      const index = supplements.findIndex(item => item.rangeCfi === selection.rangeCfi);
      const current = {
        ...supplement,
        rangeCfi: selection.rangeCfi,
        sectionIndex: selection.index,
        chapterLabel: selection.chapterLabel || '',
      };
      if (index >= 0) supplements[index] = current;
      else supplements.push(current);
      session.manualSections.set(selection.index, { promise: Promise.resolve({ selections: supplements }) });
    }
    const notes = applied ? session.paragraphNotes.get(storageKey) ?? []
      : inChat ? sentenceSupplementNotes(session, enriched, analysis, 'manual', storageKey) : [];
    if (notes.length) {
      const [group] = groupSentenceNotes(notes);
      if (inChat) {
        pendingRow?.message.remove();
        pendingRow = undefined;
        showFishMessage(session, group, group.primary[0].range, { reveal: !$('fish-chat').hidden });
      } else {
        const range = group.primary[0].range;
        lift(group, range, notes, undefined, { replace: true });
        archiveFishExplanation(session, group, range);
      }
      setStatus(supplement.restored ? 'AI 理解已恢复' : 'AI 理解已生成');
    } else {
      showFailure('这次没有生成可用的解释，请重试。');
    }
  } catch (error) {
    if (isCurrent()) {
      const message = error.message || 'AI 理解失败，请重新选择后重试。';
      showFailure(message);
    }
  } finally {
    pendingRow?.message.remove();
    session.manualPending = false;
    if (!active?.manualPending) {
      button.disabled = false;
      delete button.dataset.state;
      button.setAttribute('aria-label', 'AI 理解');
    }
  }
}

async function analyzeSentencePage(session, version, targets, chapter, generate, refreshScope = null) {
  const isCurrent = () => active === session && session.version === version;
  const wholePage = refreshScope === 'page';
  if (generate || wholePage) setStatus(wholePage ? '正在重新生成本页会意…' : '正在生成本页会意…');
  const byId = new Map(targets.map(target => [target.id, target]));
  let applied = 0;
  async function applyResult(request, started) {
    const result = await request;
    const traceIds = new Set(result.sentences.map(analysis => analysis.traceId).filter(Boolean));
    if (!isCurrent()) {
      for (const traceId of traceIds) {
        void sendJson('/api/ai-traces/' + traceId + '/client-events', 'POST', {
          status: 'stale',
          durationMs: performance.now() - started,
        }).catch(() => {});
      }
      return null;
    }
    let resultApplied = 0;
    for (const analysis of result.sentences) {
      if (analysis.state === 'failed' || analysis.state === 'idle' || analysis.state === 'unconfigured') continue;
      const target = byId.get(analysis.id);
      if (!target) continue;
      resultApplied += await applySentenceAnalysis(session, target, analysis, isCurrent);
      if (!isCurrent()) return null;
    }
    for (const traceId of traceIds) {
      void sendJson('/api/ai-traces/' + traceId + '/client-events', 'POST', {
        status: result.state === 'failed' ? 'failed' : resultApplied ? 'applied' : 'skipped',
        durationMs: performance.now() - started,
      }).catch(() => {});
    }
    applied += resultApplied;
    updateSupplementButton(session);
    return result;
  }
  try {
    const started = performance.now();
    let result = await applyResult(
      requestSentencePage(session, targets, chapter, wholePage, wholePage),
      started,
    );
    if (!result) return;
    if (generate && !wholePage) {
      const missing = writableSentenceMisses(result, byId);
      const generationStarted = performance.now();
      const generation = missing.length && requestSentencePage(session, missing, chapter, true);
      if (!session.book?.isPDF) scheduleSentencePrefetch(session, isCurrent);
      if (generation) {
        result = await applyResult(generation, generationStarted);
        if (!result) return;
      } else if (result.state === 'idle' && result.sentences.every(analysis =>
        analysis.state !== 'idle' || byId.get(analysis.id)?.readOnly)) {
        result = { ...result, state: 'ready' };
      }
    }
    if (session.book?.isPDF && generate && result.state === 'ready') scheduleSentencePrefetch(session, isCurrent);
    if (result.state === 'unconfigured') setStatus('尚未配置模型', false, true);
    else if (result.state === 'failed') {
      reportReaderFailure('companion_failure', session);
    } else if (result.state === 'idle') {
      setStatus(generate ? '本页有句子正在等待分析' : applied ? '' : '本页尚无可用的解读');
    } else if (wholePage) {
      setStatus(applied ? supplementCopy.auto.updated : supplementCopy.auto.empty);
    } else {
      setStatus(updateSupplementButton(session) ? '' : supplementCopy.auto.empty);
    }
  } catch (error) {
    if (isCurrent()) {
      if (error.status === 409) {
        session.spoilerSettingsChanged = error.message;
        session.prefetchedPages = null;
        clearMarks(session);
        session.paragraphNotes.clear();
        setStatus(error.message, false, false, true);
        return;
      }
      reportReaderFailure('companion_failure', session);
    }
  }
}

async function applyParagraphNotes(session, paragraph, analysis, isCurrent) {
  const { cfi, anchors } = paragraph;
  const anchorsById = new Map(anchors.map(anchor => [anchor.id, anchor]));
  const items = [];
  for (const item of analysis.items) {
    const anchor = anchorsById.get(item.passage?.anchorId);
    const passage = anchor && locatePassage(session.view, anchor, item.passage);
    if (!passage) continue;
    items.push(withSupplementIdentity({
      id: item.id,
      text: item.explanation,
      sourceSentence: paragraph.text,
      paragraphCfi: cfi,
      sentenceCfi: passage.sentenceCfi,
      paragraphId: analysis.paragraphId,
      analysisId: analysis.analysisId,
      supplementKey: item.supplementKey,
      supplementPassageCfi: item.supplementPassageCfi ?? item.passage?.cfi,
      supplementQuote: item.passage?.quote,
      primary: [passage],
      evidence: item.evidenceAnchorIds.map(id => anchorsById.get(id)).filter(Boolean),
      relatedNoteIds: item.relatedNoteIds,
    }));
  }
  await session.marksClearing;
  if (!isCurrent()) return;
  for (const [key, item] of session.items) {
    if (item.paragraphCfi !== cfi) continue;
    session.items.delete(key);
    await session.view.deleteAnnotation({ value: item.cfi, key });
    if (!isCurrent()) return;
  }
  session.paragraphNotes.set(cfi, items);
  return renderParagraphNotes(session, null, isCurrent);
}

function requestParagraphBatch(session, batch, chapter, generate, refresh = false) {
  return sendJson(`/api/books/${session.id}/paragraph-supplements`, 'POST', {
    paragraphs: batch.map(({ cfi, text, anchors, extractionMs, window }) => ({
      cfi, text, anchors, extractionMs, window,
      targetAnchorIds: (session.spoilerFree && !window ? anchors.slice(-1) : anchors)
        .map(anchor => anchor.id),
    })),
    strategy: {
      name: batch.some(paragraph => paragraph.window) ? 'forward-reading-window' :
        session.spoilerFree ? 'spoiler-safe-sentence' : 'visible-paragraph',
      version: 1,
    },
    chapter, traceClient: true, spoilerFree: session.spoilerFree, generate, refresh,
  });
}

async function analyzeParagraphs(session, version, paragraphs, chapter, generate, refreshScope = null) {
  const isCurrent = () => active === session && version === session.version;
  const unit = session.spoilerFree ? '句子' : '段落';
  const wholePage = refreshScope === 'page';
  if (generate) setStatus(wholePage ? '正在重新生成本页会意…' :
    refreshScope ? `正在重新分析这个${unit}…` : `正在分析${unit}…`);
  const states = new Set();
  let failure;
  const report = (analysis, status, started) => {
    if (analysis.traceId) void sendJson('/api/ai-traces/' + analysis.traceId + '/client-events', 'POST', {
      status, ...(started === undefined ? {} : { durationMs: performance.now() - started }),
    }).catch(() => {});
  };
  const applyBatch = async (batch, result) => {
    states.add(result.state);
    for (const [index, analysis] of result.paragraphs.entries()) {
      if (!isCurrent()) {
        report(analysis, 'stale');
        continue;
      }
      const paragraph = batch.find(candidate => candidate.cfi === analysis.cfi);
      if (!paragraph) {
        report(analysis, 'failed');
        continue;
      }
      states.add(analysis.state);
      if (analysis.state === 'failed') failure ??= analysis.message;
      if (analysis.state === 'ready' || analysis.state === 'insufficient' ||
          analysis.state === 'failed' && analysis.items.length) {
        const started = performance.now();
        try {
          const applied = await applyParagraphNotes(session, paragraph, analysis, isCurrent);
          report(analysis, !isCurrent() ? 'stale' : applied ? 'applied' : 'skipped', started);
        } catch (error) {
          report(analysis, isCurrent() ? 'failed' : 'stale', started);
          for (const remaining of result.paragraphs.slice(index + 1)) report(remaining, isCurrent() ? 'failed' : 'stale');
          throw error;
        }
      } else report(analysis, 'skipped');
    }
    if (!isCurrent()) return [];
    updateSupplementButton(session);
    return result.paragraphs;
  };
  const analyzeBatches = async (candidates, shouldGenerate) => {
    const analyses = [];
    for (let offset = 0; offset < candidates.length && isCurrent(); offset += 4) {
      const batch = candidates.slice(offset, offset + 4);
      const result = await requestParagraphBatch(session, batch, chapter, shouldGenerate, Boolean(refreshScope));
      analyses.push(...await applyBatch(batch, result));
      if (shouldGenerate && states.has('unconfigured')) break;
    }
    return analyses;
  };
  try {
    if (generate && !refreshScope) {
      // Cached notes should be visible even when another paragraph needs a slow model call.
      const cached = await analyzeBatches(paragraphs, false);
      const missing = cached
        .filter(analysis => analysis.state === 'idle')
        .map(analysis => paragraphs.find(paragraph => paragraph.cfi === analysis.cfi))
        .filter(Boolean);
      if (missing.length && isCurrent()) {
        // The cache-only pass reports idle for misses; generation decides the final state.
        states.delete('idle');
        await analyzeBatches(missing, true);
      }
    } else {
      await analyzeBatches(paragraphs, generate);
    }
  } catch (error) {
    if (error.status === 409 && isCurrent()) {
      session.spoilerSettingsChanged = error.message;
      closeNote();
      session.prefetchedPages = null;
      clearMarks(session);
      session.paragraphNotes.clear();
      setStatus(error.message, false, false, true);
      return;
    }
    states.add('failed');
    failure = error.message;
  } finally {
    if (isCurrent() && !session.spoilerSettingsChanged) {
      const hasNotes = updateSupplementButton(session);
      if (states.has('unconfigured')) setStatus('尚未配置模型', false, true);
      else if (states.has('failed')) {
        setStatus(failure || `部分${unit}的会意暂不可用`, true);
      } else if (states.has('idle')) {
        setStatus(`本页有${unit}正在等待分析`);
      } else if (wholePage) {
        setStatus(hasNotes ? supplementCopy.auto.updated : supplementCopy.auto.empty);
      } else if (refreshScope) {
        setStatus(session.paragraphNotes.get(paragraphs[0].cfi)?.length ? `${unit}已更新` :
          states.has('insufficient') ? `暂未找到值得解读的内容` : `这个${unit}，暂无会意`);
      }
      else setStatus(hasNotes ? '' : supplementCopy.auto.empty);
    }
  }
}

async function refreshReading(session, paragraphs, scope) {
  if (!session || session.analysisExcluded || (scope === 'paragraph' && !paragraphs?.length)) return;
  if (!await ensureReaderProfileForGeneration() || active !== session || session.analysisExcluded) return;
  closeNote();
  const chapter = session.location?.tocItem?.label?.slice(0, 180);
  const version = session.version;
  setPageLoading(session, true, version);
  try {
    if (scope === 'page' || scope === 'missing') {
      const { range } = session.location || {};
      const index = range && session.indices.get(range.startContainer.ownerDocument);
      if (index == null) {
        setStatus('本页没有可定位的正文', true);
        return;
      }
      setStatus('正在准备本页…');
      const targets = await buildSentenceTargets(session, index, range);
      if (active !== session || version !== session.version) return;
      if (!targets.length) {
        setStatus('本页没有可定位的正文', true);
        return;
      }
      await analyzeSentencePage(session, version, targets, chapter, true, scope);
      return;
    }
    const doc = session.location?.range?.startContainer.ownerDocument;
    setStatus(session.spoilerFree ? '正在分析句子…' : '正在分析段落…');
    const enriched = await Promise.all(paragraphs.map(paragraph =>
      withParagraphFootnotes(session.book, session.view, doc, paragraph)));
    if (active !== session || version !== session.version) return;
    await analyzeParagraphs(session, version, enriched, chapter, true, scope);
  } catch (error) {
    if (active === session && version === session.version) {
      setStatus(error.message || '本页分析准备失败，请重试。', true);
    }
  } finally {
    setPageLoading(session, false, version);
  }
}

function dispose() {
  const session = active;
  if (!session) return;
  closePersonalMarkMenu();
  $('reader-ai-setup').hidden = true;
  active = undefined;
  session.loadingVersion = undefined;
  syncFishButtonState();
  if (session.fishMessages) {
    session.fishRequest?.abort();
    $('fish-input').value = '';
    $('fish-send').disabled = true;
    closeFishChat();
    $('fish-messages').replaceChildren();
    $('fish-new-messages').hidden = true;
    renderFishReferences();
  }
  clearTimeout(session.timer);
  clearTimeout(session.guestInsightTimer);
  session.guestInsightAbort?.abort();
  const saved = saveLocation(session);
  readerSearch.reset();
  try { session.view.close(); }
  catch (error) { console.error('Could not close the book renderer', error); }
  finally {
    session.view.remove();
    session.book.destroy();
  }
  return saved;
}

let shelfBookActions;

async function removeShelfBook(book) {
  try {
    return await api(`/api/books/${encodeURIComponent(book.id)}`, {
      method: 'DELETE',
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    if (error.status === 404) {
      try {
        const books = await api('/api/books', { signal: AbortSignal.timeout(5_000) });
        if (!books.some(item => item.id === book.id)) {
          return { deleted: { id: book.id, title: book.title, bookSource: book.bookSource } };
        }
        throw Object.assign(new Error('书架状态已变化，请刷新后重试。'), { status: 409 });
      } catch (refreshError) {
        if (refreshError.status === 409) throw refreshError;
      }
    }
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      try {
        const books = await api('/api/books', { signal: AbortSignal.timeout(5_000) });
        if (!books.some(item => item.id === book.id)) {
          return { deleted: { id: book.id, title: book.title, bookSource: book.bookSource } };
        }
      } catch {}
    }
    throw error;
  }
}

async function shelfBookRemoved(book, result) {
  const source = result?.deleted?.bookSource || book.bookSource;
  const action = bookRemovalActionLabel({ bookSource: source });
  shelfBooks = shelfBooks.filter(item => item.id !== book.id);
  renderShelf();
  await shelfCovers.remove(book.id);
  const status = $('shelf-status');
  status.textContent = action === '移出书架'
    ? `已将《${book.title}》移出书架。`
    : `已删除《${book.title}》。`;
  status.tabIndex = -1;
  status.focus({ preventScroll: true });
}

function rememberCurrentPageScroll() {
  if (!$('catalog').hidden && catalogController) {
    catalogRestoreState = catalogController.snapshotState();
    return;
  }
  if (!$('shelf').hidden) shelfScrollTop = Math.max(0, Number(appPageView.scrollTop) || 0);
}

function restorePageScroll(top) {
  const value = Math.max(0, Number(top) || 0);
  appPageView.scrollTop = value;
  const requestFrame = appPageView.ownerDocument?.defaultView?.requestAnimationFrame || (callback => callback());
  requestFrame(() => {
    if (!appWorkspace.hidden) appPageView.scrollTop = value;
  });
}

let shelfFilter = 'all';
function filterShelf(view) {
  shelfFilter = view;
  renderShelf();
}

function renderShelf() {
  if ($('shelf').hidden) return;
  const actionFocusBookId = shelfBookActions?.focusedBookId();
  const search = $('library-search');
  const { visible, featured } = shelfSelection(shelfBooks, shelfFilter, search.value);
  const openShelfBook = book => void openBook(book, undefined, { source: 'shelf' });
  updateShelfLead(featured, openShelfBook);
  $('shelf-count').textContent = visible.length === shelfBooks.length
    ? shelfBooks.length + ' 本' : visible.length + ' / ' + shelfBooks.length + ' 本';
  for (const button of $('shelf-views').querySelectorAll('[data-view]')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === shelfFilter));
  }
  $('books').className = 'books';
  $('books').replaceChildren(...renderShelfBooks(visible, {
    openBook: openShelfBook,
    emptyMessage: shelfBooks.length ? '没有符合条件的书。' : '',
    onClearFilters: () => {
      search.value = '';
      filterShelf('all');
      search.focus({ preventScroll: true });
    },
    openBookSettings,
    bookActions: shelfBookActions,
    openImport: () => $('file').click(),
  }));
  if (guestGuide) {
    const guestBook = [...$('books').querySelectorAll('button')].find(
      button => button.dataset.bookId === publicConfig.bookId ||
        button.getAttribute('aria-label')?.startsWith('红楼梦'));
    guestGuide.shelf(guestBook);
  }
  if (!publicConfig || guestReading) {
    shelfCovers.mount(visible.filter(book => !book.catalogCover && (!publicConfig || book.guestImportedBook)),
      $('books'), () => !$('shelf').hidden);
  }
  if (actionFocusBookId) {
    [...$('books').querySelectorAll('[data-shelf-actions-for]')]
      .find(button => button.dataset.shelfActionsFor === actionFocusBookId)
      ?.focus({ preventScroll: true });
  }
}

async function showShelf(message = '', { updateHistory = true, historyMode = 'replace' } = {}) {
  const token = ++opening;
  guestGuide?.leavePage();
  shelfBookActions?.close();
  rememberCurrentPageScroll();
  catalogController?.closeOverlays();
  clearUndoPrompts();
  closeNote();
  const saved = dispose();
  setToc(false);
  $('reader').hidden = true;
  appWorkspace.hidden = false;
  $('catalog').hidden = true;
  resetTools();
  $('shelf').hidden = false;
  setPageNavigation('shelf');
  if (updateHistory) setPageRoute('shelf', location, history, {
    mode: historyMode,
    state: { ...history.state, page: 'shelf' },
  });
  shelfCovers.dispose();
  $('shelf-status').textContent = message || guestProgressError || '正在读取书架…';
  $('shelf-retry').hidden = true;
  try {
    await saved;
    await Promise.all([...progressWrites.values()].map(state => state.promise));
    if (token !== opening) return;
    const books = await api('/api/books');
    if (token !== opening) return;
    shelfBooks = books;
    renderShelf();
    $('shelf-status').textContent = message || guestProgressError;
    restorePageScroll(shelfScrollTop);
  } catch (error) {
    if (token === opening) {
      shelfBooks = [];
      renderShelf();
      $('shelf-status').textContent = error.message || '无法读取书架。';
      $('shelf-retry').hidden = false;
      restorePageScroll(shelfScrollTop);
    }
  }
}

async function showCatalog({ message = '', restoreState = catalogRestoreState, updateHistory = true, historyMode = 'replace' } = {}) {
  const token = ++opening;
  guestGuide?.leavePage();
  shelfBookActions?.close();
  rememberCurrentPageScroll();
  clearUndoPrompts();
  closeNote();
  const saved = dispose();
  setToc(false);
  $('reader').hidden = true;
  appWorkspace.hidden = false;
  $('shelf').hidden = true;
  $('catalog').hidden = false;
  shelfCovers.dispose();
  setPageNavigation('catalog');
  if (!restoreState) appPageView.scrollTop = 0;
  if (updateHistory) setPageRoute('catalog', location, history, {
    mode: historyMode,
    state: {
      ...history.state,
      page: 'catalog',
      catalogState: restoreState || { ...catalogController.snapshotState(), scrollTop: 0 },
    },
  });
  try {
    await saved;
    await Promise.all([...progressWrites.values()].map(state => state.promise));
    if (token !== opening) return;
    catalogRestoreState = restoreState;
    await catalogController.restoreState(restoreState);
    if (token === opening && message) catalogController.setMessage(message);
  } catch (error) {
    if (token === opening) catalogController.render();
  }
}

async function startReader() {
  const route = routeFromHash();
  const bookId = guestGuide?.step >= 3 && route.page === 'shelf' ? publicConfig.bookId : route.bookId;
  if (route.page === 'catalog') {
    recordActivity('catalog_opened');
    await showCatalog({ restoreState: history.state?.catalogState ?? null, updateHistory: false });
    return;
  }
  if (!bookId) {
    recordActivity('shelf_opened');
    await showShelf('', { updateHistory: false });
    return;
  }
  const token = ++opening;
  try {
    const books = await api('/api/books');
    if (token !== opening) return;
    const record = books.find(book => book.id === bookId);
    if (!record) {
      const preview = savedCatalogPreview(bookId);
      if (preview) {
        await openBook(preview, undefined, { historyMode: 'replace' });
        return;
      }
      setBookRoute(null);
      await showShelf('找不到上次阅读的书籍，已返回书架。');
      return;
    }
    await openBook(record, undefined, { historyMode: 'replace' });
  } catch (error) {
    if (token !== opening) return;
    setBookRoute(null);
    await showShelf(error.message || '无法恢复上次阅读，已返回书架。');
  }
}

async function addPreviewToShelf() {
  const session = active;
  if (!session?.catalogPreview || session.addingToShelf) return;
  session.addingToShelf = true;
  syncPreviewControls(session);
  let result;
  try {
    result = await sendJson(`/api/catalog/${session.id}/add`, 'POST', {});
  } catch (error) {
    if (active === session) {
      session.addingToShelf = false;
      syncPreviewControls(session);
      setStatus(error.message || '加入书架失败，请重试。', false, false, true);
    }
    return;
  }
  if (!result?.book) return;
  clearCatalogPreview(session.id);
  if (active !== session) {
    void catalogController.refreshMembership();
    return;
  }
  session.catalogPreview = false;
  session.record = result.book;
  session.spoilerFree = result.book.spoilerFree !== false;
  session.addingToShelf = false;
  syncPreviewControls(session);
  for (const content of session.view.renderer.getContents?.() || []) {
    bindPersonalSelectionOnce(session, content.doc, content.index);
  }
  void saveLocation(session);
  void catalogController.refreshMembership();
  void loadBookBookmarks(session);
  void loadPersonalAnnotations(session);
  recordActivity('catalog_added', session.id);
  setStatus('已加入书架');
  if (session.location) relocate(session, session.location, true, 0);
}

async function openBook(record, parsed, {
  source = null,
  catalogState = null,
  historyMode = 'push',
  generateOnOpen = !record.location && !record.progress,
} = {}) {
  const token = ++opening;
  shelfBookActions?.close();
  catalogController?.closeOverlays();
  if (record.catalogPreview) storeCatalogPreview(record);
  else clearCatalogPreview();
  shelfCovers.dispose();
  clearUndoPrompts();
  $('shelf-status').textContent = '正在打开…';
  let book = parsed;
  const pdfLayout = record.format === 'pdf' && pdfPreference(record.id, 'layout') === 'text'
    ? 'text' : 'original';
  if (book?.isPDF && book.pdfLayout !== pdfLayout) {
    book.destroy();
    book = undefined;
  }
  const savedZoom = pdfPreference(record.id, 'zoom');
  const pdfZoom = ['fit-width', 'fit-page', '1', '1.5', '2'].includes(savedZoom) ? savedZoom : 'fit-width';
  const returnSource = source || history.state?.bookSource ||
    (!catalogPage.hidden ? 'catalog' : 'shelf');
  const savedCatalogState = catalogState || history.state?.catalogState || catalogRestoreState ||
    (returnSource === 'catalog' && catalogController.snapshotState());
  if (returnSource === 'catalog' && savedCatalogState) catalogRestoreState = savedCatalogState;
  try {
    setBookRoute(record.id, location, history, {
      mode: historyMode,
      state: {
        ...history.state,
        page: 'reader',
        bookSource: returnSource,
        ...(savedCatalogState && { catalogState: savedCatalogState }),
      },
    });
    await bookSettingsWrites.get(record.id)?.catch(() => {});
    if (token !== opening) { book?.destroy(); return; }
    if (!book) {
      const response = await fetch(publicConfig && record.id === 'sample'
        ? publicConfig.sampleUrl || './api/books/sample.epub'
        : record.fileUrl || `/api/books/${record.id}/file`);
      if (!response.ok) throw new Error('无法读取书籍文件。');
      book = (await openDocument(await response.blob(), { ...record, pdfLayout })).book;
    }
    if (token !== opening) { book.destroy(); return; }
    dispose();
    rememberCurrentPageScroll();
    appWorkspace.hidden = true;
    $('shelf').hidden = true;
    catalogPage.hidden = true;
    $('reader').hidden = false;
    document.title = `${record.title} · 鱼悦读 · Joyfin`;
    const backLabel = returnSource === 'catalog' ? '返回书城' : '返回书架';
    $('reader-home').setAttribute('aria-label', backLabel);
    $('reader-home').title = backLabel;
    for (const id of ['nav-shelf', 'nav-catalog']) $(id).setAttribute('aria-current', 'false');
    workspace.layout({ notify: false });
    revealTools();
    $('book-title').textContent = record.title;
    $('chapter').textContent = '';
    $('return-from-evidence').hidden = true;
    $('progress').textContent = '0%';
    $('pdf-text-status').hidden = true;
    $('pdf-configure-analysis').hidden = true;
    $('reading-meter').value = 0;
    setStatus('正在打开…');
    const view = document.createElement('foliate-view');
    view.tabIndex = 0;
    viewport.append(view);
    const session = { id: record.id, record, view, book, pdfLayout, pdfZoom, items: new Map(), paragraphNotes: new Map(), indices: new WeakMap(),
      personalItems: new Map(), personalRendering: Promise.resolve(), hiddenSupplements: new Set(),
      manualSections: new Map(), manualPending: false,
      version: 0, initializing: true, navigateBusy: true, generateOnMove: false, spoilerFree: record.spoilerFree !== false,
      catalogPreview: Boolean(record.catalogPreview), addingToShelf: false, fishHistoryOpening: !publicAccount };
    active = session;
    if (guestGuide && record.id === publicConfig.bookId) {
      session.guestGuideReplay = guestGuide.replaying;
      session.guestGuideActive = guestGuide.startBook();
    } else guestGuide?.leavePage();
    session.syncBookmarks = () => syncReaderBookmark(session);
    syncPreviewControls(session);
    if (!session.catalogPreview) void loadBookBookmarks(session);
    readerPage.toggleAttribute('data-rtl', book.dir === 'rtl');
    view.addEventListener('load', ({ detail: { doc, index } }) => {
      session.indices.set(doc, index);
      // A newly loaded section can use a different writing mode.
      requestAnimationFrame(() => {
        if (session === active && view.renderer.getContents?.().some(content => content.doc === doc)) {
          applyLayout(session);
        }
      });
      const style = doc.createElement('style');
      // In original PDF mode the visible glyphs are below the transparent text layer.
      const noteTint = book.isPDF && book.pdfLayout === 'original' ? '#e7e4d148' : '#e7e4d1';
      style.textContent = `::highlight(reading-note) { background-color: ${noteTint}; } ` +
        '::highlight(personal-focus) { background-color: #e6c47a80; } ' +
        '::highlight(book-search-hit) { background-color: #e8bd615f; }';
      doc.head?.append(style);
      doc.addEventListener('keydown', keyboard);
      bindPersonalSelectionOnce(session, doc, index);
      bindPageGestures(doc, () => session);
      doc.addEventListener('pointermove', event => {
        const frame = doc.defaultView.frameElement;
        if (!frame) return;
        const box = frame.getBoundingClientRect();
        moveOverReader(event, box.left + event.clientX, box.top + event.clientY);
      });
      doc.addEventListener('click', event => {
        session.linkRequest = (session.linkRequest || 0) + 1;
        const click = { skip: Boolean(event.target.closest?.('a[href]') || doc.getSelection()?.toString()),
          hit: false, point: event.detail ? { x: event.clientX, y: event.clientY } : undefined };
        session.annotationClick = click;
        setTimeout(() => {
          if (active !== session || session.annotationClick !== click) return;
          session.annotationClick = null;
          if (click.hit || click.skip) return;
          closePersonalMarkMenu();
          if (openNoteCfi) closeNote(true);
          else if (!toolPanels.every(([, panel]) => panel.hidden)) setToolPanel(null);
          else if (isBlankBookClick(doc, event.clientX, event.clientY)) tapReadingSpace();
        }, 0);
      }, true);
    });
    view.addEventListener('external-link', event => event.preventDefault());
    view.addEventListener('link', event => {
      const { a, href } = event.detail;
      if (!href.includes('#')) {
        leaveEvidence(session);
        session.generateOnMove = true;
        return;
      }
      // Foliate must be cancelled synchronously, before resolving the target document.
      event.preventDefault();
      const request = session.linkRequest;
      const point = session.annotationClick?.point;
      const version = session.version;
      const current = () => active === session && request === session.linkRequest && version === session.version;
      void (async () => {
        try {
          const text = await readFootnote(book, href, a, book.sections[session.indices.get(a.ownerDocument)]?.id);
          if (!current()) return;
          if (text) {
            lift({ cfi: `footnote:${href}`, text }, noteReferenceRange(a), undefined, point);
          } else {
            leaveEvidence(session);
            session.generateOnMove = true;
            await view.goTo(href);
          }
        } catch (error) {
          if (!current()) return;
          if (isNoteReference(a)) setStatus(error.message || '无法读取注释，请重试。', false, false, true);
          else {
            leaveEvidence(session);
            session.generateOnMove = true;
            await view.goTo(href);
          }
        }
      })();
    });
    view.addEventListener('draw-annotation', ({ detail: { draw, doc, key } }) =>
      draw(key?.startsWith('personal:') ? personalUnderline :
        key?.startsWith('ai-manual:') ? manualUnderline : dashedUnderline, {
          writingMode: doc.defaultView.getComputedStyle(doc.body).writingMode,
        }));
    view.addEventListener('create-overlay', ({ detail: { index } }) => {
      if (session !== active) return;
      const version = session.version;
      const inSection = () => session === active && view.renderer.getContents().some(content => content.index === index);
      if (!book.sections?.[index]?.excludeFromAnalysis) {
        void renderParagraphNotes(session, index, () => session === active && version === session.version);
        if (!session.catalogPreview) void loadManualSupplements(session, index, inSection).catch(() => {});
      }
      void renderPersonalMarks(session, index, () => session === active && version === session.version);
      if (guestGuide) void markGuestChapter(session, index, { redraw: true });
    });
    view.addEventListener('show-annotations', ({ detail: { hits, point } }) => {
      handleAnnotationHits(session, hits, point);
    });
    view.addEventListener('show-annotation', ({ detail: { value, range } }) => {
      handleAnnotationPress(session, value, range);
    });
    await view.open(book);
    if (token !== opening) {
      try { view.close(); }
      catch (error) { console.error('Could not close the book renderer', error); }
      return;
    }
    view.renderer.setAttribute('reader-gestures', '');
    if (book.isPDF && view.isFixedLayout) view.renderer.setAttribute('zoom', session.pdfZoom);
    syncPdfControls(session);
    syncReaderPreferences();
    if (!session.catalogPreview && !session.guestGuideActive && fishDisplayMode === 'chat' &&
        (workspace.isSideBySide() || localStorage.getItem('fish-chat-open') === 'true')) {
      openFishChat(session);
    }
    applyLayout(session, true);
    if (guestGuide) view.renderer.addEventListener('scroll', guestGuide.refresh);
    view.renderer.addEventListener('scroll', positionPersonalSelection);
    view.renderer.addEventListener('relocate', ({ detail }) => {
      const location = view.lastLocation;
      guestGuide?.refresh();
      if (session.initializing) return;
      if (detail.reason === 'layout') positionPersonalSelection();
      // Focusing a book link can emit an anchor relocation without changing the page.
      if (detail.reason === 'anchor' && location?.cfi === session.location?.cfi && session.location) return;
      if (detail.reason === 'layout' && !session.layoutAnalysisPending) return;
      const pageTurn = ['page', 'snap', 'scroll'].includes(detail.reason);
      if (pageTurn && !session.navigateBusy) leaveEvidence(session);
      const layoutAnalysis = detail.reason === 'layout' && session.layoutAnalysisPending;
      if (layoutAnalysis) session.layoutAnalysisPending = false;
      const generate = !session.catalogPreview &&
        (session.generateOnMove || pageTurn || layoutAnalysis);
      if (location) relocate(session, location, generate, analysisDelay(detail.reason));
    });
    const items = book.toc || [];
    $('toc-list').replaceChildren(renderToc(items, session));
    $('toc-toggle').disabled = false;
    setReaderIndexTab('toc');
    if (guestGuide && record.id === publicConfig.bookId) {
      session.guestStartIndex = view.resolveNavigation(publicConfig.firstChapterHref)?.index;
    }
    try {
      await view.init({
        lastLocation: session.guestGuideActive || !record.location && session.guestStartIndex != null
          ? publicConfig.firstChapterHref : record.location,
        showTextStart: true,
      });
    } catch {
      await view.goToTextStart();
    }
    if (session !== active) return;
    if (!view.lastLocation) throw new Error('无法打开书籍正文。');
    session.initializing = false;
    session.navigateBusy = false;
    session.generateOnMove = false;
    relocate(session, view.lastLocation, !session.catalogPreview && generateOnOpen, 0);
    if (!session.catalogPreview) void loadPersonalAnnotations(session);
    await loadFishHistory(session, true);
    if (session !== active) return;
    session.fishHistoryOpening = false;
    updateFishComposer();
    if (guestGuide) {
      if (session === active && session.guestStartIndex != null) {
        const anchor = await markGuestChapter(session, session.guestStartIndex);
        if (anchor && guestGuide.step >= 4) openCandidateExplanation(session, anchor, anchor.primary[0].range);
        if (!anchor && session.guestGuideActive) guestGuide.missingAnchor();
      }
    }
    recordActivity('book_opened', record.id);
  } catch (error) {
    if (token === opening) {
      if (!active) book?.destroy();
      if (returnSource === 'catalog') {
        await showCatalog({
          message: error.message || '无法打开书籍。',
          restoreState: savedCatalogState,
        });
      } else {
        setBookRoute(null);
        await showShelf(error.message || '无法打开书籍。');
      }
    }
  }
}

async function navigate(session, go) {
  if (!session || session !== active || session.navigateBusy) return;
  if (session.guestGuideReplay && !guestGuide.step) session.guestGuideReplay = false;
  clearPersonalSelection();
  leaveEvidence(session);
  readerSearch.leave(session);
  session.navigateBusy = true;
  session.generateOnMove = true;
  closeNote();
  setToc(false);
  try { await go(); }
  catch { if (session === active) reportReaderFailure('navigation_failure', session); }
  finally {
    session.navigateBusy = false;
    session.generateOnMove = false;
    const pending = session.pendingWheelTurn;
    delete session.pendingWheelTurn;
    if (pending !== undefined && canGestureTurn(session)) turn(pending);
  }
}

function keyboard(event) {
  if (modelSettings.open || bookSettings.open || personalNote.open ||
      me.open || readerProfilePrompt.open ||
      !$('fish-display-menu').hidden || !active ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key === 'Escape') {
    if (!$('reader-ai-setup').hidden) { $('reader-ai-setup').hidden = true; return; }
    if (personalMarkMenuAnnotation) { closePersonalMarkMenu({ restoreFocus: true }); return; }
    if (personalSelection) { clearPersonalSelection(); return; }
    if (openNoteCfi) { closeNote(true); return; }
    if (!toc.hidden && !bookNotes.hidden) { closeBookNotes(); return; }
    if (!$('fish-chat').hidden) {
      localStorage.setItem('fish-chat-open', 'false');
      closeFishChat();
      return;
    }
    const current = toolPanels.find(([, panel]) => !panel.hidden);
    if (current) {
      setToolPanel(null);
      toolPanelTrigger(current[1])?.focus({ preventScroll: true });
    }
  }
  if (event.defaultPrevented || !canGestureTurn(active) ||
      event.target.closest?.('#fish-chat, [data-window-move], [data-window-resize], input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
  const { key } = event;
  if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(key)) return;
  event.preventDefault();
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    const next = key === 'ArrowDown';
    const renderer = active.view.renderer;
    if (active.book.isPDF && active.view.isFixedLayout && renderer.scrollHeight > renderer.clientHeight) {
      renderer.scrollBy({ top: next ? 56 : -56 });
    } else if (renderer?.scrolled) {
      const session = active;
      void navigate(session, () => next ? session.view.next(48) : session.view.prev(48));
    } else turn(next);
  } else turnAcross(active, key === 'ArrowRight');
}

function canGestureTurn(session) {
  return session && session === active && !openNoteCfi && !modelSettings.open &&
    !bookSettings.open && !personalNote.open &&
    !personalSelection && !personalMarkMenuAnnotation &&
    toolPanels.every(([, panel]) => panel.hidden);
}

function volumePage(direction, repeat = false) {
  if (!volumeKeys.checked || !['prev', 'next'].includes(direction) || readerPage.hidden ||
      !canGestureTurn(active) || !$('fish-display-menu').hidden || !$('reader-ai-setup').hidden ||
      document.querySelector('dialog[open], input:focus, textarea:focus, select:focus, [contenteditable]:focus')) {
    return false;
  }
  if (!repeat) {
    if (active.navigateBusy) active.pendingWheelTurn = direction === 'next';
    else turn(direction === 'next');
  }
  return true;
}

function turnAcross(session, right) {
  turn(right !== (session.book.dir === 'rtl'));
}

function bindPageGestures(target, getSession) {
  let touch;
  const options = { passive: false };
  const selectionActive = () => (target.ownerDocument || target).getSelection()?.isCollapsed === false;
  target.addEventListener('wheel', event => {
    const session = getSession();
    if (!canGestureTurn(session) || session.view?.renderer?.scrolled ||
        event.ctrlKey || event.metaKey || event.shiftKey || selectionActive()) return;
    const deltaMode = event.deltaMode;
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    // Vertical wheel events also come from a regular mouse in either mode.
    if (pageTurnMode === 'vertical' && horizontal) return;
    const delta = horizontal ? event.deltaX : event.deltaY;
    if (!delta) return;
    if (session.book.isPDF && session.view.isFixedLayout) {
      const renderer = session.view.renderer;
      const scrollable = horizontal ? renderer.scrollWidth > renderer.clientWidth :
        renderer.scrollHeight > renderer.clientHeight;
      if (scrollable) return;
    }
    event.preventDefault();
    if (deltaMode !== 0) {
      if (horizontal) turnAcross(session, delta > 0);
      else turn(delta > 0);
      return;
    }
    let wheel = session.wheel;
    // A trackpad can keep sending wheel events after the fingers leave it.
    const time = event.timeStamp;
    const magnitude = Math.abs(delta);
    const gap = time - (wheel?.last ?? time);
    const sameAxis = wheel?.horizontal === horizontal;
    const reversed = wheel?.turned && sameAxis && Math.sign(delta) !== Math.sign(wheel.total) && magnitude >= 28;
    // A renewed impulse after the delta has eased can start a new swipe before the quiet period.
    const restarted = wheel?.turned && sameAxis && time - wheel.turnedAt >= 64 &&
      wheel.tailMagnitude !== undefined && magnitude > wheel.lastMagnitude &&
      magnitude >= Math.max(12, 2 * wheel.tailMagnitude);
    if (!wheel || gap > 200 || (!wheel.turned && !sameAxis) || reversed || restarted) {
      wheel = session.wheel = { horizontal, total: 0, turned: false };
    }
    wheel.last = time;
    if (wheel.horizontal === horizontal) {
      if (wheel.turned && magnitude <= 8 && magnitude < wheel.lastMagnitude) wheel.tailMagnitude = magnitude;
      wheel.lastMagnitude = magnitude;
    }
    if (wheel.turned) return;
    wheel.total += delta;
    if (Math.abs(wheel.total) < 28) return;
    wheel.turned = true;
    wheel.turnedAt = time;
    const next = (wheel.total > 0) !== (horizontal && session.book.dir === 'rtl');
    if (session.navigateBusy) session.pendingWheelTurn = next;
    else turn(next);
  }, options);
  target.addEventListener('touchstart', event => {
    touch = null;
    const session = getSession();
    if (!canGestureTurn(session) || session.view?.renderer?.scrolled ||
        event.touches.length !== 1 || selectionActive()) return;
    if (session.book.isPDF && session.view.isFixedLayout) {
      const renderer = session.view.renderer;
      if (renderer.scrollWidth > renderer.clientWidth || renderer.scrollHeight > renderer.clientHeight) return;
    }
    if (event.target.closest?.('a[href], button, input, textarea, select, [contenteditable]')) return;
    const finger = event.touches[0];
    touch = { session, id: finger.identifier, x: finger.clientX, y: finger.clientY };
  }, { passive: true });
  target.addEventListener('touchmove', event => {
    if (!touch) return;
    if (event.touches.length !== 1 || selectionActive() || window.visualViewport?.scale > 1) {
      touch = null;
      return;
    }
    const finger = event.touches[0];
    const dx = Math.abs(finger.clientX - touch.x), dy = Math.abs(finger.clientY - touch.y);
    const vertical = pageTurnMode === 'vertical';
    if (vertical ? dy > 12 && dy > dx * 1.35 : dx > 12 && dx > dy * 1.35) event.preventDefault();
  }, options);
  target.addEventListener('touchcancel', () => { touch = null; });
  target.addEventListener('touchend', event => {
    const start = touch;
    touch = null;
    if (!start || !canGestureTurn(start.session) || start.session.view?.renderer?.scrolled ||
        selectionActive() || window.visualViewport?.scale > 1) return;
    const finger = Array.from(event.changedTouches).find(value => value.identifier === start.id);
    if (!finger) return;
    const dx = finger.clientX - start.x, dy = finger.clientY - start.y;
    const vertical = pageTurnMode === 'vertical';
    const distance = Math.abs(vertical ? dy : dx);
    if (distance < 45 || distance < Math.abs(vertical ? dx : dy) * 1.35) return;
    event.preventDefault();
    if (vertical) turn(dy < 0);
    else turnAcross(start.session, dx < 0);
  }, options);
}

function turn(next) {
  const session = active;
  if (session) void navigate(session, () => next ? session.view.next() : session.view.prev());
}

function syncReaderPalette() {
  const { scheme, colors: { workspace, ...colors } } = readerPalette();
  readerPage.dataset.appearanceScheme = scheme;
  document.body.style.setProperty('--appearance-workspace', workspace);
  for (const [surface, color] of Object.entries(colors)) {
    readerPage.style.setProperty('--appearance-' + surface, color);
  }
  for (const button of $('reader-type').querySelectorAll('[data-reader-theme]')) {
    const theme = button.dataset.readerTheme;
    const { paper, ink } = readerPaper[theme][scheme];
    button.style.setProperty('--theme-paper', paper);
    button.style.setProperty('--theme-ink', ink);
    button.setAttribute('aria-pressed', String(theme === paperTheme));
  }
  $('reader-light-mode').value = appearanceMode;
}

function pdfPreference(bookId, key, value) {
  try {
    const storageKey = `joyfin-pdf-${key}:${bookId}`;
    if (value === undefined) return localStorage.getItem(storageKey);
    localStorage.setItem(storageKey, value);
  } catch {}
}

function syncPdfControls(session) {
  const pdf = session?.book.isPDF;
  $('pdf-controls').hidden = !pdf;
  if (!pdf) return;
  $('pdf-layout').value = session.pdfLayout;
  $('pdf-zoom-control').hidden = session.pdfLayout !== 'original';
  $('pdf-zoom').value = session.pdfZoom;
  $('pdf-page').max = String(session.book.sections.length);
  $('pdf-page-count').textContent = '/ ' + session.book.sections.length;
  $('pdf-page').value = String((session.location?.section?.current ?? 0) + 1);
}

function syncReaderPreferences() {
  const fixed = Boolean(active?.view.isFixedLayout);
  const family = selectedReaderFont();
  for (const button of document.querySelectorAll('[data-turn-mode]')) {
    button.setAttribute('aria-pressed', String(pageTurnMode === button.dataset.turnMode));
  }
  $('reader-columns').value = columnPreference;
  $('reader-columns').disabled = fixed || Boolean(active?.book?.isPDF);
  $('smaller').disabled = fixed || font === 15;
  $('larger').disabled = fixed || font === 32;
  $('reader-font-value').value = String(font);
  if (eInk) boldText.disabled = fixed;
  $('fish-font-size').value = chatFont;
  readerPage.style.setProperty('--fish-message-size', chatFont + 'px');
  for (const key of Object.keys(readerSpacing)) {
    $(key).value = spacing[key];
    $(key).disabled = fixed;
  }
  for (const button of $('reader-custom').querySelectorAll('[data-reader-font]')) {
    button.disabled = fixed;
    button.setAttribute('aria-pressed', String(button.dataset.readerFont === family.id));
  }
  const lineLabels = { tight: '紧凑行距', standard: '标准行距', loose: '舒展行距' };
  const group = readerFonts.find(group => group.id === family.category);
  const name = family.category === 'latin' ? family.name : group?.label || family.label;
  $('reader-appearance-summary').textContent = name + ' · ' + lineLabels[spacing['reader-line-height']];
  syncReaderPalette();
}

function updateReaderPalette() {
  syncReaderPalette();
  if (active?.view.renderer && !active.view.isFixedLayout) applyStyles(active.view);
}

function initReaderFontOptions() {
  for (const option of readerFontOptions()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'reader-font-option';
    button.dataset.readerFont = option.id;
    const label = document.createElement('span');
    label.textContent = option.label;
    const sample = document.createElement('span');
    sample.className = 'reader-font-sample';
    sample.textContent = '山间有风，月照长河。';
    if (option.name) sample.style.fontFamily = JSON.stringify(option.name) + ', var(--reader-cjk)';
    button.append(label, sample);
    button.onclick = () => {
      if (selectedReaderFont().id === option.id) return;
      fontFamily = option.id;
      fontCategory = option.category;
      localStorage.setItem('reader-font-family', fontFamily);
      localStorage.setItem('reader-font-category', fontCategory);
      reflowReaderPreferences();
    };
    $(option.category === 'latin' ? 'reader-western-font-options' : 'reader-font-options').append(button);
  }
  $('reader-more-fonts').hidden = !$('reader-western-font-options').childElementCount;
}

function reflowReaderPreferences() {
  syncReaderPreferences();
  if (!active?.view.renderer || active.view.isFixedLayout) return;
  clearPersonalSelection();
  closeNote();
  active.layoutAnalysisPending = true;
  applyLayout(active, true);
}

function resizeText(delta) {
  if (!active?.view.renderer || active.view.isFixedLayout) return;
  const next = Math.max(15, Math.min(32, font + delta));
  if (next === font) return;
  font = next;
  localStorage.setItem('reader-font', String(font));
  reflowReaderPreferences();
}

function resetTools() {
  pointerAtTop = false;
  clearPersonalSelection();
  delete readerPage.dataset.tools;
  clearTimeout(toolsTimer);
}

function setReaderDepthChoice(groupId, depth) {
  const group = $(groupId);
  if (!group) return;
  const value = depth || DEFAULT_LANGUAGE_DEPTH;
  const input = group.querySelector(`input[value="${value}"]`) ||
    group.querySelector(`input[value="${DEFAULT_LANGUAGE_DEPTH}"]`);
  if (input) input.checked = true;
}

function readerDepthChoice(groupId) {
  const group = $(groupId);
  const input = group?.querySelector('input:checked') || group?.querySelector('input');
  return input?.value || DEFAULT_LANGUAGE_DEPTH;
}

function syncMeCompanionCount() {
  $('me-companion-count').textContent = `${$('reader-profile-companion').value.length} / 120`;
}

function renderReaderProfileSettings(profile, status = '') {
  const answered = profile.surveyStatus === 'completed';
  const depth = profile.languageDepth || DEFAULT_LANGUAGE_DEPTH;
  const label = LANGUAGE_DEPTH_LABELS[depth] || LANGUAGE_DEPTH_LABELS.daily;
  const summary = answered && profile.companionPreference ? `${label} · ${profile.companionPreference}` : label;
  $('me-identity-depth').textContent = summary;
  $('me-reading-summary').textContent = summary;
  setReaderDepthChoice('reader-profile-depth-options', depth);
  setReaderDepthChoice('reader-profile-prompt-depth-options', depth);
  $('reader-profile-companion').value = answered ? profile.companionPreference || '' : '';
  syncMeCompanionCount();
  $('reader-profile-prompt-companion').value = answered ? profile.companionPreference || '' : '';
  $('clear-reader-profile').hidden = !answered && profile.surveyStatus !== 'skipped';
  $('me-clear-profile-zone').hidden = $('clear-reader-profile').hidden;
  $('reader-profile-status').textContent = status || (
    answered ? `已保存：${LANGUAGE_DEPTH_LABELS[depth] || LANGUAGE_DEPTH_LABELS.daily}${profile.companionPreference ? ' · ' + profile.companionPreference : ''}` :
      profile.surveyStatus === 'skipped' ? '已暂时跳过，之后可在「我的」中修改。' :
        '尚未填写；可以随时保存或跳过。'
  );
}

async function loadReaderProfileSettings() {
  try {
    renderReaderProfileSettings(await readerProfile.load({ force: true }));
  } catch {
    renderReaderProfileSettings(readerProfile.current || {
      languageDepth: DEFAULT_LANGUAGE_DEPTH, companionPreference: '', surveyStatus: 'unanswered', version: 1,
    }, '阅读偏好读取失败，可稍后重试。');
  }
}

function resolveReaderProfilePrompt(value) {
  const resolve = readerProfilePromptResolve;
  readerProfilePromptResolve = undefined;
  readerProfilePromptPromise = undefined;
  resolve?.(value);
}

async function ensureReaderProfileForGeneration() {
  if (guestReading) {
    if (guestModelAvailableFor(active)) return true;
    if (mobileInstall) openMe('guest-ai');
    else setStatus(guestModelUnavailableText(active), false, active.id !== 'sample', true);
    return false;
  }
  if (publicConfig) {
    try {
      if (!await publicAccount.ensureSignedIn()) return false;
      publicGenerationAuthorized = true;
      return true;
    } catch (error) {
      setStatus(error.message || '官网登录后才能生成新的会意。', true);
      return false;
    }
  }
  let profile;
  try {
    profile = await readerProfile.load();
  } catch {
    return true;
  }
  if (profile.surveyStatus !== 'unanswered') return true;
  if (readerProfilePrompt.open) return readerProfilePromptPromise || false;
  renderReaderProfileSettings(profile);
  $('reader-profile-prompt-status').textContent = '';
  readerProfilePromptPromise = new Promise(resolve => {
    readerProfilePromptResolve = resolve;
  });
  readerProfilePrompt.showModal();
  $('reader-profile-prompt-depth-options').querySelector('input:checked')?.focus();
  return readerProfilePromptPromise;
}

const meParentViews = {
  'guest-ai': 'application',
  overview: 'overview', reading: 'overview', application: 'overview', support: 'overview',
  model: 'application', lab: 'application', feedback: 'support',
};
const meViewLabels = {
  'guest-ai': 'AI 与伴读',
  overview: '我的', reading: '讲解偏好', application: '应用设置', support: '帮助与反馈',
  model: '模型与连接', lab: 'AI 分析后台', feedback: '反馈与建议',
};
let meView = 'overview';
let meModelLabel = '';
let meModelSummaryRevision = 0;

function syncApplicationAppearance() {
  const scheme = appearanceMode === 'night' ? 'dark' : 'light';
  document.body.dataset.appScheme = scheme;
  document.querySelector('meta[name="theme-color"]').content = eInk ? '#ffffff' : scheme === 'dark' ? '#181b17' : '#355747';
  for (const input of $('app-appearance').querySelectorAll('input')) input.checked = input.value === appearanceMode;
  $('me-application-summary').textContent = [eInk ? '墨水屏' : appearanceLabels[appearanceMode], meModelLabel].filter(Boolean).join(' · ');
}

function renderMeModelSummary(settings) {
  ++meModelSummaryRevision;
  const endpoint = URL.parse(settings?.url || '');
  const provider = endpoint?.hostname === 'api.deepseek.com' ? 'DeepSeek' :
    endpoint?.hostname === 'opencode.ai' && endpoint.pathname.startsWith('/inference/go/') ? 'OpenCode Go' :
      settings?.name || '自定义服务';
  const protocol = settings?.protocol === 'responses' ? 'Responses 模板' :
    settings?.protocol === 'chat' ? 'OpenAI 模板' : '自动适配';
  const status = settings?.hasKey ? '已保存密钥' : '未设置密钥';
  meModelLabel = settings ? `${provider} ${status}` : '';
  for (const node of me.querySelectorAll('[data-me-model-summary]')) {
    node.textContent = settings ? `${protocol} · ${provider}` : '暂时无法读取设置';
  }
  for (const node of me.querySelectorAll('[data-me-model-status]')) {
    node.textContent = settings ? status : '';
    node.hidden = !settings;
  }
  syncApplicationAppearance();
}

async function loadMeModelSummary() {
  const revision = ++meModelSummaryRevision;
  try {
    const settings = await api('/api/model-settings', { signal: AbortSignal.timeout(10_000) });
    if (revision === meModelSummaryRevision && me.open) renderMeModelSummary(settings);
  } catch {
    if (revision === meModelSummaryRevision && me.open) renderMeModelSummary(null);
  }
}

const guestModelSettings = guestReading ? createGuestModelSettings({
  panel: $('me-guest-ai-panel'),
  load: () => {
    const { key, ...settings } = readGuestModel();
    return { ...settings, hasKey: Boolean(key) };
  },
  save: draft => {
    const previous = readGuestModel();
    const saved = saveGuestModel(draft);
    if (mobileInstall && active && (previous.url !== saved.url || previous.name !== saved.name)) {
      clearMarks(active, true);
      for (const [key, notes] of active.paragraphNotes) {
        if (notes.some(note => note.origin === 'auto')) active.paragraphNotes.delete(key);
      }
      active.prefetchedPages = null;
    }
    return saved;
  },
  test: ({ key, ...options }) => testGuestModel(key, options),
  personalOnly: mobileInstall,
  officialAvailable: Boolean(publicConfig.generationUrl),
  onChange: () => {
    if (!active) return;
    clearTimeout(active.guestInsightTimer);
    active.guestInsightAbort?.abort();
    if (mobileInstall) {
      $('fish-reference-status').textContent = '';
      if (active.location) relocate(active, { ...active.location, reason: 'model-change' }, true, 0);
    }
  },
}) : null;
if (guestModelSettings) $('me-guest-ai-entry').hidden = false;

function showMeView(view, { focus = true, preferPersonal = false } = {}) {
  const panel = mePanels.find(candidate => candidate.dataset.mePanel === view);
  if (!panel || (publicConfig && panel.hasAttribute('data-local-only')) ||
      (view === 'guest-ai' && !guestModelSettings)) return;
  if (view === 'guest-ai') void guestModelSettings.render({ preferPersonal });
  else guestModelSettings?.close?.();
  if (view !== 'model') leaveModelSettingsPage();
  if (view !== 'reading') $('me-confirm-clear-profile').hidden = true;
  meView = view;
  for (const candidate of mePanels) candidate.hidden = candidate !== panel;
  const selected = meParentViews[view] === 'overview' ? view : meParentViews[view];
  for (const button of meNavigation) {
    if (button.dataset.meView === selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  $('me-mobile-title').textContent = meViewLabels[view];
  $('me-back').hidden = view === 'overview';
  me.querySelector('.me-content').scrollTop = 0;
  if (focus) panel.querySelector('.me-view-title')?.focus({ preventScroll: true });
}

function openMe(view = 'overview', { preferPersonal = false } = {}) {
  if (me.open) return;
  $('nav-shelf').setAttribute('aria-current', 'false');
  $('nav-catalog').setAttribute('aria-current', 'false');
  $('nav-me').setAttribute('aria-current', 'page');
  if (!publicConfig) {
    void loadReaderProfileSettings();
    void loadMeModelSummary();
  } else {
    const label = eInk ? '墨水屏与伴读' : guestModelSettings ? '外观与伴读' : '界面外观';
    $('me-settings').querySelector('strong').textContent = label;
    $('app-settings-title').textContent = label;
    $('app-settings-title').nextElementSibling.textContent = eInk ? '设置翻页按键、个人模型和自动洞察。' : guestModelSettings
      ? '调整当前设备的外观、模型和自动洞察。' : '调整当前设备上的显示外观。';
  }
  syncApplicationAppearance();
  showMeView(view, { focus: false, preferPersonal });
  me.showModal();
  $('close-me').focus();
}

$('app-settings-button').onclick = () => openMe('application');
$('me-back').onclick = () => showMeView(meParentViews[meView]);
$('close-me').onclick = () => me.close();
me.addEventListener('close', () => {
  if (me.open) return;
  guestModelSettings?.close?.();
  leaveModelSettingsPage();
  if (readerPage.hidden) setPageNavigation(catalogPage.hidden ? 'shelf' : 'catalog');
});
for (const button of meNavigation) {
  button.onclick = () => showMeView(button.dataset.meView);
}
me.addEventListener('click', event => {
  const go = event.target.closest('[data-me-go]');
  if (go) showMeView(go.dataset.meGo);
});
function setAppearanceMode(mode, { persist = true } = {}) {
  if (!Object.hasOwn(appearanceLabels, mode)) return;
  appearanceMode = mode;
  if (persist) {
    try { localStorage.setItem(appearanceStorage, mode); } catch {}
  }
  syncApplicationAppearance();
  updateReaderPalette();
}

$('app-appearance').onchange = event => setAppearanceMode(event.target.value);
$('reader-profile-companion').oninput = syncMeCompanionCount;
$('me-feedback-form').onsubmit = async event => {
  event.preventDefault();
  if (publicConfig || $('me-feedback-submit').disabled) return;
  const input = $('me-feedback-message');
  const message = input.value.trim();
  const status = $('me-feedback-status');
  if (!message) {
    status.textContent = '请先填写反馈内容。';
    input.focus();
    return;
  }
  $('me-feedback-submit').disabled = true;
  status.textContent = '正在保存…';
  try {
    await api('/api/app-feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, contact: $('me-feedback-contact').value }),
      signal: AbortSignal.timeout(10_000),
    });
    event.target.reset();
    status.textContent = '谢谢你的反馈。';
  } catch (error) {
    status.textContent = error.message || '反馈暂时无法保存，请重试。';
  } finally {
    $('me-feedback-submit').disabled = false;
  }
};
$('save-reader-profile').onclick = async () => {
  const languageDepth = readerDepthChoice('reader-profile-depth-options');
  $('save-reader-profile').disabled = true;
  try {
    renderReaderProfileSettings(await readerProfile.update({
      languageDepth,
      companionPreference: $('reader-profile-companion').value,
    }), '阅读偏好已保存，之后生成的新会意会采用。');
  } catch (error) {
    $('reader-profile-status').textContent = error.message || '保存失败，请重试。';
  } finally {
    $('save-reader-profile').disabled = false;
  }
};
$('skip-reader-profile').onclick = async () => {
  $('skip-reader-profile').disabled = true;
  try {
    renderReaderProfileSettings(await readerProfile.skip(), '已暂时跳过，之后可在「我的」中修改。');
  } catch (error) {
    $('reader-profile-status').textContent = error.message || '暂时无法保存，请重试。';
  } finally {
    $('skip-reader-profile').disabled = false;
  }
};
$('clear-reader-profile').onclick = () => {
  $('me-confirm-clear-profile').hidden = false;
  $('me-cancel-clear-profile').focus();
};
$('me-cancel-clear-profile').onclick = () => {
  $('me-confirm-clear-profile').hidden = true;
  $('clear-reader-profile').focus();
};
$('me-apply-clear-profile').onclick = async () => {
  $('me-apply-clear-profile').disabled = true;
  try {
    renderReaderProfileSettings(await readerProfile.clear(), '偏好已删除，之后按日常交流讲解。');
    $('me-confirm-clear-profile').hidden = true;
    if (me.open && meView === 'reading') $('save-reader-profile').focus();
  } catch (error) {
    $('reader-profile-status').textContent = error.message || '删除失败，请重试。';
  } finally {
    $('me-apply-clear-profile').disabled = false;
  }
};
$('reader-profile-prompt-form').onsubmit = async event => {
  event.preventDefault();
  const languageDepth = readerDepthChoice('reader-profile-prompt-depth-options');
  $('reader-profile-prompt-save').disabled = true;
  try {
    renderReaderProfileSettings(await readerProfile.update({
      languageDepth,
      companionPreference: $('reader-profile-prompt-companion').value,
    }));
    readerProfilePrompt.close();
    resolveReaderProfilePrompt(true);
  } catch (error) {
    $('reader-profile-prompt-status').textContent = error.message || '保存失败，请重试。';
  } finally {
    $('reader-profile-prompt-save').disabled = false;
  }
};
$('reader-profile-prompt-skip').onclick = async () => {
  $('reader-profile-prompt-skip').disabled = true;
  try {
    renderReaderProfileSettings(await readerProfile.skip());
    readerProfilePrompt.close();
    resolveReaderProfilePrompt(true);
  } catch (error) {
    $('reader-profile-prompt-status').textContent = error.message || '暂时无法跳过，请重试。';
  } finally {
    $('reader-profile-prompt-skip').disabled = false;
  }
};
$('close-reader-profile-prompt').onclick = () => readerProfilePrompt.close();
readerProfilePrompt.addEventListener('close', () => resolveReaderProfilePrompt(false));
setAppearanceMode(appearanceMode);
window.addEventListener('storage', event => {
  if (event.key === appearanceStorage) setAppearanceMode(event.newValue, { persist: false });
});

$('home').onclick = () => {
  recordActivity('shelf_opened');
  void showShelf('', { historyMode: 'push' });
};
$('reader-home').onclick = () => {
  if (history.state?.bookSource === 'catalog') {
    recordActivity('catalog_opened');
    void showCatalog({
      restoreState: history.state.catalogState || catalogRestoreState,
      historyMode: 'replace',
    });
  } else {
    recordActivity('shelf_opened');
    void showShelf('', { historyMode: 'replace' });
  }
};
$('nav-shelf').onclick = () => {
  if (!$('shelf').hidden) {
    $('nav-shelf').focus();
    return;
  }
  recordActivity('shelf_opened');
  void showShelf('', { historyMode: 'push' });
};
$('nav-catalog').onclick = () => {
  if (!catalogPage.hidden) {
    $('nav-catalog').focus();
    return;
  }
  recordActivity('catalog_opened');
  void showCatalog({ restoreState: catalogRestoreState, historyMode: 'push' });
};
$('nav-me').onclick = () => openMe();
$('model-settings-button').onclick = () => {
  showMeView('model');
  void openModelSettings({ inline: true });
};
$('close-settings').onclick = () => modelSettings.close();
$('clear-model-key').onchange = setModelKeyHint;
$('model-url').oninput = () => {
  $('model-key').value = '';
  syncModelChoices();
};
for (const id of Object.keys(modelTemplateNames)) {
  $('model-template-' + id).onclick = () => chooseModelTemplate(id);
}
for (const id of Object.keys(modelPresets)) {
  $('model-provider-' + id).onclick = () => chooseModelProvider(id);
}
modelSettings.addEventListener('close', () => {
  if (!isModelSettingsOpen()) endModelSettings();
});
$('test-model').onclick = async () => {
  if ($('test-model').disabled || !validateModelSettings()) return;
  const version = settingsVersion;
  const status = $('model-settings-status');
  const payload = modelSettingsPayload();
  setSettingsBusy(true);
  status.textContent = '正在测试连接…';
  try {
    await api('/api/model-settings/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (version === settingsVersion && isModelSettingsOpen()) status.textContent = '连接成功。';
  } catch (error) {
    if (version === settingsVersion && isModelSettingsOpen()) status.textContent = settingsError(error);
  } finally {
    if (version === settingsVersion && isModelSettingsOpen()) setSettingsBusy(false);
  }
};
$('model-form').onsubmit = async event => {
  event.preventDefault();
  if (settingsSave || $('save-model').disabled || !validateModelSettings()) return;
  const version = settingsVersion;
  const status = $('model-settings-status');
  const payload = modelSettingsPayload();
  setSettingsBusy(true);
  status.textContent = '正在保存…';
  try {
    settingsSave = api('/api/model-settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    const settings = await settingsSave;
    $('reader-ai-setup').hidden = true;
    const pdf = active?.book.isPDF && active.location;
    if (pdf) {
      active.pdfAnalysisNeedsModel = false;
      relocate(active, active.location, true, 0);
    }
    if (version !== settingsVersion || !isModelSettingsOpen()) {
      renderMeModelSummary(settings);
      return;
    }
    renderModelSettings(settings);
    status.textContent = '已保存。';
    if (!pdf && active?.location && active.id !== 'sample') relocate(active, active.location, false);
  } catch (error) {
    if (version === settingsVersion && isModelSettingsOpen()) status.textContent = settingsError(error);
  } finally {
    settingsSave = undefined;
    if (version === settingsVersion && isModelSettingsOpen()) setSettingsBusy(false);
  }
};
$('close-book-settings').onclick = () => bookSettings.close();
$('retry-book-settings').onclick = () => void loadBookSettings(bookSettingsSession);
$('generate-book-background').onclick = () => void writeBookSettings(bookSettingsSession, 'generate');
$('reset-book-settings').onclick = () => void writeBookSettings(bookSettingsSession, 'reset');
$('spoiler-free').onchange = () => {
  if (isCurrentBookSettings(bookSettingsSession)) renderBookSettings(bookSettingsSession);
};
$('book-settings-form').onsubmit = event => {
  event.preventDefault();
  void writeBookSettings(bookSettingsSession, 'save');
};
function openFileImport() {
  $('file').click();
}
function openArticleImport() {
  if (articleImport.open) return;
  $('article-import-status').textContent = '';
  articleImport.showModal();
}
$('import').onclick = openFileImport;
$('shelf-import-file').onclick = openFileImport;
$('file').onchange = event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  if (file.size > maxFileSize) {
    $('shelf-status').textContent = '请选择 40 MB 以内的文档。';
    return;
  }
  void beginImport(file);
};
$('import-article').onclick = openArticleImport;
$('shelf-import-article').onclick = openArticleImport;
$('close-article-import').onclick = () => articleImport.close();
articleImport.addEventListener('close', () => {
  if (articleImport.open) return;
  articleRequest = undefined;
  $('analyze-article').disabled = false;
});
$('article-import-form').onsubmit = async event => {
  event.preventDefault();
  if (articleRequest || !articleImport.open) return;
  const status = $('article-import-status');
  const text = $('article-text').value.trim();
  if (!text) {
    status.textContent = '请粘贴文章正文。';
    $('article-text').focus();
    return;
  }
  const request = {};
  articleRequest = request;
  $('analyze-article').disabled = true;
  status.textContent = '正在准备文章…';
  try {
    const metadata = { title: $('article-title').value.trim(), author: $('article-author').value.trim() };
    const file = await createArticleEpub({ ...metadata, text });
    if (articleRequest !== request || !articleImport.open) return;
    if (file.size > maxFileSize) throw new Error('文章生成的文件超过 40 MB，请缩短正文。');
    articleImport.close();
    await beginImport(file, metadata);
  } catch (error) {
    if (articleRequest === request && articleImport.open) status.textContent = error.message;
  } finally {
    if (articleRequest === request) {
      articleRequest = undefined;
      $('analyze-article').disabled = false;
    }
  }
};
$('import-type').onchange = () => {
  if (importSession?.manualSpoiler) return;
  const type = $('import-type').value;
  const draft = importSession?.draft;
  $('import-spoiler').checked = type === draft?.type ? draft.spoilerFree :
    !['science', 'paper', 'reference'].includes(type);
};
$('import-spoiler').onchange = () => {
  if (importSession) importSession.manualSpoiler = true;
};
$('retry-import-analysis').onclick = () => { if (importSession) void analyzeImport(importSession); };
$('import-model-settings').onclick = () => void openModelSettings();
$('open-existing-import').onclick = () => {
  const session = importSession;
  if (session?.existing) void openImportedRecord(session, session.existing);
};
$('import-review-form').onsubmit = event => {
  event.preventDefault();
  void confirmImport();
};
$('close-import-review').onclick = () => { if (!importSession?.saving) importReview.close(); };
importReview.addEventListener('cancel', event => { if (importSession?.saving) event.preventDefault(); });
importReview.addEventListener('close', () => {
  if (importReview.open || !importSession) return;
  const session = importSession;
  importSession = undefined;
  session.controller.abort();
  session.book?.destroy();
});
$('toc-toggle').onclick = () => {
  const openingToc = toc.hidden;
  if (openingToc) openReaderIndex('toc');
  else setToolPanel(null);
  if (openingToc && active) recordActivity('toc_opened', active.id);
};
$('toc-tab').onclick = () => setReaderIndexTab('toc');
$('notes-tab').onclick = () => openReaderIndex('notes');
for (const [tab, other] of [[$('toc-tab'), $('notes-tab')], [$('notes-tab'), $('toc-tab')]]) {
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    other.click();
    other.focus({ preventScroll: true });
  });
};
$('reader-bookmark').onclick = () => void toggleReaderBookmark();
$('reader-add-shelf').onclick = () => void addPreviewToShelf();
selectionTools.addEventListener('pointerdown', event => event.preventDefault());
$('understand-selection').onclick = () => void understandSelection();
$('quote-selection').onclick = quoteSelection;
$('mark-selection').onclick = () => void markPersonalSelection();
$('annotate-selection').onclick = () => {
  const selection = personalSelection;
  if (!selection) return;
  const existing = [...active.personalItems.values()].find(item => item.rangeCfi === selection.rangeCfi);
  if (existing) openPersonalEditor(existing, { reading: false, focusInput: true });
  else openPersonalEditor(null, { selection, reading: false, focusInput: true });
};
$('reader-appearance').onclick = () => setToolPanel($('reader-type').hidden ? $('reader-type') : null);
for (const dialog of [modelSettings, personalNote]) {
  dialog.addEventListener('close', () => {
    if (!readerPage.hidden && document.activeElement === document.body) {
      $('toc-toggle').focus({ preventScroll: true });
    }
    scheduleToolsHide();
  });
}
personalNoteForm.onsubmit = event => {
  event.preventDefault();
  void savePersonalNote();
};
$('close-personal-note').onclick = () => closePersonalEditor();
$('cancel-personal-note').onclick = () => closePersonalEditor();
$('edit-personal-note').onclick = () => enterPersonalNoteEdit();
$('delete-personal-note').onclick = () => requestDeletePersonalNote();
$('delete-personal-mark').onclick = () => void deletePersonalMark();
$('undo-annotation').onclick = () => undoLastDelete();
$('hide-supplement').onclick = () => void hideOpenSupplement();
$('personal-note-body').addEventListener('input', () => {
  if (!personalEditor) return;
  personalEditor.confirmDiscard = false;
  personalEditor.confirmDelete = false;
  personalEditor.status = '';
  renderPersonalNoteEditor({ syncField: false });
});
personalNote.addEventListener('cancel', event => {
  if (!personalEditor) return;
  if (personalEditor.saving) {
    event.preventDefault();
    return;
  }
  if (personalNoteIsDirty(personalEditor) && !personalEditor.confirmDiscard) {
    event.preventDefault();
    personalEditor.confirmDiscard = true;
    personalEditor.status = '修改尚未保存。再次关闭会放弃这次修改。';
    renderPersonalNoteEditor({ syncField: false });
    return;
  }
  personalEditor = undefined;
});
personalNote.addEventListener('close', () => {
  personalEditor = undefined;
  renderPersonalNoteAi(null);
  scheduleToolsHide();
});
for (const button of document.querySelectorAll('[data-turn-mode]')) {
  button.onclick = () => {
    if (pageTurnMode === button.dataset.turnMode) return;
    pageTurnMode = button.dataset.turnMode;
    localStorage.setItem('reader-turn-mode', pageTurnMode);
    reflowReaderPreferences();
  };
}
$('reader-columns').onchange = event => {
  columnPreference = event.target.value;
  localStorage.setItem('reader-columns', columnPreference);
  reflowReaderPreferences();
};
for (const key of Object.keys(readerSpacing)) {
  $(key).onchange = event => {
    const value = event.target.value;
    if (!Object.hasOwn(readerSpacing[key], value)) return;
    spacing[key] = value;
    localStorage.setItem(key, value);
    reflowReaderPreferences();
  };
}
$('reader-custom-toggle').onclick = () => {
  const panel = $('reader-custom');
  panel.hidden = !panel.hidden;
  $('reader-custom-toggle').setAttribute('aria-expanded', String(!panel.hidden));
};
$('reader-ai-setup-dismiss').onclick = () => { $('reader-ai-setup').hidden = true; };
$('reader-ai-setup-open').onclick = $('pdf-configure-analysis').onclick = () => {
  $('reader-ai-setup').hidden = true;
  void openModelSettings();
};
$('pdf-layout').onchange = async event => {
  const session = active;
  if (!session?.book.isPDF || session.navigateBusy) return;
  const mode = event.target.value;
  pdfPreference(session.id, 'layout', mode);
  const record = { ...session.record, location: session.location?.cfi ?? session.record.location };
  setToolPanel(null);
  await openBook(record, undefined, { historyMode: 'replace', generateOnOpen: false });
};
$('pdf-zoom').onchange = event => {
  if (!active?.book.isPDF || !active.view.isFixedLayout) return;
  clearPersonalSelection();
  closeNote();
  active.pdfZoom = event.target.value;
  pdfPreference(active.id, 'zoom', active.pdfZoom);
  active.view.renderer.setAttribute('zoom', active.pdfZoom);
};
$('pdf-page-form').onsubmit = event => {
  event.preventDefault();
  const session = active;
  const index = Number($('pdf-page').value) - 1;
  if (!session?.book.isPDF || !session.book.sections[index]) return;
  setToolPanel(null);
  void navigate(session, () => session.view.goTo(index));
};
if (eInk) {
  $('eink-controls').hidden = false;
  $('eink-weight-control').hidden = false;
  $('app-appearance').hidden = true;
  volumeKeys.checked = localStorage.getItem('eink-volume') !== 'false';
  volumeKeys.onchange = () => localStorage.setItem('eink-volume', String(volumeKeys.checked));
  window.joyfinVolumePage = volumePage;
  boldText.checked = localStorage.getItem('eink-bold') === 'true';
  boldText.onchange = () => {
    localStorage.setItem('eink-bold', String(boldText.checked));
    reflowReaderPreferences();
  };
}
$('reader-light-mode').onchange = event => setAppearanceMode(event.target.value);
for (const button of $('reader-type').querySelectorAll('[data-reader-theme]')) {
  button.onclick = () => {
    paperTheme = button.dataset.readerTheme;
    localStorage.setItem('reader-paper', paperTheme);
    updateReaderPalette();
  };
}
initReaderFontOptions();
syncReaderPreferences();
$('fish-font-size').onchange = event => {
  chatFont = event.target.value;
  localStorage.setItem('fish-font-size', chatFont);
  syncReaderPreferences();
};
$('smaller').onclick = () => resizeText(-1);
$('larger').onclick = () => resizeText(1);
$('prev').onclick = () => turn(false);
$('next').onclick = () => turn(true);
$('return-from-evidence').onclick = () => void returnFromEvidence(active);
syncFishDisplayMenu();
$('fish-chat-menu').onclick = () => openFishDisplayMenu($('fish-chat-menu'));
for (const item of $('fish-display-menu').querySelectorAll('[data-fish-display]')) {
  item.onclick = () => setFishDisplayMode(item.dataset.fishDisplay);
}
$('fish-close').onclick = $('fish-chat-collapse').onclick = () => {
  closeFishDisplayMenu();
  localStorage.setItem('fish-chat-open', 'false');
  closeFishChat();
};
$('fish-new-messages').onclick = showLatestFishMessage;
$('fish-messages').onscroll = () => {
  if (fishAtEnd()) $('fish-new-messages').hidden = true;
  if (!$('fish-chat').hidden && $('fish-messages').scrollTop <= 24) void loadFishHistory(active);
};
$('fish-open').onclick = () => {
  if (!active) return;
  setToolPanel(null);
  if (fishDisplayMode === 'hidden') {
    openFishDisplayMenu($('fish-open'));
    return;
  }
  if (!$('fish-chat').hidden) { localStorage.setItem('fish-chat-open', 'false'); closeFishChat(); return; }
  localStorage.setItem('fish-chat-open', 'true');
  openFishChat(active);
  $('fish-input').focus({ preventScroll: true });
};
$('fish-input').oninput = updateFishComposer;
$('fish-form').onsubmit = sendFishMessage;
$('fish-input').onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    $('fish-form').requestSubmit();
  }
};
$('close-note').onclick = () => closeNote(true);
$('note-followup').onclick = followUpNote;
$('note-references').addEventListener('toggle', placeNote);
$('retry-note-feedback').onclick = () => { if (noteFeedback) void loadNoteFeedback(noteFeedback); };
$('note-up').onclick = () => {
  const vote = noteFeedback?.saved?.vote === 'up' ? null : 'up';
  void saveNoteFeedback(vote, '');
};
$('note-down').onclick = () => {
  const state = noteFeedback;
  if (!state?.saved || state.busy) return;
  if (state.saved.vote === 'down') {
    state.editing = !state.editing;
    renderNoteFeedback(state);
    return;
  }
  void saveNoteFeedback('down', $('note-comment').value, { editing: true });
};
$('note-comment-form').onsubmit = event => {
  event.preventDefault();
  void saveNoteFeedback('down', $('note-comment').value, { editing: true, savingComment: true });
};
$('note-comment').addEventListener('keydown', event => {
  if (event.key !== 'Enter' || !event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
      event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (event.repeat) return;
  void saveNoteFeedback('down', event.currentTarget.value, { editing: true, savingComment: true, closeAfterSave: true });
});
stage.addEventListener('click', event => {
  if (note.contains(event.target)) return;
  if (openNoteCfi) closeNote(true);
  else if (toolPanels.some(([, panel]) => !panel.hidden)) setToolPanel(null);
  else tapReadingSpace();
});
function moveOverReader(event, x = event.clientX, y = event.clientY) {
  if (eInk || event.pointerType !== 'mouse') return;
  const box = bookWindow.getBoundingClientRect();
  const atSide = x >= box.left && x <= box.right && Math.min(x - box.left, box.right - x) <= 48;
  if (atSide) revealTools();
  const atTop = y < readerTools.getBoundingClientRect().bottom;
  if (atTop === pointerAtTop) return;
  pointerAtTop = atTop;
  if (atTop) revealTools();
  else scheduleToolsHide();
}
bookWindow.addEventListener('pointermove', event => moveOverReader(event));
bookWindow.addEventListener('pointerleave', () => {
  pointerAtTop = false;
  scheduleToolsHide();
});
readerPage.addEventListener('focusin', event => {
  if (readerTools.contains(event.target) || event.target.matches('#prev, #next')) revealTools();
});
readerPage.addEventListener('pointerdown', event => {
  if (!personalMarkMenu.contains(event.target)) closePersonalMarkMenu();
}, true);
readerPage.addEventListener('focusout', () => queueMicrotask(scheduleToolsHide));
readerPage.addEventListener('click', event => {
  if (readerTools.contains(event.target) || event.target.matches('#prev, #next')) revealTools();
});
document.addEventListener('keydown', keyboard);
bindPageGestures(stage, () => active);
window.addEventListener('resize', () => {
  closeNote();
  closePersonalMarkMenu();
  if (active) {
    active.layoutAnalysisPending = true;
    applyLayout(active);
  }
});
window.addEventListener('pagehide', flushReadingProgress);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushReadingProgress();
});
const workspace = initReaderWorkspace(readerPage, {
  onLayout: () => {
    if (!active) return;
    closeNote();
    active.layoutAnalysisPending = true;
    applyLayout(active);
  },
});
const readerSearch = initReaderSearch({
  button: $('reader-search'), panel: $('reader-search-panel'), input: $('reader-search-input'),
  status: $('reader-search-status'), results: $('reader-search-results'), returnButton: $('return-from-search'),
  getSession: () => active, setPanel: setToolPanel, closeNote, clearSelection: clearPersonalSelection,
  leaveEvidence, saveLocation, reportError: message => setStatus(message, false, false, true),
});
const shelfBookRemovalDialog = createShelfBookRemovalDialog({
  dialog: $('shelf-book-remove-dialog'),
  title: $('shelf-book-remove-title'),
  bookName: $('shelf-book-remove-book'),
  description: $('shelf-book-remove-description'),
  status: $('shelf-book-remove-status'),
  cancel: $('shelf-book-remove-cancel'),
  confirm: $('shelf-book-remove-confirm'),
  remove: removeShelfBook,
  onRemoved: shelfBookRemoved,
});
shelfBookActions = createShelfBookActionMenu({
  menu: $('shelf-book-actions'),
  settingsItem: $('shelf-book-settings-action'),
  removeItem: $('shelf-book-remove-action'),
  onSettings: openBookSettings,
  onRemove: book => shelfBookRemovalDialog.open(book),
});
initShelfImportMenu({
  toggle: $('shelf-import-toggle'),
  menu: $('shelf-import-menu'),
  file: $('shelf-import-file'),
  article: $('shelf-import-article'),
});
catalogController = createCatalogController({
  root: catalogPage,
  request: api,
  scrollElement: appPageView,
  onOverlayChange: opening => {
    appWorkspace.dataset.overlay = opening ? 'open' : 'closed';
    $('shelf-tools').inert = opening;
  },
  onAdded: book => {
    if ($('shelf').hidden || shelfBooks.some(item => item.id === book.id)) return;
    shelfBooks = [book, ...shelfBooks];
    renderShelf();
  },
  onOpenBook: (book, state) => void openBook(book, undefined, {
    source: 'catalog',
    catalogState: state,
    historyMode: 'push',
  }),
});
let routeScheduled = false;
function restoreRouteFromLocation() {
  if (routeScheduled) return;
  routeScheduled = true;
  queueMicrotask(() => {
    routeScheduled = false;
    const route = routeFromHash();
    if (route.page === 'catalog') {
      void showCatalog({
        restoreState: catalogRestoreState || history.state?.catalogState,
        updateHistory: false,
      });
    } else if (route.page === 'reader') {
      if (active?.id !== route.bookId) void startReader();
    } else {
      void showShelf('', { updateHistory: false });
    }
  });
}
window.addEventListener('popstate', restoreRouteFromLocation);
$('library-theme').onclick = () => setAppearanceMode(appearanceMode === 'night' ? 'day' : 'night');
$('lead-discover').onclick = () => $('nav-catalog').click();
$('library-search').oninput = () => renderShelf();
for (const button of $('shelf-views').querySelectorAll('[data-view]')) {
  button.onclick = () => filterShelf(button.dataset.view);
}
$('shelf-retry').onclick = () => void showShelf();
void startReader();
