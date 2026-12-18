const {
  app, BrowserWindow, ipcMain, dialog, safeStorage, nativeTheme, shell, Menu, Tray,
  globalShortcut, protocol, net, nativeImage, screen,
} = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { Store } = require('./lib/store');
const { syncOnce, testConnection, detectCloudFolders } = require('./lib/sync');
const ai = require('./lib/ai');
const { TOOLS: AI_TOOLS, WRITE_TOOLS: AI_WRITE_TOOLS, systemPrompt } = require('./lib/ai-tools');

const USER_DIR = app.getPath('userData');
const SETTINGS_FILE = path.join(USER_DIR, 'settings.json');
const ASSETS = path.join(__dirname, 'assets');

const DEFAULT_SETTINGS = {
  theme: 'system', // 'light' | 'dark' | 'system'
  fontFamily: 'Pretendard, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif',
  fontSize: 16,
  textColor: '', // 비어 있으면 테마 기본색
  dataDir: path.join(USER_DIR, 'notes'),
  defaultFormat: 'html', // 새 메모 형식: 'html'(서식) | 'md'(마크다운)
  mdView: 'split', // 마크다운 보기: 'edit' | 'split' | 'preview'
  carryTodos: true, // 안 끝낸 할 일을 다음 날로 넘기기
  closeToTray: process.platform !== 'darwin', // 창을 닫아도 트레이에 남기 (빠른 메모용)
  quickShortcut: 'CommandOrControl+Shift+M',
  sync: {
    enabled: false,
    type: 'folder', // 'folder' | 'webdav'
    folder: '',
    webdav: { url: '', username: '', password: '' },
    encryption: { enabled: false, passphrase: '' },
    intervalMin: 5,
  },
  ai: {
    enabled: true,
    provider: 'anthropic', // 'anthropic' | 'openai' | 'gemini' | 'compat'
    confirmWrites: true, // 메모·할 일을 바꾸기 전에 확인 받기
    providers: Object.fromEntries(
      Object.entries(ai.PROVIDERS).map(([k, p]) => [k, { apiKey: '', model: p.defaultModel, baseUrl: k === 'compat' ? p.baseUrl : '' }])
    ),
  },
};

// 민감한 값은 OS 보안 저장소(키체인/DPAPI/libsecret)로 암호화해서 settings.json 에 저장
const SECRETS = [
  ['sync', 'webdav', 'password'],
  ['sync', 'encryption', 'passphrase'],
  ...Object.keys(ai.PROVIDERS).map((k) => ['ai', 'providers', k, 'apiKey']),
];
const holderOf = (obj, p) => p.slice(0, -1).reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);

function mergeAi(base, patch = {}) {
  const providers = { ...base.providers };
  for (const [k, v] of Object.entries(patch.providers || {})) {
    if (!providers[k]) continue;
    const next = { ...providers[k], ...v };
    // 화면에는 키를 보내지 않으므로, 새 키를 입력한 경우에만 바꾼다 (null 이면 삭제)
    if (v.apiKey === undefined) next.apiKey = providers[k].apiKey;
    else if (v.apiKey === null) next.apiKey = '';
    delete next.hasKey;
    providers[k] = next;
  }
  return { ...base, ...patch, providers };
}

// ---------------------------------------------------------------- 설정
function loadSettings() {
  let s = {};
  try {
    s = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch {}
  const ss = s.sync || {};
  const merged = {
    ...DEFAULT_SETTINGS,
    ...s,
    sync: {
      ...DEFAULT_SETTINGS.sync,
      ...ss,
      webdav: { ...DEFAULT_SETTINGS.sync.webdav, ...(ss.webdav || {}) },
      encryption: { ...DEFAULT_SETTINGS.sync.encryption, ...(ss.encryption || {}) },
    },
    ai: mergeAi(DEFAULT_SETTINGS.ai, {}),
  };
  const sa = s.ai || {};
  merged.ai = { ...merged.ai, ...sa, providers: { ...merged.ai.providers } };
  for (const [k, v] of Object.entries(sa.providers || {})) {
    if (merged.ai.providers[k]) merged.ai.providers[k] = { ...merged.ai.providers[k], ...v };
  }
  for (const p of SECRETS) {
    const o = holderOf(merged, p);
    const key = p[p.length - 1];
    if (o && o[key + 'Enc']) {
      try {
        o[key] = safeStorage.decryptString(Buffer.from(o[key + 'Enc'], 'base64'));
      } catch {
        o[key] = '';
      }
      delete o[key + 'Enc'];
    }
  }
  return merged;
}

function saveSettings(s) {
  const copy = JSON.parse(JSON.stringify(s));
  const canEncrypt = safeStorage.isEncryptionAvailable();
  for (const p of SECRETS) {
    const o = holderOf(copy, p);
    const key = p[p.length - 1];
    if (!o || !o[key]) continue;
    if (canEncrypt) o[key + 'Enc'] = safeStorage.encryptString(o[key]).toString('base64');
    // AI API 키는 OS 보안 저장소를 쓸 수 없으면 디스크에 남기지 않는다 (이번 실행 동안만 기억)
    if (canEncrypt || p[0] === 'ai') delete o[key];
  }
  fs.mkdirSync(USER_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(copy, null, 2));
}

// 화면(렌더러)에 넘기는 설정: AI API 키는 빼고 "있음" 표시만
function publicSettings(s) {
  const out = { ...s, ai: { ...s.ai, providers: {} } };
  for (const [k, v] of Object.entries(s.ai.providers)) {
    const { apiKey, ...rest } = v;
    out.ai.providers[k] = { ...rest, hasKey: !!apiKey };
  }
  out.aiProviders = Object.fromEntries(Object.entries(ai.PROVIDERS).map(([k, p]) => [k, { label: p.label, models: p.models, defaultModel: p.defaultModel, baseUrl: p.baseUrl, keyUrl: p.keyUrl }]));
  out.secureKeys = safeStorage.isEncryptionAvailable();
  return out;
}

let settings;
let store;
let win;
let quickWin;
let tray;
let quitting = false;

// ---------------------------------------------------------------- 편집기 저장 요청
// 동기화/종료 전에 편집기의 미저장 내용을 먼저 디스크에 쓰게 한다 (편집 중 덮어쓰기 방지)
let flushSeq = 0;
function requestFlush(timeout = 1500) {
  if (!win || win.isDestroyed()) return Promise.resolve();
  const id = ++flushSeq;
  return new Promise((resolve) => {
    const done = (_e, rid) => {
      if (rid !== id) return;
      ipcMain.removeListener('app:flushed', done);
      clearTimeout(t);
      resolve();
    };
    const t = setTimeout(() => {
      ipcMain.removeListener('app:flushed', done);
      resolve();
    }, timeout);
    ipcMain.on('app:flushed', done);
    win.webContents.send('app:flush', id);
  });
}

// ---------------------------------------------------------------- 동기화 스케줄
let syncTimer = null;
let syncSoonTimer = null;
let syncing = false;
let syncAgain = false;

function sendStatus(status) {
  if (win && !win.isDestroyed()) win.webContents.send('sync:status', status);
}

async function runSync() {
  if (!settings.sync.enabled) return { skipped: true };
  if (syncing) {
    syncAgain = true;
    return { queued: true };
  }
  syncing = true;
  sendStatus({ state: 'syncing' });
  const errors = [];
  try {
    await requestFlush();
    const res = await syncOnce({
      dataDir: settings.dataDir,
      manifestDir: USER_DIR,
      cfg: settings.sync,
      log: (m) => errors.push(m),
      hooks: {
        beforeOverwrite: (rel) => store.snapshotFile(rel),
        beforeDelete: (rel) => store.trashFile(rel),
      },
    });
    sendStatus({ state: errors.length ? 'error' : 'ok', at: Date.now(), ...res, error: errors[0] });
    if (res.changedLocal.length && win && !win.isDestroyed()) win.webContents.send('data:changed', res.changedLocal);
    return res;
  } catch (e) {
    sendStatus({ state: 'error', at: Date.now(), error: e.message });
    return { error: e.message };
  } finally {
    syncing = false;
    if (syncAgain) {
      syncAgain = false;
      scheduleSyncSoon();
    }
  }
}

function scheduleSyncSoon() {
  if (!settings.sync.enabled) return;
  clearTimeout(syncSoonTimer);
  syncSoonTimer = setTimeout(runSync, 8000); // 편집 후 8초 뒤 업로드
}

function restartSyncTimer() {
  clearInterval(syncTimer);
  syncTimer = null;
  if (settings.sync.enabled) {
    const min = Math.max(1, Number(settings.sync.intervalMin) || 5);
    syncTimer = setInterval(runSync, min * 60 * 1000);
    runSync();
  } else {
    sendStatus({ state: 'off' });
  }
}

// ---------------------------------------------------------------- 창
function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 500,
    title: 'Daily Memo',
    icon: path.join(ASSETS, 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1d22' : '#fbfaf7',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.webContents.once('did-finish-load', restartSyncTimer);
  // 메모 안의 링크는 기본 브라우저로 연다
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file:')) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  // 트레이에 남기: 창을 닫으면 숨기기만 한다
  win.on('close', (e) => {
    if (!quitting && settings.closeToTray && tray) {
      e.preventDefault();
      requestFlush().then(() => win.hide());
    }
  });
  win.on('closed', () => (win = null));
}

function showMain(date) {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (date) win.webContents.send('app:open-today');
}

// ---------------------------------------------------------------- 빠른 메모
function showQuick() {
  if (!quickWin || quickWin.isDestroyed()) {
    quickWin = new BrowserWindow({
      width: 480,
      height: 176,
      frame: false,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#23262d' : '#ffffff',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false },
    });
    quickWin.loadFile(path.join(__dirname, 'src', 'quick.html'));
    quickWin.on('blur', () => quickWin && !quickWin.isDestroyed() && quickWin.hide());
  }
  // 마우스가 있는 화면 가운데 위쪽에 띄운다
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  quickWin.setPosition(Math.round(d.x + (d.width - 480) / 2), Math.round(d.y + d.height * 0.22));
  const show = () => {
    quickWin.show();
    quickWin.focus();
    quickWin.webContents.send('quick:shown', settings.theme === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : settings.theme);
  };
  if (quickWin.webContents.isLoading()) quickWin.webContents.once('did-finish-load', show);
  else show();
}

function ymd(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function addQuickMemo(text) {
  text = String(text || '').trim();
  if (!text) return;
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  // 편집기가 떠 있으면 편집기에 직접 넣는다 (편집 중인 내용과 섞여도 안전)
  if (win && !win.isDestroyed() && !win.webContents.isLoading()) {
    win.webContents.send('quick:add', { date: ymd(now), time, text });
  } else {
    const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
    store.appendDaily(ymd(now), { html: `<div><b>${time}</b> ${esc}</div>`, md: `- **${time}** ${text.replace(/\n/g, '  \n  ')}\n` }, settings.defaultFormat);
    scheduleSyncSoon();
  }
}

let registeredShortcut = null;
function registerShortcut() {
  if (registeredShortcut) globalShortcut.unregister(registeredShortcut);
  registeredShortcut = null;
  const acc = settings.quickShortcut;
  if (!acc) return { ok: true };
  try {
    if (globalShortcut.register(acc, showQuick)) {
      registeredShortcut = acc;
      return { ok: true };
    }
  } catch {}
  return { ok: false, error: `단축키 ${acc} 를 등록할 수 없습니다 (다른 프로그램이 사용 중일 수 있어요)` };
}

// ---------------------------------------------------------------- 트레이
function createTray() {
  try {
    const icon =
      process.platform === 'darwin'
        ? nativeImage.createFromPath(path.join(ASSETS, 'trayTemplate.png'))
        : nativeImage.createFromPath(path.join(ASSETS, 'tray.png'));
    if (process.platform === 'darwin') icon.setTemplateImage(true);
    tray = new Tray(icon);
    tray.setToolTip('Daily Memo');
    const menu = () =>
      Menu.buildFromTemplate([
        { label: `빠른 메모${settings.quickShortcut ? '  (' + settings.quickShortcut.replace('CommandOrControl', process.platform === 'darwin' ? '⌘' : 'Ctrl') + ')' : ''}`, click: showQuick },
        { label: '오늘 메모 열기', click: () => showMain(true) },
        { type: 'separator' },
        { label: '종료', click: () => app.quit() },
      ]);
    tray.setContextMenu(menu());
    tray.on('click', () => (process.platform === 'darwin' ? null : showMain()));
    tray.refreshMenu = () => tray.setContextMenu(menu());
  } catch {
    tray = null; // 트레이를 지원하지 않는 리눅스 데스크톱 등
  }
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: '파일',
      submenu: [
        { label: '빠른 메모', accelerator: settings.quickShortcut || undefined, registerAccelerator: false, click: showQuick },
        { type: 'separator' },
        isMac ? { role: 'close', label: '창 닫기' } : { role: 'quit', label: '종료' },
      ],
    },
    { role: 'editMenu', label: '편집' },
    { role: 'viewMenu', label: '보기' },
    { role: 'windowMenu', label: '창' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------------------------------------------------------------- 내보내기
const safeName = (s) => String(s || 'memo').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
const assetNames = (s) => [...new Set((s.match(/memo:\/\/asset\/[a-zA-Z0-9_-]+\.(?:png|jpe?g|gif|webp)/gi) || []).map((u) => u.slice(13)))];

function exportHtmlDoc(title, bodyHtml, assetUrl) {
  const body = bodyHtml.replace(/memo:\/\/asset\/([a-zA-Z0-9_-]+\.(?:png|jpe?g|gif|webp))/gi, (_m, n) => assetUrl(n));
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
body{font-family:${settings.fontFamily};font-size:${settings.fontSize}px;line-height:1.7;color:#23211e;max-width:780px;margin:40px auto;padding:0 24px}
h1.doc-title{font-size:1.6em;border-bottom:1px solid #ddd;padding-bottom:.3em}
img{max-width:100%}hr{border:0;border-top:1px solid #ddd}
ul.checklist{list-style:none;padding-left:.2em}ul.checklist li::before{content:"☐ "}ul.checklist li[data-done="1"]::before{content:"☑ "}
ul.checklist li[data-done="1"]{color:#999;text-decoration:line-through}
pre,code{background:#f3f1ec;border-radius:4px;padding:1px 4px}pre{padding:10px;overflow:auto}
blockquote{border-left:3px solid #ddd;margin:0;padding-left:12px;color:#666}
</style></head><body><h1 class="doc-title">${esc(title)}</h1>${body}</body></html>`;
}

async function exportNote({ title, html, markdown, kind }) {
  const ext = { md: 'md', pdf: 'pdf', html: 'html' }[kind];
  const r = await dialog.showSaveDialog(win, {
    title: '메모 내보내기',
    defaultPath: path.join(app.getPath('documents'), safeName(title) + '.' + ext),
    filters: [{ name: kind.toUpperCase(), extensions: [ext] }],
  });
  if (r.canceled || !r.filePath) return { canceled: true };
  const out = r.filePath;

  if (kind === 'md') {
    // 이미지는 "<파일명>_images" 폴더로 복사하고 상대경로로 바꾼다
    const names = assetNames(markdown);
    const imgDir = out.replace(/\.md$/i, '') + '_images';
    if (names.length) fs.mkdirSync(imgDir, { recursive: true });
    for (const n of names) {
      const src = store.attachmentPath(n);
      if (src && fs.existsSync(src)) fs.copyFileSync(src, path.join(imgDir, n));
    }
    const rel = encodeURI(path.basename(imgDir));
    fs.writeFileSync(out, markdown.replace(/memo:\/\/asset\//g, rel + '/'));
  } else if (kind === 'html') {
    // 이미지까지 한 파일에 담는다
    const doc = exportHtmlDoc(title, html, (n) => {
      const p = store.attachmentPath(n);
      if (!p || !fs.existsSync(p)) return '';
      const mime = n.endsWith('.png') ? 'image/png' : n.endsWith('.gif') ? 'image/gif' : n.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
      return `data:${mime};base64,${fs.readFileSync(p).toString('base64')}`;
    });
    fs.writeFileSync(out, doc);
  } else {
    const tmp = path.join(os.tmpdir(), `daily-memo-export-${Date.now()}.html`);
    fs.writeFileSync(tmp, exportHtmlDoc(title, html, (n) => pathToFileURL(store.attachmentPath(n) || '').href));
    const pw = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
    try {
      await pw.loadFile(tmp);
      const pdf = await pw.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { marginType: 'default' } });
      fs.writeFileSync(out, pdf);
    } finally {
      pw.destroy();
      fs.rmSync(tmp, { force: true });
    }
  }
  shell.showItemInFolder(out);
  return { ok: true, path: out };
}

// 모든 메모를 마크다운 파일로 (renderer 가 변환해서 넘겨준다)
async function exportAll(items) {
  const r = await dialog.showOpenDialog(win, { title: '내보낼 폴더 선택', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return { canceled: true };
  const root = path.join(r.filePaths[0], `DailyMemo-내보내기-${ymd()}`);
  fs.mkdirSync(path.join(root, '날짜별'), { recursive: true });
  fs.mkdirSync(path.join(root, '자주 보는 메모'), { recursive: true });
  const used = new Set();
  for (const it of items) {
    for (const n of assetNames(it.markdown)) used.add(n);
    const dir = it.kind === 'daily' ? '날짜별' : '자주 보는 메모';
    let name = safeName(it.title);
    while (fs.existsSync(path.join(root, dir, name + '.md'))) name += '_';
    fs.writeFileSync(path.join(root, dir, name + '.md'), it.markdown.replace(/memo:\/\/asset\//g, '../images/'));
  }
  if (used.size) fs.mkdirSync(path.join(root, 'images'), { recursive: true });
  for (const n of used) {
    const src = store.attachmentPath(n);
    if (src && fs.existsSync(src)) fs.copyFileSync(src, path.join(root, 'images', n));
  }
  shell.openPath(root);
  return { ok: true, path: root, count: items.length };
}

// ---------------------------------------------------------------- IPC
function registerIpc() {
  const changed = (fn) => (...args) => {
    const r = fn(...args);
    scheduleSyncSoon();
    return r;
  };

  ipcMain.handle('settings:get', () => publicSettings(settings));
  ipcMain.handle('settings:set', (_e, patchIn) => {
    const { copyData, aiProviders, secureKeys, ...patch } = patchIn; // eslint-disable-line no-unused-vars
    const prevDir = settings.dataDir;
    const prevSync = JSON.stringify(settings.sync);
    const prevShortcut = settings.quickShortcut;
    settings = {
      ...settings,
      ...patch,
      sync: patch.sync
        ? {
            ...settings.sync,
            ...patch.sync,
            webdav: { ...settings.sync.webdav, ...(patch.sync.webdav || {}) },
            encryption: { ...settings.sync.encryption, ...(patch.sync.encryption || {}) },
          }
        : settings.sync,
      ai: patch.ai ? mergeAi(settings.ai, patch.ai) : settings.ai,
    };
    saveSettings(settings);
    if (settings.dataDir !== prevDir) {
      if (copyData) {
        for (const sub of ['daily', 'pinned', 'attachments', '.history', '.trash', 'todos.json']) {
          const from = path.join(prevDir, sub);
          if (fs.existsSync(from)) fs.cpSync(from, path.join(settings.dataDir, sub), { recursive: true, force: false, errorOnExist: false });
        }
      }
      store.setDir(settings.dataDir);
    }
    let shortcutError = null;
    if (settings.quickShortcut !== prevShortcut) {
      const r = registerShortcut();
      if (!r.ok) shortcutError = r.error;
      buildMenu();
      if (tray) tray.refreshMenu();
    }
    if (JSON.stringify(settings.sync) !== prevSync || settings.dataDir !== prevDir) restartSyncTimer();
    return { ...publicSettings(settings), shortcutError };
  });

  // ------------------------------------------------------------ AI 에이전트
  // 네트워크 요청은 여기(메인 프로세스)서 한다 → API 키가 화면 쪽으로 가지 않는다
  // 도구 실행은 편집기 상태를 아는 화면 쪽에 맡긴다 (ai:tool → ai:tool-result)
  const aiRuns = new Map();
  const toolWaits = new Map();
  let toolSeq = 0;
  const aiFetch = (url, init) => net.fetch(url, init);
  ipcMain.on('ai:tool-result', (_e, callId, res) => {
    const w = toolWaits.get(callId);
    if (!w) return;
    toolWaits.delete(callId);
    if (res && res.ok) w.resolve(res.result);
    else w.reject(new Error((res && res.error) || '도구 실행 실패'));
  });
  ipcMain.handle('ai:run', async (e, { runId, history, context }) => {
    const sender = e.sender;
    const cfgAll = settings.ai;
    const provider = (context && context.provider) || cfgAll.provider;
    const cfg = { ...(cfgAll.providers[provider] || {}) };
    if (context && context.model) cfg.model = context.model;
    const controller = new AbortController();
    aiRuns.set(runId, controller);
    const send = (ev) => {
      if (!sender.isDestroyed()) sender.send('ai:event', runId, ev);
    };
    const execTool = (name, args) =>
      new Promise((resolve, reject) => {
        if (sender.isDestroyed()) return reject(new Error('창이 닫혔습니다'));
        const callId = `${runId}:${++toolSeq}`;
        toolWaits.set(callId, { resolve, reject });
        const onAbort = () => {
          if (toolWaits.delete(callId)) reject(new Error('사용자가 중단했습니다'));
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });
        sender.send('ai:tool', { runId, callId, name, args, write: AI_WRITE_TOOLS.has(name), confirm: cfgAll.confirmWrites });
      });
    try {
      const r = await ai.runAgent({
        provider,
        cfg,
        system: systemPrompt(context || {}),
        history,
        tools: AI_TOOLS,
        execTool,
        onEvent: send,
        signal: controller.signal,
        fetch: aiFetch,
      });
      return { ok: true, added: r.added, stop: r.stop };
    } catch (err) {
      return { ok: false, error: err.message || String(err), added: err.added || [] };
    } finally {
      aiRuns.delete(runId);
    }
  });
  ipcMain.handle('ai:stop', (_e, runId) => {
    const c = aiRuns.get(runId);
    if (c) c.abort();
    return !!c;
  });
  ipcMain.handle('ai:models', async (_e, provider, override = {}) => {
    const cfg = { ...(settings.ai.providers[provider] || {}) };
    if (override.baseUrl !== undefined) cfg.baseUrl = override.baseUrl;
    if (override.apiKey) cfg.apiKey = override.apiKey;
    try {
      return { ok: true, models: await ai.listModels({ provider, cfg, fetch: aiFetch }) };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('daily:list', () => store.listDaily());
  ipcMain.handle('daily:read', (_e, date) => store.readDaily(date));
  ipcMain.handle('daily:search', (_e, q) => store.searchDaily(q));
  ipcMain.handle('daily:previews', (_e, dates) => Object.fromEntries(dates.map((d) => [d, store.dailyPreview(d)])));
  ipcMain.handle('daily:write', changed((_e, date, content, format, opts) => store.writeDaily(date, content, format, opts)));
  ipcMain.handle('daily:append', changed((_e, date, piece) => store.appendDaily(date, piece, settings.defaultFormat)));

  ipcMain.handle('pinned:list', () => store.listPinned());
  ipcMain.handle('pinned:read', (_e, id) => store.readPinned(id));
  ipcMain.handle('pinned:write', changed((_e, note, opts) => store.writePinned(note, opts)));
  ipcMain.handle('pinned:delete', changed((_e, id) => store.deletePinned(id)));

  ipcMain.handle('todos:get', () => store.readTodos());
  ipcMain.handle('todos:set', changed((_e, todos) => store.writeTodos(todos)));

  ipcMain.handle('history:list', (_e, kind, key) => store.listHistory(kind, key));
  ipcMain.handle('history:read', (_e, id) => store.readHistory(id));
  ipcMain.handle('trash:list', () => store.listTrash());
  ipcMain.handle('trash:restore', changed((_e, id) => store.restoreTrash(id)));
  ipcMain.handle('trash:purge', (_e, id) => store.purgeTrash({ id }));

  ipcMain.handle('asset:save', changed((_e, bytes, ext) => store.saveAttachment(Buffer.from(bytes), ext)));

  ipcMain.handle('export:note', (_e, data) => exportNote(data));
  ipcMain.handle('export:all', (_e, items) => exportAll(items));

  ipcMain.handle('dialog:pickFolder', async (_e, title) => {
    const r = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('shell:openDataDir', () => shell.openPath(settings.dataDir));

  ipcMain.handle('sync:now', () => runSync());
  ipcMain.handle('sync:test', async (_e, cfg) => {
    try {
      return await testConnection(cfg);
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  ipcMain.handle('sync:detect', () => detectCloudFolders());

  ipcMain.handle('quick:submit', async (_e, text) => {
    await addQuickMemo(text);
    if (quickWin && !quickWin.isDestroyed()) quickWin.hide();
  });
  ipcMain.handle('quick:cancel', () => quickWin && !quickWin.isDestroyed() && quickWin.hide());
  ipcMain.handle('quick:open-main', () => {
    if (quickWin && !quickWin.isDestroyed()) quickWin.hide();
    showMain(true);
  });
}

// ---------------------------------------------------------------- 시작
// 붙여넣은 이미지를 memo://asset/<이름> 으로 보여주기 위한 사용자 정의 프로토콜
protocol.registerSchemesAsPrivileged([{ scheme: 'memo', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMain());

  app.whenReady().then(() => {
    settings = loadSettings();
    store = new Store(settings.dataDir);

    protocol.handle('memo', (req) => {
      const u = new URL(req.url);
      const p = u.hostname === 'asset' ? store.attachmentPath(decodeURIComponent(u.pathname.slice(1))) : null;
      if (!p || !fs.existsSync(p)) return new Response('not found', { status: 404 });
      return net.fetch(pathToFileURL(p).href);
    });

    buildMenu();
    registerIpc();
    createWindow();
    createTray();
    const sc = registerShortcut();
    if (!sc.ok) win.webContents.once('did-finish-load', () => win.webContents.send('app:toast', sc.error));

    app.on('activate', () => showMain());
  });

  // 종료 직전: 편집 내용 저장 → 한 번 더 동기화
  let finalDone = false;
  app.on('before-quit', (e) => {
    quitting = true;
    if (finalDone || !settings) return;
    e.preventDefault();
    finalDone = true;
    const work = (async () => {
      await requestFlush();
      if (settings.sync.enabled) await runSync();
    })();
    Promise.race([work, new Promise((r) => setTimeout(r, 6000))]).finally(() => app.quit());
  });

  app.on('will-quit', () => globalShortcut.unregisterAll());

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !(settings.closeToTray && tray)) app.quit();
  });
}
