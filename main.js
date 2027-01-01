const {
  app, BrowserWindow, ipcMain, dialog, safeStorage, nativeTheme, shell, Menu, Tray,
  globalShortcut, protocol, net, nativeImage, screen, Notification, powerMonitor,
} = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { Store, writeAtomic } = require('./lib/store');
const { syncOnce, testConnection, detectCloudFolders } = require('./lib/sync');
const { runBackup } = require('./lib/backup');
const { CloudSync, auth: cloudAuth } = require('./lib/cloud');
const { scanImages, cleanImages } = require('./lib/images');
const { quickEntry } = require('./lib/quick');
const Recur = require('./src/js/recur');

// 리눅스: Chromium 은 GNOME · KDE 같은 큰 데스크톱에서만 키링을 찾는다. i3 · sway 등에서는 키링이 켜져 있어도
// 쓰지 않아서 로그인 정보를 저장하지 못한다(껐다 켜면 다시 로그인) → 직접 지정한다. 키링이 없으면 전과 같다
if (process.platform === 'linux' && !app.commandLine.hasSwitch('password-store')) {
  const known = /^(gnome.*|unity|x-cinnamon|cinnamon|deepin|pantheon|xfce|ukui|kde)$/i;
  if (!(process.env.XDG_CURRENT_DESKTOP || '').split(':').some((d) => known.test(d))) {
    app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
  }
}

// 제목 줄: 윈도우와 리눅스 데스크톱에서는 따로 두지 않고 앱 화면 맨 윗줄에 창 단추만 얹는다 (맥은 createWindow 참고).
// i3 · sway 처럼 창을 바둑판으로 나누는 환경은 창 단추가 필요 없고 테두리를 직접 그리므로 그대로 둔다
const OVERLAY = process.platform === 'win32'
  || (process.platform === 'linux'
    && (process.env.XDG_CURRENT_DESKTOP || '').split(':').some((d) => /^(gnome.*|unity|x-cinnamon|cinnamon|deepin|pantheon|xfce|ukui|kde|mate|budgie|lxqt|lxde|cosmic)$/i.test(d)));
const TITLE_H = 48;
const titleBarOverlay = (dark) => ({ color: '#00000000', symbolColor: dark ? '#c9ccd3' : '#4a4842', height: TITLE_H });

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
  alarms: true, // 시간을 붙인 할 일 알림
  template: {
    enabled: false,
    default: '## 오늘의 목표\n\n\n## 메모\n\n\n## 회고\n',
    days: {}, // 요일별 양식 ('0'=일 … '6'=토). 비어 있으면 기본 양식
  },
  backup: { enabled: false, dir: '', keep: 30, last: 0 },
  lock: { enabled: false, idleMin: 10, salt: '', hash: '' },
  autoUpdate: true,
  // Daily Memo 클라우드 (유료 · 실시간). token / vault / code 는 OS 보안 저장소로 암호화해 저장
  // code: 가입하고 아직 보관했다고 하지 않은 복구 코드 (그 사이 앱이 꺼지면 다시 보여 준다)
  cloud: { enabled: false, server: '', email: '', token: '', vault: '', code: '' },
};
const NESTED = ['template', 'backup', 'lock', 'cloud'];
const CLOUD_SECRETS = ['token', 'vault', 'code'];

// 민감한 값은 OS 보안 저장소(키체인/DPAPI/libsecret)로 암호화해서 settings.json 에 저장
const SECRETS = [
  ['webdav', 'password'],
  ['encryption', 'passphrase'],
];

// 로그인을 이 컴퓨터에 저장할 수 있는지. 키링이 없을 수 있는 리눅스와, 이미 로그인해서 쓰고 있을 때만 묻는다.
// 맥에서는 물어보는 것만으로 키체인을 열게 되어, 로그인도 안 한 사람에게 업데이트할 때마다 암호를 묻는 창이 뜬다
const canSaveSecrets = (s) => (process.platform !== 'linux' && !s.cloud.enabled) || safeStorage.isEncryptionAvailable();
// 화면 쪽에 넘기는 설정: 잠금 PIN 해시는 빼고
function publicSettings(s) {
  const { salt, hash, ...lock } = s.lock;
  return {
    ...s,
    lock: { ...lock, hasPin: !!hash },
    cloud: { enabled: s.cloud.enabled, server: s.cloud.server, email: s.cloud.email, codeLeft: !!(s.cloud.enabled && s.cloud.code), canSave: canSaveSecrets(s) },
    canAutoInstall: canAutoInstall(),
    updateBlock: process.platform === 'darwin' ? macBlock() : '',
    titleOverlay: OVERLAY,
    version: app.getVersion(),
  };
}

// ---------------------------------------------------------------- 설정
// 이번 실행에서 OS 보안 저장소가 잠겨 있어 풀지 못한 값. 지우지 않고 그대로 두었다가 다시 저장한다
// (리눅스 키링이 늦게 뜨는 경우 등 — 지워 버리면 다음 실행부터 로그아웃된 것처럼 된다)
const lockedSecrets = {};
function loadSettings() {
  let s = {};
  try {
    s = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch {
    // 파일이 깨졌으면 원본을 남겨 두고 기본값으로 시작한다
    try {
      if (fs.existsSync(SETTINGS_FILE)) fs.copyFileSync(SETTINGS_FILE, `${SETTINGS_FILE}.broken-${Date.now()}`);
    } catch {}
  }
  for (const k of Object.keys(lockedSecrets)) delete lockedSecrets[k];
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
  };
  for (const k of NESTED) merged[k] = { ...DEFAULT_SETTINGS[k], ...(s[k] || {}) };
  for (const key of CLOUD_SECRETS) {
    const enc = merged.cloud[key + 'Enc'];
    delete merged.cloud[key + 'Enc'];
    merged.cloud[key] = '';
    if (enc) {
      try {
        merged.cloud[key] = safeStorage.decryptString(Buffer.from(enc, 'base64'));
      } catch {
        lockedSecrets['cloud.' + key] = enc;
      }
    }
  }
  // 로그인 정보가 없으면 끈다. 풀지 못했을 뿐이면 켜 둔 채로 두고 연결만 하지 않는다 (startCloud)
  const cloudLocked = lockedSecrets['cloud.token'] || lockedSecrets['cloud.vault'];
  if (merged.cloud.enabled && !cloudLocked && !(merged.cloud.token && merged.cloud.vault)) merged.cloud.enabled = false;
  for (const [grp, key] of SECRETS) {
    const o = merged.sync[grp];
    if (o[key + 'Enc']) {
      try {
        o[key] = safeStorage.decryptString(Buffer.from(o[key + 'Enc'], 'base64'));
      } catch {
        o[key] = '';
        lockedSecrets[`${grp}.${key}`] = o[key + 'Enc'];
      }
      delete o[key + 'Enc'];
    }
  }
  return merged;
}

function saveSettings(s) {
  const copy = JSON.parse(JSON.stringify(s));
  // 클라우드 로그인 정보는 암호화할 수 있을 때만 저장 (안 되면 다음 실행 때 다시 로그인)
  for (const key of CLOUD_SECRETS) {
    const v = copy.cloud[key];
    delete copy.cloud[key];
    if (!v && lockedSecrets['cloud.' + key]) copy.cloud[key + 'Enc'] = lockedSecrets['cloud.' + key];
    else if (v && safeStorage.isEncryptionAvailable()) copy.cloud[key + 'Enc'] = safeStorage.encryptString(v).toString('base64');
  }
  for (const [grp, key] of SECRETS) {
    const kept = lockedSecrets[`${grp}.${key}`];
    if (kept && !copy.sync[grp][key]) copy.sync[grp][key + 'Enc'] = kept;
  }
  for (const [grp, key] of SECRETS) {
    const o = copy.sync[grp];
    if (o[key] && safeStorage.isEncryptionAvailable()) {
      o[key + 'Enc'] = safeStorage.encryptString(o[key]).toString('base64');
      delete o[key];
    }
  }
  fs.mkdirSync(USER_DIR, { recursive: true });
  writeAtomic(SETTINGS_FILE, JSON.stringify(copy, null, 2));
}

const NOTE_DIRS = ['daily', 'pinned', 'attachments', '.history', '.trash'];
// 저장 폴더 안에서 앱이 쓰는 폴더(daily 등)이거나 그 안쪽인지
const insideNotes = (root, dir) => NOTE_DIRS.some((sub) => {
  const rel = path.relative(path.join(root, sub), dir);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
});
// 저장 폴더를 옮길 때: 새 폴더에 없는 파일만 복사한다. 도중에 실패해도 반쪽 파일이 남지 않는다
function copyNotes(from, to) {
  const copy = (rel) => {
    const src = path.join(from, rel);
    const dst = path.join(to, rel);
    if (!fs.existsSync(src)) return;
    if (fs.statSync(src).isDirectory()) {
      fs.mkdirSync(dst, { recursive: true });
      for (const name of fs.readdirSync(src)) copy(path.join(rel, name));
    } else if (!fs.existsSync(dst) && !/\.tmp-\d+$/.test(rel)) writeAtomic(dst, fs.readFileSync(src), { flush: false });
  };
  for (const sub of [...NOTE_DIRS, 'todos.json', 'recurring.json']) copy(sub);
}

function checkWritable(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const probe = path.join(dir, `.write-test-${process.pid}`);
  fs.writeFileSync(probe, '');
  fs.rmSync(probe, { force: true });
}

// 저장 폴더를 열지 못하면(외장 드라이브가 빠짐, 권한 없음) 까만 오류 창 대신 어떻게 할지 묻는다
function openStore() {
  for (;;) {
    try {
      const st = new Store(settings.dataDir);
      st.extraRefs = () => JSON.stringify(settings.template);
      return st;
    } catch (e) {
      const pick = dialog.showMessageBoxSync({
        type: 'warning',
        title: 'Daily Memo',
        message: '메모 저장 폴더를 열 수 없어요',
        detail: `${settings.dataDir}\n\n외장 드라이브나 네트워크 폴더라면 연결한 뒤 다시 시도해 주세요. 메모가 지워진 것은 아니에요.\n(${e.code || e.message})`,
        buttons: ['다시 시도', '다른 폴더 고르기', '종료'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      });
      if (pick === 2) return null;
      if (pick === 1) {
        const dir = (dialog.showOpenDialogSync({ title: '메모 저장 폴더', properties: ['openDirectory', 'createDirectory'] }) || [])[0];
        if (dir) {
          settings.dataDir = dir;
          saveSettings(settings);
        }
      }
    }
  }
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
let lastSyncWarn = '';
// 알림은 차례로 하나씩. 화면이 열리는 중이거나 창이 트레이에 숨어 있으면 보일 때까지 모아 둔다 (최근 5개)
const toasts = [];
let toastTimer = null;
function toast(msg) {
  if (!toasts.includes(msg)) toasts.push(msg);
  toasts.splice(0, toasts.length - 5);
  nextToast();
}
function nextToast() {
  if (toastTimer || !toasts.length || !win || win.isDestroyed() || !win.isVisible() || win.webContents.isLoading()) return;
  const msg = toasts.shift();
  win.webContents.send('app:toast', msg);
  toastTimer = setTimeout(() => {
    toastTimer = null;
    nextToast();
  }, Math.max(3000, msg.length * 75)); // 화면에 떠 있는 시간(util.js)보다 조금 길게
}
// 안전장치로 멈췄을 때는 상태 칩 툴팁만으로는 놓치기 쉬워서 한 번 알려 준다
function warnSync(msg) {
  if (!msg || msg === lastSyncWarn) return;
  lastSyncWarn = msg;
  toast(msg);
}
let syncResume = false; // 동기화를 방금 다시 켰음 → 안전장치에 걸려도 지우지 않고 다시 합친다

function sendStatus(status) {
  if (win && !win.isDestroyed()) win.webContents.send('sync:status', status);
}

// 안 쓰는 이미지 정리 (lib/images.js)
const imageCtx = () => {
  if (settings.cloud.enabled && !cloud) throw new Error('클라우드에 다시 로그인한 뒤에 정리할 수 있어요.');
  return { store, cloud };
};
async function runImageClean(opts) {
  await requestFlush(); // 아직 저장 전인 글이 있으면 먼저 저장
  const files = settings.sync.enabled && !settings.cloud.enabled;
  if (files) {
    // 다른 기기의 메모를 먼저 받아야 무엇이 안 쓰이는지 안다
    const r = await runSync();
    if (r.queued || r.later) throw new Error('동기화 중이에요. 잠시 뒤 다시 해 주세요.');
    if (r.error || r.failed) throw new Error('동기화가 끝나지 않아서 지우지 않았어요. 동기화 상태를 확인해 주세요.');
  }
  const out = await cleanImages({ ...imageCtx(), history: !!(opts && opts.history) });
  if (files) scheduleSyncSoon();
  return out;
}

async function runSync() {
  if (!settings.sync.enabled || settings.cloud.enabled) return { skipped: true };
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
      resume: syncResume,
      log: (m) => errors.push(m),
      hooks: {
        beforeOverwrite: (rel) => store.snapshotFile(rel),
        keepVersion: (rel, text) => store.keepVersion(rel, text),
        beforeDelete: (rel) => store.trashFile(rel),
        imageRefs: () => store.imageRefs(),
      },
    });
    syncResume = false;
    if (res.held) warnSync(errors[errors.length - 1]);
    else lastSyncWarn = '';
    sendStatus({ state: errors.length ? 'error' : 'ok', at: Date.now(), ...res, error: errors[0] });
    if (res.changedLocal.length && win && !win.isDestroyed()) win.webContents.send('data:changed', res.changedLocal);
    return { ...res, failed: errors.length };
  } catch (e) {
    if (e.code === 'REMOTE_EMPTY' || e.code === 'LOCAL_EMPTY' || /동기화 폴더를 찾을 수 없어요/.test(e.message)) warnSync(e.message);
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
  if (settings.sync.enabled && !settings.cloud.enabled) {
    const min = Math.max(1, Number(settings.sync.intervalMin) || 5);
    syncTimer = setInterval(runSync, min * 60 * 1000);
    runSync();
  } else {
    sendStatus({ state: 'off' });
  }
}

// ---------------------------------------------------------------- Daily Memo 클라우드 (실시간)
let cloud = null;
let cloudStatus = { state: 'off' };
const CLOUD_DIR = path.join(USER_DIR, 'cloud');
const deviceName = () => {
  const osName = { darwin: 'Mac', win32: 'Windows', linux: 'Linux' }[process.platform] || process.platform;
  return `${os.hostname()} (${osName})`.slice(0, 80);
};
// 같은 기기에서 다시 로그인하면 서버가 예전 로그인을 정리하게 하는 값.
// 설정 폴더를 다른 컴퓨터로 복사해도 겹치지 않게 컴퓨터 이름을 섞는다 (서버는 해시만 본다)
function deviceInfo() {
  const f = path.join(USER_DIR, 'device-id');
  let id = '';
  try {
    id = fs.readFileSync(f, 'utf8').trim();
  } catch {}
  if (!id) {
    id = crypto.randomBytes(16).toString('hex');
    try {
      fs.writeFileSync(f, id);
    } catch {}
  }
  return { device: deviceName(), deviceKey: crypto.createHash('sha256').update(id + '|' + os.hostname()).digest('hex').slice(0, 32) };
}
function sendCloudStatus(s) {
  cloudStatus = s;
  if (win && !win.isDestroyed()) win.webContents.send('cloud:status', s);
}
function startCloud() {
  stopCloud();
  const c = settings.cloud;
  if (c.enabled && !(c.token && c.vault)) {
    return sendCloudStatus({ state: 'loggedout', error: '저장해 둔 로그인 정보를 컴퓨터의 보안 저장소(키링)에서 읽지 못했어요. 앱을 껐다 켜거나, 설정 → Daily Memo 클라우드에서 다시 로그인해 주세요. 메모는 이 기기에 그대로 있어요.' });
  }
  if (!c.enabled) return sendCloudStatus({ state: 'off' });
  cloud = new CloudSync({
    store,
    baseDir: CLOUD_DIR,
    account: { server: c.server, email: c.email, token: c.token, vaultKey: Buffer.from(c.vault, 'base64') },
    log: (m) => console.warn(m),
  });
  store.onChange = (rel) => cloud && cloud.onLocalChange(rel);
  store.mergeHook = (...a) => (cloud ? cloud.merge(...a) : null);
  cloud.on('changed', (rels) => {
    if (win && !win.isDestroyed()) win.webContents.send('data:changed', rels);
  });
  cloud.on('status', sendCloudStatus);
  cloud.on('notice', toast); // 꼭 알려야 하는 것 (너무 커서 못 올림, 사라진 메모를 다시 받음 …)
  cloud.start();
  sendCloudStatus(cloud.status());
}
function stopCloud({ wipe = false } = {}) {
  if (store) {
    store.onChange = null;
    store.mergeHook = null;
  }
  if (cloud) {
    if (wipe) cloud.wipe();
    else cloud.stop();
    cloud = null;
  }
}
const leaveCloud = (run) => (cloud ? cloud.leave(run) : run());
const cloudAccount = () => ({ ...settings.cloud, vaultKey: settings.cloud.vault ? Buffer.from(settings.cloud.vault, 'base64') : null });
// 로그인/가입/복구 성공 → 저장하고 연결 (파일 동기화는 끈다: 둘을 같이 쓰면 서로 덮어씀)
const forgetLockedCloud = () => {
  for (const key of CLOUD_SECRETS) delete lockedSecrets['cloud.' + key];
};
function useCloudAccount(r) {
  forgetLockedCloud();
  settings.cloud = { enabled: true, server: r.server, email: r.email, token: r.token, vault: r.vaultKey.toString('base64'), code: r.recoveryCode || '' };
  if (settings.sync.enabled) settings.sync.enabled = false;
  saveSettings(settings);
  restartSyncTimer();
  startCloud();
  if (win && !win.isDestroyed()) win.webContents.send('settings:changed', publicSettings(settings));
  return { user: r.user, settings: publicSettings(settings), recoveryCode: r.recoveryCode };
}
function cloudSignedOut() {
  stopCloud({ wipe: true });
  forgetLockedCloud();
  settings.cloud = { ...DEFAULT_SETTINGS.cloud, server: settings.cloud.server, email: settings.cloud.email };
  saveSettings(settings);
  sendCloudStatus({ state: 'off' });
  if (win && !win.isDestroyed()) win.webContents.send('settings:changed', publicSettings(settings));
  return publicSettings(settings);
}
// 화면으로 오류를 넘길 때: 메시지만
const cloudCall = (fn) => async (_e, ...a) => {
  try {
    return { ok: true, ...(await fn(...a)) };
  } catch (e) {
    return { ok: false, error: e.message, code: e.code };
  }
};

const oauthPending = new Map(); // id -> { server, secret, ticket, kdf, account }
// 브라우저 뒤에 있는 앱 창을 앞으로 (윈도우는 focus 만으로는 작업 표시줄만 깜빡인다)
function raiseMain() {
  showMain();
  if (!win || win.isDestroyed()) return;
  win.setAlwaysOnTop(true);
  win.focus();
  win.setAlwaysOnTop(false);
  if (process.platform === 'darwin') app.focus({ steal: true });
}

function registerCloudIpc() {
  ipcMain.handle('cloud:status', () => (cloud ? cloud.status() : { ...cloudStatus, server: settings.cloud.server, email: settings.cloud.email }));
  ipcMain.handle('cloud:register', cloudCall(async ({ server, email, password, emailCode }) =>
    useCloudAccount(await cloudAuth.register({ server, email, password, emailCode, ...deviceInfo() }))));
  ipcMain.handle('cloud:providers', cloudCall(({ server }) => cloudAuth.providers({ server })));
  ipcMain.handle('cloud:emailCode', cloudCall(({ server, email }) => cloudAuth.emailCode({ server, email })));
  // 소셜 로그인: 브라우저에서 로그인 → 앱은 결과를 기다린다 → 메모 잠금 비밀번호로 마무리
  ipcMain.handle('cloud:oauthStart', cloudCall(async ({ server, provider }) => {
    const b = cloudAuth.oauthBegin({ server, provider, device: deviceName() });
    const id = crypto.randomBytes(8).toString('hex');
    oauthPending.clear(); // 한 번에 하나만
    oauthPending.set(id, b);
    await shell.openExternal(b.url);
    return { id };
  }));
  ipcMain.handle('cloud:oauthPoll', cloudCall(async ({ id }) => {
    const o = oauthPending.get(id);
    if (!o) return { status: 'expired' };
    const r = await cloudAuth.oauthPoll(o);
    if (r.status === 'done') {
      Object.assign(o, { ticket: r.ticket, kdf: r.kdf, account: r.account, email: r.email });
      raiseMain(); // 브라우저에서 돌아오지 않아도 앱이 앞으로 나와 바로 이어서 하게
    }
    if (r.status !== 'pending' && r.status !== 'done') oauthPending.delete(id);
    return { status: r.status, account: r.account, email: r.email, name: r.name };
  }));
  ipcMain.handle('cloud:oauthFinish', cloudCall(async ({ id, password }) => {
    const o = oauthPending.get(id);
    if (!o || !o.ticket) throw new Error('로그인 시간이 지났어요. 처음부터 다시 해 주세요.');
    const r = await cloudAuth[o.account === 'new' ? 'oauthRegister' : 'oauthLogin']({ ...o, password, ...deviceInfo() });
    oauthPending.delete(id);
    return useCloudAccount(r);
  }));
  ipcMain.handle('cloud:oauthCancel', () => (oauthPending.clear(), true));
  ipcMain.handle('cloud:login', cloudCall(async ({ server, email, password }) =>
    useCloudAccount(await cloudAuth.login({ server, email, password, ...deviceInfo() }))));
  ipcMain.handle('cloud:recover', cloudCall(async ({ server, email, code, password }) =>
    useCloudAccount(await cloudAuth.recover({ server, email, code, password, ...deviceInfo() }))));
  ipcMain.handle('cloud:logout', cloudCall(async () => {
    if (cloud) await cloud.flush(2000);
    if (settings.cloud.token) await leaveCloud(() => cloudAuth.logout(cloudAccount()));
    return { settings: cloudSignedOut() };
  }));
  // 복구 코드를 보관했다고 하기 전에 앱이 꺼졌으면 다시 보여 준다
  ipcMain.handle('cloud:codeLeft', () => settings.cloud.code);
  ipcMain.handle('cloud:codeSeen', () => {
    settings.cloud.code = '';
    saveSettings(settings);
    return true;
  });
  ipcMain.handle('cloud:me', cloudCall(async () => {
    const r = await cloudAuth.me(cloudAccount());
    if (cloud) cloud.setUser(r.user);
    return r;
  }));
  ipcMain.handle('cloud:password', cloudCall(async ({ current, password }) => {
    await cloudAuth.changePassword({ ...cloudAccount(), current, password });
    return {};
  }));
  ipcMain.handle('cloud:sessions', cloudCall(() => cloudAuth.sessions(cloudAccount())));
  ipcMain.handle('cloud:billing', cloudCall(() => cloudAuth.billing(cloudAccount())));
  // 결제 페이지는 브라우저에서 연다 (같은 서버 주소일 때만)
  ipcMain.handle('cloud:subscribe', cloudCall(async () => {
    const acc = cloudAccount();
    const { url } = await cloudAuth.billingLink(acc);
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol) || u.hostname !== new URL(acc.server).hostname) throw new Error('결제 주소가 서버 주소와 달라요.');
    await shell.openExternal(u.href);
    return {};
  }));
  // 관리자 계정: 서버 관리 화면을 브라우저에서 연다 (같은 서버의 /admin/ 일 때만)
  ipcMain.handle('cloud:admin', cloudCall(async () => {
    const acc = cloudAccount();
    const { url } = await cloudAuth.adminLink(acc);
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol) || u.hostname !== new URL(acc.server).hostname || !u.pathname.startsWith('/admin/')) throw new Error('관리 화면 주소가 서버 주소와 달라요.');
    await shell.openExternal(u.href);
    return {};
  }));
  // 링크 공유 (구독자 전용)
  const needCloud = () => {
    if (!cloud) throw new Error('Daily Memo 클라우드에 로그인해야 공유할 수 있어요.');
    return cloud;
  };
  ipcMain.handle('cloud:shares', cloudCall(async () => ({ shares: await needCloud().shares() })));
  ipcMain.handle('cloud:share', cloudCall(async (arg) => ({ share: await needCloud().share(arg) })));
  ipcMain.handle('cloud:shareUpdate', cloudCall(async (arg) => ({ share: await needCloud().shareUpdate(arg) })));
  ipcMain.handle('cloud:shareExpiry', cloudCall(async ({ id, expires }) => ({ share: await needCloud().shareExpiry(id, expires) })));
  ipcMain.handle('cloud:unshare', cloudCall(async (id) => (await needCloud().unshare(id), {})));
  ipcMain.handle('cloud:revoke', cloudCall(async (id) => (await cloudAuth.revoke(cloudAccount(), id), {})));
  ipcMain.handle('cloud:delete', cloudCall(async ({ password }) => {
    await leaveCloud(() => cloudAuth.deleteAccount({ ...cloudAccount(), password }));
    return { settings: cloudSignedOut() };
  }));
  ipcMain.handle('cloud:reconnect', () => (cloud && cloud.reconnectNow(), true));
  // 복구 코드를 텍스트 파일로 저장
  ipcMain.handle('cloud:saveCode', async (_e, text) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: 'DailyMemo-복구코드.txt', filters: [{ name: '텍스트', extensions: ['txt'] }] });
    if (r.canceled || !r.filePath) return false;
    fs.writeFileSync(r.filePath, String(text));
    return true;
  });
}

// ---------------------------------------------------------------- 할 일 알림 · 반복 할 일
// 1분마다: 오늘의 반복 할 일을 만들고, 시간이 된 할 일을 알린다 (창이 숨겨져 있어도 동작)
const notified = new Set();
let alarmTimer = null;
const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

function tickTodos() {
  if (!store) return;
  const now = new Date();
  const today = ymd(now);
  let todos;
  try {
    todos = store.readTodos();
    if (Recur.materialize(todos, store.readRecurring(), today)) {
      store.writeTodos(todos);
      scheduleSyncSoon();
      if (win && !win.isDestroyed()) win.webContents.send('data:changed', ['todos.json']);
    }
  } catch {
    return;
  }
  if (!settings.alarms || !Notification.isSupported()) return;
  const cur = hhmm(now);
  const since = hhmm(new Date(now.getTime() - 10 * 60 * 1000)); // 앱이 늦게 켜져도 10분 안이면 알림
  for (const t of todos) {
    if (t.done || !t.time || t.date !== today) continue;
    if (t.time > cur || (since < cur && t.time < since)) continue;
    const key = `${t.id}|${t.date}|${t.time}`;
    if (notified.has(key)) continue;
    notified.add(key);
    const n = new Notification({ title: `할 일 · ${t.time}`, body: t.text, icon: path.join(ASSETS, 'icon.png') });
    n.on('click', () => showMain(true));
    n.show();
  }
}

function startAlarms() {
  clearInterval(alarmTimer);
  tickTodos();
  // 분이 바뀌는 시점에 맞춰 돈다
  setTimeout(() => {
    tickTodos();
    alarmTimer = setInterval(tickTodos, 60 * 1000);
  }, 60 * 1000 - (Date.now() % 60000) + 500);
}

// ---------------------------------------------------------------- 자동 백업
let backupTimer = null;
let backingUp = null; // 한 번에 하나만
let backupWarned = ''; // 외장 드라이브가 빠져 있는 동안 한 시간마다 같은 알림이 뜨지 않게
const backupErrorKo = (e) => {
  if (e.code === 'ENOSPC') return '백업 폴더의 저장 공간이 부족해요.';
  if (!/^E[A-Z]+$/.test(e.code || '')) return e.message;
  if (String(e.path || '').startsWith(settings.dataDir + path.sep)) return `메모 파일을 읽지 못했어요 (${e.code}).`;
  return `백업 폴더에 쓸 수 없어요. 외장 드라이브라면 연결돼 있는지 확인해 주세요 (${e.code}).`;
};
const doBackup = (opts) => (backingUp ||= backup(opts).finally(() => (backingUp = null)));
async function backup(opts = {}) {
  const b = { ...settings.backup, ...opts };
  const r = await runBackup({ dataDir: settings.dataDir, backupDir: b.dir, keep: Math.max(1, Number(b.keep) || 30) });
  backupWarned = '';
  settings.backup = { ...settings.backup, last: Date.now() };
  saveSettings(settings);
  if (win && !win.isDestroyed()) win.webContents.send('backup:done', { last: settings.backup.last, file: r.file });
  return r;
}
function scheduleBackup(delay = 60 * 1000) {
  clearTimeout(backupTimer);
  const me = (backupTimer = setTimeout(async () => {
    const b = settings.backup;
    if (b.enabled && b.dir && Date.now() - (b.last || 0) > 23 * 3600 * 1000) {
      try {
        await requestFlush();
        await doBackup();
      } catch (e) {
        const msg = '자동 백업을 하지 못했어요. ' + backupErrorKo(e);
        if (msg !== backupWarned && (e.code !== 'empty' || b.last)) toast(msg); // 아직 메모를 하나도 안 썼으면 조용히
        backupWarned = msg;
      }
    }
    if (backupTimer === me) scheduleBackup(3600 * 1000); // 1시간마다 확인, 하루에 한 번 백업
  }, delay));
}

// ---------------------------------------------------------------- 앱 잠금
// 화면만 가리는 잠금이다 (메모 파일 자체를 암호화하지는 않는다)
const pinHash = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
let pinFails = 0;
let pinWaitUntil = 0;
async function verifyPin(pin) {
  const l = settings.lock;
  if (!l.enabled || !l.hash) return { ok: true };
  if (Date.now() < pinWaitUntil) return { ok: false, wait: Math.ceil((pinWaitUntil - Date.now()) / 1000) };
  const ok = crypto.timingSafeEqual(Buffer.from(pinHash(pin, l.salt), 'hex'), Buffer.from(l.hash, 'hex'));
  if (ok) {
    pinFails = 0;
    return { ok: true };
  }
  pinFails++;
  if (pinFails >= 5) {
    pinWaitUntil = Date.now() + 30 * 1000;
    pinFails = 0;
    return { ok: false, wait: 30 };
  }
  return { ok: false };
}

// ---------------------------------------------------------------- 자동 업데이트
// GitHub 릴리스에서 새 버전을 확인한다.
//  - Windows 설치형, Linux AppImage: 내려받아 두었다가 다시 시작할 때 설치
//  - Linux .deb: 내려받아 두었다가 "다시 시작해서 업데이트" 를 누르면 관리자 비밀번호를 한 번 묻고 설치
//    (종료할 때마다 비밀번호 창이 뜨면 안 되니, 종료 시 자동 설치는 하지 않는다)
//  - Mac: 애플 인증서로 서명한 것만 내려받아 설치 (macAuto). 서명이 없거나 앱을 바꿀 수 없는 곳이면 알림만
//  - Windows 휴대용: 새 버전 알림 + 다운로드 페이지
const RELEASES_URL = 'https://github.com/Sungwoo-Yoo/daily-memo/releases/latest';
let updater = null;
let updateState = { state: process.windowsStore ? 'store' : 'idle' };
let updateGot = null; // 다 내려받은 새 버전. 그 뒤의 확인이 실패해도 설치할 수 있다
// electron-builder 가 deb/rpm 패키지에 resources/package-type 을 넣어 준다
function linuxPackageType() {
  try {
    return fs.readFileSync(path.join(process.resourcesPath, 'package-type'), 'utf8').trim();
  } catch {
    return '';
  }
}
function isDebInstall() {
  return process.platform === 'linux' && !process.env.APPIMAGE && linuxPackageType() === 'deb';
}
// 서명해서 만들 때만 package.json 에 macSigned 가 들어간다 (.github/workflows/build.yml).
// 받은 .dmg 안에서 바로 열었거나, 응용 프로그램 폴더를 바꿀 권한이 없으면(관리자가 아닌 계정) 앱을 갈아 끼울 수 없다
// → 까닭을 돌려준다 ('' 이면 갈아 끼울 수 있다). 설정 화면이 까닭에 맞는 방법을 알려 준다
const macBlock = once(() => {
  const at = path.resolve(app.getPath('exe'), '../../..'); // …/Daily Memo.app
  try {
    if (!require('./package.json').macSigned) return 'other';
    if (/\/AppTranslocation\//.test(at)) return 'outside';
    fs.accessSync(at, fs.constants.W_OK);
    fs.accessSync(path.dirname(at), fs.constants.W_OK);
    return '';
  } catch {
    return at.startsWith('/Volumes/') ? 'outside' : 'permission';
  }
});
function once(f) {
  let r;
  return () => (r === undefined ? (r = f()) : r);
}
function canAutoInstall() {
  if (process.platform === 'darwin') return !macBlock();
  if (process.platform === 'win32') return !process.env.PORTABLE_EXECUTABLE_DIR;
  if (process.platform === 'linux') return !!process.env.APPIMAGE || isDebInstall();
  return false;
}
function sendUpdate(st) {
  updateState = { ...updateState, ...st };
  if (win && !win.isDestroyed()) win.webContents.send('update:status', updateState);
}
function updateErrorKo(e) {
  const msg = String((e && e.message) || e).split('\n')[0];
  const all = `${(e && e.code) || ''} ${msg}`;
  if (/CHANNEL_FILE_NOT_FOUND|LATEST_VERSION_NOT_FOUND|NO_PUBLISHED|Cannot find .*\.yml/.test(all)) return '새 버전을 올리는 중일 수 있어요. 잠시 뒤 다시 확인해 주세요.';
  if (/CHECKSUM/.test(all)) return '받은 파일이 온전하지 않아요. 잠시 뒤 다시 확인해 주세요.';
  if (/ENOSPC/.test(all)) return '컴퓨터에 저장 공간이 모자라요. 자리를 비운 뒤 다시 확인해 주세요.';
  if (/HTTP_ERROR_/.test(all)) return '새 버전을 받는 곳(GitHub)에 잠깐 문제가 있어요. 잠시 뒤 다시 확인해 주세요.';
  if (/net::ERR_|ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|EPIPE|timed out/i.test(all)) return '인터넷 연결을 확인해 주세요.';
  return msg;
}
const updateFailed = (e) => sendUpdate({ ...(updateGot || { state: 'error' }), error: updateErrorKo(e) });
function setupUpdater() {
  if (!app.isPackaged) return;
  // Microsoft Store 버전은 스토어가 업데이트한다 (GitHub 에서 받은 설치 파일로 덮어쓰면 안 됨)
  if (process.windowsStore) return;
  try {
    ({ autoUpdater: updater } = require('electron-updater'));
  } catch {
    return;
  }
  updater.autoDownload = canAutoInstall();
  updater.autoInstallOnAppQuit = canAutoInstall() && !isDebInstall();
  // 업데이트 기록 (설치가 안 될 때 원인을 볼 수 있게): <설정 폴더>/logs/update.log
  updater.logger = updateLog;
  updater.on('update-available', (i) => {
    if (updateGot && updateGot.version === i.version) return; // 이미 받아 둔 것을 다시 확인했을 뿐
    updateGot = null;
    sendUpdate({ state: canAutoInstall() ? 'downloading' : 'available', version: i.version, percent: 0 });
  });
  updater.on('update-not-available', () => sendUpdate({ state: 'latest' }));
  updater.on('download-progress', (p) => sendUpdate({ state: 'downloading', percent: Math.round(p.percent || 0) }));
  updater.on('update-downloaded', (i) => {
    updateGot = { state: 'ready', version: i.version, admin: isDebInstall() };
    sendUpdate({ ...updateGot, installError: null });
  });
  updater.on('error', (e) => {
    // 맥: 단추를 누른 뒤에 설치를 준비하다 실패했다 → 앱은 그대로 두고 다시 누를 수 있게
    if (macInstalling) {
      macInstalling = finalDone = quitting = false;
      return sendUpdate({ ...updateGot, installing: false, installError: updateErrorKo(e) });
    }
    updateFailed(e);
  });
  // 6시간마다. 인터넷이 끊겨 있었으면 (노트북을 막 열었을 때 등) 30분 뒤 다시
  let timer = null;
  const next = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(auto, ms);
  };
  const failed = () => next(30 * 60 * 1000);
  const auto = () => {
    next(6 * 3600 * 1000);
    if (settings.autoUpdate) updater.checkForUpdates().then((r) => r && r.downloadPromise && r.downloadPromise.catch(failed), failed);
  };
  next(15 * 1000);
}
async function checkForUpdates() {
  if (process.windowsStore) return { state: 'store' };
  if (!updater) return { state: 'unsupported' };
  try {
    sendUpdate({ state: 'checking', error: null });
    const r = await updater.checkForUpdates();
    if (r && r.downloadPromise) r.downloadPromise.catch(() => {}); // 'error' 로 알린다
  } catch (e) {
    updateFailed(e);
  }
  return updateState;
}
// ---------------------------------------------------------------- .deb 설치
// electron-updater 의 .deb 설치는 비밀번호 창 프로그램을 못 찾으면 터미널용 sudo 로 넘어가 창도 없이 실패하고,
// 설치하는 동안 앱 전체가 멈춘다. 그래서 직접 한다: pkexec(그래픽 비밀번호 창)으로 dpkg 를 실행하고 결과를 기다린다.
const UPDATE_LOG = () => path.join(app.getPath('userData'), 'logs', 'update.log');
function logUpdate(level, ...a) {
  try {
    const f = UPDATE_LOG();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (fs.existsSync(f) && fs.statSync(f).size > 512 * 1024) fs.renameSync(f, f + '.1');
    fs.appendFileSync(f, `${new Date().toISOString()} ${level} ${a.map((x) => (x instanceof Error ? x.stack || x.message : String(x))).join(' ')}\n`);
  } catch {
    /* 기록 실패는 무시 */
  }
}
const updateLog = { info: (...a) => logUpdate('INFO', ...a), warn: (...a) => logUpdate('WARN', ...a), error: (...a) => logUpdate('ERROR', ...a), debug: () => {} };

const debinstall = require('./lib/debinstall');
const installDeb = (file, password) => debinstall.installDeb(file, { password, log: updateLog });

const DEB_MSG = {
  nopkexec: '이 컴퓨터에는 관리자 비밀번호 창(pkexec)이 없어요. 새 버전 설치 파일이 있는 폴더를 열었으니 파일을 두 번 눌러 설치해 주세요. 터미널에서 sudo apt install pkexec 를 한 번 해 두면 다음부터는 버튼으로 설치돼요',
  noagent: '관리자 비밀번호 창을 띄울 수 없었어요. 새 버전 설치 파일이 있는 폴더를 열었으니 파일을 두 번 눌러 설치해 주세요',
  locked: '다른 프로그램(소프트웨어 업데이트 등)이 설치 중이에요. 잠시 뒤 다시 눌러 주세요',
  nosudo: '이 컴퓨터에는 sudo 가 없어요. 새 버전 설치 파일이 있는 폴더를 열었으니 직접 설치해 주세요',
  nosudoers: '이 계정은 관리자(sudo) 권한이 없어요. 새 버전 설치 파일이 있는 폴더를 열었으니 관리자 계정으로 설치해 주세요',
};

let finalDone = false;
let macInstalling = false;
// password: pkexec 를 못 쓸 때(i3 처럼 비밀번호 창 프로그램이 없는 환경) 앱 안에서 받은 sudo 비밀번호. 저장하지 않는다.
async function installUpdate(password) {
  if (!updater || !updateGot) return false;
  const ready = { ...updateGot };
  await requestFlush();
  if (settings.sync.enabled && password == null) await Promise.race([runSync(), new Promise((r) => setTimeout(r, 6000))]);
  if (cloud) await cloud.flush(2500);
  if (isDebInstall()) {
    // (updater.installerPath 는 셸용으로 특수문자를 고쳐 놓은 값이라 원래 경로를 쓴다)
    const file = updater.downloadedUpdateHelper && updater.downloadedUpdateHelper.file;
    if (!file || !fs.existsSync(file)) {
      sendUpdate({ ...ready, state: 'ready', installError: '내려받은 설치 파일을 찾지 못했어요. 설정 → 업데이트 → 지금 확인을 눌러 다시 받아 주세요' });
      return false;
    }
    sendUpdate({ ...ready, state: 'ready', installing: true, installError: null });
    const r = await installDeb(file, typeof password === 'string' ? password : undefined);
    if (r.ok) {
      updateLog.info('설치 완료, 다시 시작');
      finalDone = true;
      quitting = true;
      app.relaunch();
      app.exit(0);
      return true;
    }
    if (r.askPassword) {
      // 앱 화면에서 비밀번호를 물어보게 한다
      sendUpdate({ ...ready, state: 'ready', installing: false, installError: null });
      return { askPassword: true, badPassword: r.error === 'badpw' };
    }
    let msg;
    if (r.cancelled) msg = '관리자 비밀번호 입력이 취소됐어요';
    else if (DEB_MSG[r.error]) msg = DEB_MSG[r.error];
    else msg = `설치 프로그램 오류: ${r.detail || '알 수 없음'}`;
    if (['nopkexec', 'noagent', 'nosudo', 'nosudoers'].includes(r.error)) shell.showItemInFolder(file);
    sendUpdate({ ...ready, state: 'ready', installing: false, installError: msg });
    return false;
  }
  finalDone = true; // before-quit 에서 다시 기다리지 않게
  quitting = true;
  if (process.platform === 'darwin') {
    // 맥은 받아 둔 파일을 시스템이 확인하고 푼 다음에 앱이 꺼진다 (몇 초). 실패하면 위의 'error' 로 온다
    if (macInstalling) return true;
    macInstalling = true;
    sendUpdate({ ...ready, installing: true, installError: null });
    updater.quitAndInstall();
    return true;
  }
  updater.quitAndInstall(false, true);
  if (!updater.quitAndInstallCalled) {
    // 설치를 못 함 (예: .deb 관리자 비밀번호 창 취소) — 앱은 그대로 두고 다시 시도할 수 있게
    finalDone = false;
    quitting = false;
    const msg = String(updateState.error || '') || '알 수 없는 오류';
    sendUpdate({ ...ready, state: 'ready', installError: msg });
    return false;
  }
  return true;
}

// ---------------------------------------------------------------- 창
const APP_URL = pathToFileURL(path.join(__dirname, 'src', 'index.html')).href;
const isDark = () => (settings.theme === 'system' ? nativeTheme.shouldUseDarkColors : settings.theme === 'dark');
// 새로 고침: 쓰던 글부터 저장하고
const RELOAD = { label: '새로 고침', accelerator: 'CommandOrControl+R', click: () => requestFlush().then(() => win && !win.isDestroyed() && win.webContents.reload()) };
// 메뉴 줄 대신: 왼쪽 위 로고를 누르면 나오는 메뉴
function popupAppMenu() {
  Menu.buildFromTemplate([
    { label: '빠른 메모', accelerator: settings.quickShortcut || undefined, registerAccelerator: false, click: showQuick },
    { type: 'separator' },
    RELOAD,
    { role: 'togglefullscreen', label: '전체 화면' },
    { type: 'separator' },
    { role: 'quit', label: '종료' },
  ]).popup({ window: win, x: 12, y: TITLE_H - 6 });
}
function createWindow() {
  nativeTheme.themeSource = settings.theme;
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 500,
    title: 'Daily Memo',
    icon: path.join(ASSETS, 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1d22' : '#fbfaf7',
    // 맥: 회색 제목 막대를 없애고 신호등 단추(닫기·최소화·확대)를 사이드바 윗줄에 얹는다
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 16, y: 19 } } : {}),
    ...(OVERLAY ? { titleBarStyle: 'hidden', titleBarOverlay: titleBarOverlay(isDark()) } : {}),
    autoHideMenuBar: true, // 파일 · 편집 · 보기 줄은 숨긴다 (단축키는 그대로, 메뉴는 로고를 누르면)
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  if (process.platform === 'darwin') {
    // 전체 화면에서는 신호등 단추가 사라지므로 비워 둔 자리도 없앤다
    const fs = (on) => win.webContents.executeJavaScript(`document.body.classList.toggle('mac-fullscreen', ${on})`).catch(() => {});
    win.on('enter-full-screen', () => fs(true));
    win.on('leave-full-screen', () => fs(false));
    win.webContents.on('did-finish-load', () => fs(win.isFullScreen()));
  }
  win.webContents.once('did-finish-load', restartSyncTimer);
  win.webContents.on('did-finish-load', nextToast);
  for (const ev of ['show', 'restore', 'focus']) win.on(ev, nextToast);
  bindZoom(win);
  // 메모 안의 링크는 기본 브라우저로 연다
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    // 앱 화면을 새로 불러오는 것만 허용 (끌어놓은 파일이나 메모 안 file: 링크로 화면이 바뀌지 않게)
    if (url.split(/[?#]/)[0] !== APP_URL) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  // 창을 닫으면 쓰던 글부터 저장한 다음 트레이에 남기거나(숨기기) 닫는다. 끝낼 때(quitting)는 before-quit 에서 이미 저장했다
  const me = win;
  let saved = false;
  win.on('close', (e) => {
    if (quitting || saved) return;
    e.preventDefault();
    requestFlush().then(() => {
      if (me.isDestroyed()) return;
      if (settings.closeToTray && tray) return me.hide();
      saved = true;
      me.close();
    });
  });
  // 화면이 죽으면(메모리 부족 등) 흰 창으로 남지 않게 다시 불러온다. 곧바로 또 죽으면 멈춘다
  let died = 0;
  win.webContents.on('render-process-gone', (_e, d) => {
    if (quitting || d.reason === 'clean-exit' || Date.now() - died < 10000) return;
    died = Date.now();
    setTimeout(() => win && !win.isDestroyed() && win.webContents.reload(), 300);
  });
  win.on('closed', () => {
    win = null;
    // 숨겨 둔 빠른 메모 창이 있으면 window-all-closed 가 오지 않는다 → 직접 끝낸다 (맥은 창을 닫아도 앱이 남는다)
    if (process.platform !== 'darwin') app.quit();
  });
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
    bindZoom(quickWin);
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
  const entry = quickEntry({ time, text, device: process.platform });
  // 편집기가 떠 있으면 편집기에 직접 넣는다 (편집 중인 내용과 섞여도 안전)
  if (win && !win.isDestroyed() && !win.webContents.isLoading() && !win.webContents.isCrashed()) {
    win.webContents.send('quick:add', { date: ymd(now), ...entry });
  } else {
    store.appendDaily(ymd(now), entry, settings.defaultFormat);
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
  return { ok: false, error: `빠른 메모 단축키(${acc.replace('CommandOrControl', process.platform === 'darwin' ? '⌘' : 'Ctrl')})를 다른 프로그램이 쓰고 있어요. 설정 → 할 일·알림에서 바꿀 수 있어요` };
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

// ---------------------------------------------------------------- 화면 확대/축소 막기
// Ctrl(⌘) + = / + / - / 0, Ctrl + 휠, 터치패드 확대 모두 무시하고 항상 100% 로 둔다
function bindZoom(w) {
  // 키보드 확대/축소는 메뉴에 단축키를 두지 않는 것으로 막는다.
  // (before-input-event 로 키를 가로채면 macOS 에서 한글 조합이 깨져 글자가 두 번 들어가므로 쓰지 않는다)
  const reset = () => {
    w.webContents.setZoomFactor(1);
    w.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
  };
  w.webContents.on('did-finish-load', reset);
  w.webContents.on('zoom-changed', reset);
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
    {
      label: '보기',
      submenu: [
        RELOAD,
        { role: 'toggleDevTools', label: '개발자 도구' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '전체 화면' },
      ],
    },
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
  registerCloudIpc();
  const changed = (fn) => (...args) => {
    const r = fn(...args);
    scheduleSyncSoon();
    return r;
  };

  ipcMain.handle('settings:get', () => publicSettings(settings));
  ipcMain.handle('window:menu', () => { if (win) popupAppMenu(); });
  ipcMain.handle('window:theme', (_e, theme) => {
    nativeTheme.themeSource = settings.theme; // 로고 메뉴 · 오른쪽 클릭 메뉴 · 대화 상자도 같은 밝기로
    if (OVERLAY && win && !win.isDestroyed()) win.setTitleBarOverlay(titleBarOverlay(theme === 'dark'));
  });
  ipcMain.handle('settings:set', (_e, patchIn) => {
    // 화면에서만 쓰는 값과 잠금 PIN 은 여기서 바꾸지 않는다 (lock:set 으로만)
    const { copyData, canAutoInstall: _a, updateBlock: _b, version: _v, cloud: _c, ...patch } = patchIn; // 클라우드는 cloud:* 로만
    if (patch.lock) patch.lock = { ...settings.lock, idleMin: Number(patch.lock.idleMin) || 0 };
    if (patch.backup) patch.backup = { ...settings.backup, ...patch.backup, last: settings.backup.last };
    const prevDir = settings.dataDir;
    // 새 저장 폴더를 쓸 수 없으면 (권한 없음, 빠진 드라이브) 아무것도 바꾸지 않는다
    if (patch.dataDir && patch.dataDir !== prevDir) {
      if (insideNotes(prevDir, patch.dataDir)) return { ...publicSettings(settings), error: '지금 메모가 들어 있는 폴더의 안쪽이에요. 다른 폴더를 골라 주세요.' };
      try {
        checkWritable(patch.dataDir);
      } catch (e) {
        return { ...publicSettings(settings), error: `저장 폴더를 쓸 수 없어요: ${patch.dataDir} (${e.code || e.message}). 다른 폴더를 골라 주세요.` };
      }
      // 다 복사한 다음에 바꾼다. 먼저 바꾸면 덜 복사된 폴더로 다시 켜져 메모가 사라진 것처럼 보인다
      try {
        if (copyData) copyNotes(prevDir, patch.dataDir);
      } catch (e) {
        const why = e.code === 'ENOSPC' ? '저장 공간이 부족해요' : e.code || e.message;
        return { ...publicSettings(settings), error: `새 폴더로 메모를 다 복사하지 못해서 저장 폴더를 바꾸지 않았어요 (${why}). 메모는 지금 폴더에 그대로 있어요.` };
      }
    }
    const prevSync = JSON.stringify(settings.sync);
    const wasSyncOn = settings.sync.enabled;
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
    };
    for (const k of NESTED) if (patch[k] && k !== 'cloud') settings[k] = { ...DEFAULT_SETTINGS[k], ...settings[k], ...patch[k] };
    if (settings.cloud.enabled) settings.sync.enabled = false; // 클라우드와 파일 동기화는 함께 쓰지 않는다
    saveSettings(settings);
    if (settings.dataDir !== prevDir) {
      stopCloud();
      store.setDir(settings.dataDir);
      startCloud(); // 저장 폴더가 바뀌면 새 폴더와 다시 맞춘다
    }
    let shortcutError = null;
    if (settings.quickShortcut !== prevShortcut) {
      const r = registerShortcut();
      if (!r.ok) shortcutError = r.error;
      buildMenu();
      if (tray) tray.refreshMenu();
    }
    if (!wasSyncOn && settings.sync.enabled) syncResume = true;
    if (JSON.stringify(settings.sync) !== prevSync || settings.dataDir !== prevDir) restartSyncTimer();
    scheduleBackup(5000);
    return { ...publicSettings(settings), shortcutError };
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
  ipcMain.handle('todos:set', changed((_e, todos, base) => store.writeTodos(todos, { base })));
  // 그 날의 반복 할 일을 만들어 넣고 전체 할 일을 돌려준다
  ipcMain.handle('todos:ensure', (_e, date) => {
    const todos = store.readTodos();
    if (Recur.materialize(todos, store.readRecurring(), date)) {
      store.writeTodos(todos);
      scheduleSyncSoon();
    }
    return todos;
  });
  ipcMain.handle('recurring:get', () => store.readRecurring());
  ipcMain.handle('recurring:set', changed((_e, rules) => store.writeRecurring(rules)));

  ipcMain.handle('index:tags', () => store.listTags());
  ipcMain.handle('index:tag', (_e, tag) => store.notesWithTag(tag));
  ipcMain.handle('index:year', (_e, year) => store.yearStats(year));
  ipcMain.handle('index:backlinks', (_e, target) => store.backlinks(target));

  ipcMain.handle('backup:now', async (_e, opts = {}) => {
    try {
      await requestFlush();
      return { ok: true, ...(await doBackup({ ...(opts.dir ? { dir: opts.dir } : {}), ...(opts.keep ? { keep: opts.keep } : {}) })), last: settings.backup.last };
    } catch (e) {
      return { ok: false, error: backupErrorKo(e) };
    }
  });
  ipcMain.handle('backup:open', (_e, dir) => (dir || settings.backup.dir) && shell.openPath(dir || settings.backup.dir));

  ipcMain.handle('lock:set', (_e, pin) => {
    pin = String(pin || '');
    if (!/^\d{4,12}$/.test(pin)) return { ok: false, error: 'PIN 은 숫자 4~12자리로 정해주세요' };
    const salt = crypto.randomBytes(16).toString('hex');
    settings.lock = { ...settings.lock, enabled: true, salt, hash: pinHash(pin, salt) };
    saveSettings(settings);
    return { ok: true };
  });
  ipcMain.handle('lock:clear', () => {
    settings.lock = { ...settings.lock, enabled: false, salt: '', hash: '' };
    saveSettings(settings);
    return { ok: true };
  });
  ipcMain.handle('lock:verify', async (_e, pin) => verifyPin(pin));

  ipcMain.handle('update:check', () => checkForUpdates(true));
  ipcMain.handle('update:state', () => ({ ...updateState, supported: !!updater }));
  ipcMain.handle('update:install', (_e, opts) => installUpdate(opts && typeof opts.password === 'string' ? opts.password : undefined));
  ipcMain.handle('update:open', () => shell.openExternal(RELEASES_URL));

  ipcMain.handle('history:list', (_e, kind, key) => store.listHistory(kind, key));
  ipcMain.handle('history:read', (_e, id) => store.readHistory(id));
  ipcMain.handle('trash:list', () => store.listTrash());
  ipcMain.handle('trash:restore', changed((_e, id) => store.restoreTrash(id)));
  ipcMain.handle('trash:purge', (_e, id) => store.purgeTrash({ id }));

  ipcMain.handle('asset:save', changed((_e, bytes, ext) => store.saveAttachment(Buffer.from(bytes), ext)));

  ipcMain.handle('images:scan', cloudCall(async () => {
    await requestFlush();
    return scanImages(imageCtx());
  }));
  ipcMain.handle('images:clean', cloudCall(runImageClean));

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
    store = openStore();
    if (!store) {
      finalDone = true;
      return app.exit(0);
    }

    protocol.handle('memo', (req) => {
      const u = new URL(req.url);
      const p = u.hostname === 'asset' ? store.attachmentPath(decodeURIComponent(u.pathname.slice(1))) : null;
      if (!p || !fs.existsSync(p)) return new Response('not found', { status: 404 });
      return net.fetch(pathToFileURL(p).href);
    });

    if (process.platform === 'win32') app.setAppUserModelId('com.dailymemo.app'); // 알림에 필요
    buildMenu();
    registerIpc();
    createWindow();
    createTray();
    startAlarms();
    scheduleBackup();
    startCloud();
    powerMonitor.on('resume', () => cloud && cloud.reconnectNow());
    powerMonitor.on('unlock-screen', () => cloud && cloud.reconnectNow());
    setupUpdater();
    const sc = registerShortcut();
    if (!sc.ok) toast(sc.error);

    app.on('activate', () => showMain());
  });

  // 종료 직전: 편집 내용 저장 → 한 번 더 동기화
  app.on('before-quit', (e) => {
    quitting = true;
    if (finalDone || !settings) return;
    e.preventDefault();
    finalDone = true;
    const work = (async () => {
      await requestFlush();
      while (syncing) await new Promise((r) => setTimeout(r, 100)); // 하던 동기화가 끝난 뒤 방금 저장한 것까지 한 번 더
      if (settings.sync.enabled) await runSync();
      if (cloud) await cloud.flush(2500);
    })();
    Promise.race([work, new Promise((r) => setTimeout(r, 6000))]).finally(() => app.quit());
  });

  app.on('will-quit', () => globalShortcut.unregisterAll());

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !(settings.closeToTray && tray)) app.quit();
  });
}
