// 휴대폰용 window.api: 데스크톱의 main.js(IPC) 가 하던 일을 같은 모양으로 휴대폰 안에서 한다.
// 메모 저장·병합(lib/store.js), WebDAV 동기화(lib/sync.js), 클라우드(lib/cloud.js)는 데스크톱과 같은 코드를 쓴다.
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Filesystem, Directory } from '@capacitor/filesystem';
import * as vfs from './shims/fs.js';
import crypto from './shims/crypto.js';
import { isNative, nativeFetch, secure, quickInbox, setNightMode, REMEMBER_KEY } from './native.js';
import { Store } from '../../lib/store.js';
import { syncOnce, testConnection } from '../../lib/sync.js';
import { CloudSync, auth as cloudAuth } from '../../lib/cloud.js';
import { scanImages, cleanImages } from '../../lib/images.js';
import Recur from '../../src/js/recur.js';
import { createAlarms } from './alarms.js';
import { quickEntry } from '../../lib/quick.js';

// 기기에서는 HTTP 를 기기가 직접 보낸다 (CORS · WebDAV 메서드 문제 없음)
if (isNative) globalThis.fetch = nativeFetch;

const USER_DIR = '/data';
const SETTINGS_FILE = USER_DIR + '/settings.json';
const DATA_DIR = USER_DIR + '/notes';
const CLOUD_DIR = USER_DIR + '/cloud';
const PLATFORM = Capacitor.getPlatform(); // 'android' | 'ios' | 'web'
// 웹 버전(구독자용, 서버의 /app/): 이 서버의 클라우드 계정으로만 쓴다
const WEB = typeof __WEB__ !== 'undefined' && __WEB__;
// 구글 플레이용(DM_STORE=1 로 빌드): 규정상 앱 안에서 바깥 결제 페이지로 보내지 않는다 → 아이폰처럼 구독 단추 · 요금이 없다
const STORE_APP = __STORE__;
const webServer = () => location.origin;
const VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0';

const DEFAULT_SETTINGS = {
  theme: 'system',
  fontFamily: 'Pretendard, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif',
  fontSize: 16,
  textColor: '',
  dataDir: DATA_DIR,
  defaultFormat: 'html',
  mdView: 'edit', // 휴대폰은 화면이 좁아서 편집만 기본
  carryTodos: true,
  closeToTray: false,
  quickShortcut: '',
  sync: {
    enabled: false,
    type: 'webdav', // 휴대폰은 WebDAV 만 (클라우드 폴더는 컴퓨터 전용)
    folder: '',
    webdav: { url: '', username: '', password: '' },
    encryption: { enabled: false, passphrase: '' },
    intervalMin: 5,
  },
  alarms: false,
  template: { enabled: false, default: '## 오늘의 목표\n\n\n## 메모\n\n\n## 회고\n', days: {} },
  backup: { enabled: false, dir: '', keep: 30, last: 0 },
  lock: { enabled: false, idleMin: 10, salt: '', hash: '' },
  autoUpdate: false,
  cloud: { enabled: false, server: '', email: '', token: '', vault: '', code: '' },
};
const NESTED = ['template', 'backup', 'lock', 'cloud'];
// 보안 저장소에 따로 두는 값 (settings.json 에는 쓰지 않는다)
const SECRET_KEYS = {
  'sync.webdav.password': (s) => s.sync.webdav,
  'sync.encryption.passphrase': (s) => s.sync.encryption,
  'cloud.token': (s) => s.cloud,
  'cloud.vault': (s) => s.cloud,
  'cloud.code': (s) => s.cloud, // 가입하고 아직 보관했다고 하지 않은 복구 코드 (main.js)
};
const secretField = (k) => k.slice(k.lastIndexOf('.') + 1);

// 보안 저장소에서 읽지 못한 값 (기기가 막 켜져 잠겨 있는 때 등). 빈 값으로 덮어쓰지 않고 그대로 둔다
const lockedSecrets = new Set();
const savedSecrets = new Map(); // 마지막으로 저장된 값 → 바뀐 것만 다시 쓴다

let settings;
let store;

// ---------------------------------------------------------------- 화면 쪽으로 보내는 알림
const listeners = new Map();
function on(ch, cb) {
  if (!listeners.has(ch)) listeners.set(ch, []);
  listeners.get(ch).push(cb);
}
// 할 일 알림 (기기 앱에서만. 웹은 브라우저를 닫으면 울릴 수 없어서 뺀다)
let alarms = null;
const alarmFiles = (rels) => (rels || []).some((r) => /(^|\/)(todos|recurring)\.json$/.test(r));
const refreshAlarms = () => alarms && alarms.refresh();

// 받은 이미지는 기기 저장소에 쓰인 뒤에 알린다 (휴대폰 화면은 파일을 바로 읽으므로, 먼저 알리면 아직 없다)
function dataChanged(rels) {
  const isImg = (r) => r.startsWith('attachments/');
  const imgs = rels.filter(isImg);
  const rest = rels.filter((r) => !isImg(r));
  if (rest.length) emit('data:changed', rest);
  if (imgs.length) vfs.flush().catch(() => {}).then(() => emit('data:changed', imgs));
}
function emit(ch, ...args) {
  if (ch === 'data:changed' && alarmFiles(args[0])) refreshAlarms();
  for (const cb of listeners.get(ch) || []) {
    try {
      cb(...structuredClone(args));
    } catch (e) {
      console.error(ch, e);
    }
  }
}
// 화면이 준비되기 전의 알림은 모아 두었다가 보여 준다 (onToast)
const early = [];
const toast = (m) => (listeners.has('app:toast') ? emit('app:toast', m) : early.push(m));
// 기기에 쓰지 못했다 (대개 저장 공간이 없을 때). 조용히 넘어가면 앱을 껐다 켰을 때 글이 사라진다. 뒤에서 계속 다시 해 본다
let saveWarned = 0;
function saveFailed(e) {
  console.warn('[저장소]', e);
  if (Date.now() - saveWarned < 60 * 1000) return;
  saveWarned = Date.now();
  toast(WEB
    ? '브라우저에 저장할 공간이 모자라요. 메모는 클라우드에 저장되지만, 다음에 열 때 다시 받아야 해요.'
    : '휴대폰에 저장하지 못했어요. 저장 공간이 남아 있는지 확인해 주세요. 공간이 생기면 자동으로 저장돼요.');
}

// ---------------------------------------------------------------- 설정
function publicSettings(s) {
  const { salt, hash, ...lock } = s.lock;
  return {
    ...s,
    sync: { ...s.sync, type: 'webdav' },
    lock: { ...lock, hasPin: !!hash },
    cloud: { enabled: s.cloud.enabled, server: s.cloud.server, email: s.cloud.email, codeLeft: !!(s.cloud.enabled && s.cloud.code) },
    canAutoInstall: false,
    version: VERSION,
    mobile: true,
    web: WEB,
  };
}

async function loadSettings() {
  let s = {};
  try {
    s = JSON.parse(vfs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch {}
  const ss = s.sync || {};
  const merged = {
    ...DEFAULT_SETTINGS,
    ...s,
    dataDir: DATA_DIR,
    sync: {
      ...DEFAULT_SETTINGS.sync,
      ...ss,
      type: 'webdav',
      webdav: { ...DEFAULT_SETTINGS.sync.webdav, ...(ss.webdav || {}) },
      encryption: { ...DEFAULT_SETTINGS.sync.encryption, ...(ss.encryption || {}) },
    },
  };
  for (const k of NESTED) merged[k] = { ...DEFAULT_SETTINGS[k], ...(s[k] || {}) };
  for (const [key, obj] of Object.entries(SECRET_KEYS)) {
    try {
      obj(merged)[secretField(key)] = await secure.get(key);
      savedSecrets.set(key, obj(merged)[secretField(key)]);
    } catch (e) {
      console.warn('보안 저장소', key, e.message);
      obj(merged)[secretField(key)] = '';
      lockedSecrets.add(key);
    }
  }
  const cloudLocked = lockedSecrets.has('cloud.token') || lockedSecrets.has('cloud.vault');
  if (merged.cloud.enabled && !cloudLocked && !(merged.cloud.token && merged.cloud.vault)) merged.cloud.enabled = false;
  return merged;
}

let secretsSaving = Promise.resolve();
function saveSettings(s) {
  const copy = JSON.parse(JSON.stringify(s));
  const secrets = {};
  for (const [key, obj] of Object.entries(SECRET_KEYS)) {
    const o = obj(copy);
    secrets[key] = o[secretField(key)] || '';
    delete o[secretField(key)];
  }
  vfs.mkdirSync(USER_DIR);
  vfs.writeFileSync(SETTINGS_FILE, JSON.stringify(copy, null, 2));
  secretsSaving = secretsSaving
    .then(async () => {
      for (const [k, v] of Object.entries(secrets)) {
        if (!v && lockedSecrets.has(k)) continue;
        if (savedSecrets.has(k) && savedSecrets.get(k) === v) continue;
        await secure.set(k, v);
        savedSecrets.set(k, v);
        lockedSecrets.delete(k);
      }
    })
    .catch((e) => toast('비밀번호를 기기 보안 저장소에 저장하지 못했어요: ' + e.message));
  return secretsSaving;
}

// ---------------------------------------------------------------- 편집기 저장 요청
const flushers = [];
async function requestFlush(timeout = 1500) {
  await Promise.race([
    Promise.all(flushers.map((cb) => Promise.resolve().then(cb).catch(() => {}))),
    new Promise((r) => setTimeout(r, timeout)),
  ]);
}

// ---------------------------------------------------------------- WebDAV 동기화
let syncTimer = null;
let syncSoonTimer = null;
let syncing = false;
let syncAgain = false;
let syncResume = false;
let lastSyncWarn = '';
let syncStatus = { state: 'off' };
const syncHistory = []; // 시험용: 최근 동기화 결과
function sendStatus(s) {
  syncStatus = s;
  emit('sync:status', s);
}
function warnSync(msg) {
  if (!msg || msg === lastSyncWarn) return;
  lastSyncWarn = msg;
  toast(msg);
}

// 안 쓰는 이미지 정리 (lib/images.js, 데스크톱 main.js 와 같은 순서)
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
  await vfs.flush();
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
      dataDir: DATA_DIR,
      manifestDir: USER_DIR,
      cfg: { ...settings.sync, type: 'webdav' },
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
    syncHistory.push({ pushed: res.pushed, pulled: res.pulled, conflicts: res.conflicts, error: errors[0] });
    if (syncHistory.length > 20) syncHistory.shift();
    if (res.changedLocal.length) dataChanged(res.changedLocal);
    vfs.flush().catch(() => {});
    return { ...res, failed: errors.length };
  } catch (e) {
    if (e.code === 'REMOTE_EMPTY' || e.code === 'LOCAL_EMPTY') warnSync(e.message);
    sendStatus({ state: 'error', at: Date.now(), error: e.message });
    syncHistory.push({ error: e.message });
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
  syncSoonTimer = setTimeout(runSync, 8000);
}
function restartSyncTimer() {
  clearInterval(syncTimer);
  syncTimer = null;
  if (settings.sync.enabled && !settings.cloud.enabled) {
    const min = Math.max(1, Number(settings.sync.intervalMin) || 5);
    syncTimer = setInterval(runSync, min * 60 * 1000);
    runSync();
  } else sendStatus({ state: 'off' });
}

// ---------------------------------------------------------------- Daily Memo 클라우드
let cloud = null;
let cloudStatus = { state: 'off' };
function browserName() {
  const ua = navigator.userAgent;
  const b = /Edg\//.test(ua) ? 'Edge' : /Whale\//.test(ua) ? 'Whale' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '브라우저';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) && !/Mobile/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : '';
  return `웹 (${b}${os ? ' · ' + os : ''})`;
}
const deviceName = () => (WEB ? browserName() : ({ android: 'Android 휴대폰', ios: 'iPhone · iPad', web: '휴대폰 (브라우저)' })[PLATFORM] || PLATFORM);
// 같은 기기에서 다시 로그인하면 서버가 예전 로그인을 정리하게 하는 값 (서버는 해시만 본다).
// 휴대폰은 보안 저장소에 둔다: 새 휴대폰으로 복원해도 따라가지 않아 두 기기가 서로 로그아웃시키지 않는다.
// 웹은 탭마다 따로 둔다: 같은 브라우저의 두 탭이 서로 로그아웃시키지 않게
async function deviceInfo() {
  let id = '';
  try {
    id = WEB ? sessionStorage.getItem('dm-device-id') : await secure.get('device-id');
    if (!id) {
      id = crypto.randomBytes(16).toString('hex');
      if (WEB) sessionStorage.setItem('dm-device-id', id);
      else await secure.set('device-id', id);
    }
  } catch {
    return { device: deviceName() }; // 저장할 수 없으면 정리 없이 로그인만
  }
  return { device: deviceName(), deviceKey: crypto.createHash('sha256').update(id).digest('hex').slice(0, 32) };
}
function sendCloudStatus(s) {
  cloudStatus = s;
  emit('cloud:status', s);
}
function startCloud() {
  stopCloud();
  const c = settings.cloud;
  if (c.enabled && !(c.token && c.vault)) {
    return sendCloudStatus({ state: 'loggedout', error: '저장해 둔 로그인 정보를 기기의 보안 저장소에서 읽지 못했어요. 앱을 껐다 켜거나 다시 로그인해 주세요. 메모는 이 기기에 그대로 있어요.' });
  }
  if (!c.enabled) return sendCloudStatus({ state: 'off' });
  cloud = new CloudSync({
    store,
    baseDir: CLOUD_DIR,
    account: { server: c.server, email: c.email, token: c.token, vaultKey: Buffer.from(c.vault, 'base64') },
    log: (m) => console.warn(m),
    lazyImages: WEB, // 웹은 볼 때 받는다 (열 때마다 이미지를 모두 받지 않게) → webAssets
    settle: vfs.flush,
  });
  store.onChange = (rel) => cloud && cloud.onLocalChange(rel);
  store.mergeHook = (...a) => (cloud ? cloud.merge(...a) : null);
  cloud.on('changed', dataChanged);
  cloud.on('status', sendCloudStatus);
  cloud.on('notice', toast);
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
const forgetSavedCloud = () => {
  // 새로 로그인했거나 로그아웃했다 → 남아 있던 값은 바뀐 것으로 보고 꼭 다시 쓰거나 지운다
  for (const k of ['cloud.token', 'cloud.vault']) {
    lockedSecrets.delete(k);
    savedSecrets.delete(k);
  }
};
function useCloudAccount(r) {
  forgetSavedCloud();
  settings.cloud = { enabled: true, server: r.server, email: r.email, token: r.token, vault: r.vaultKey.toString('base64'), code: r.recoveryCode || '' };
  if (settings.sync.enabled) settings.sync.enabled = false;
  saveSettings(settings);
  restartSyncTimer();
  startCloud();
  emit('settings:changed', publicSettings(settings));
  return { user: r.user, settings: publicSettings(settings), recoveryCode: r.recoveryCode };
}
function webPersist(on) {
  vfs.setVolatile(on ? [] : [DATA_DIR, CLOUD_DIR]);
}
// 웹: 브라우저에 남은 메모(클라우드에서 받아 둔 사본)를 지운다
function wipeWebData() {
  for (const d of [DATA_DIR, CLOUD_DIR]) vfs.rmSync(d, { recursive: true, force: true });
  vfs.mkdirSync(DATA_DIR);
  store = new Store(DATA_DIR);
  store.extraRefs = () => JSON.stringify(settings.template);
}
function cloudSignedOut() {
  stopCloud({ wipe: true });
  if (WEB) wipeWebData();
  forgetSavedCloud();
  settings.cloud = { ...DEFAULT_SETTINGS.cloud, server: settings.cloud.server, email: WEB ? '' : settings.cloud.email }; // 웹: 공용 컴퓨터에 이메일도 남기지 않는다
  saveSettings(settings);
  sendCloudStatus({ state: 'off' });
  emit('settings:changed', publicSettings(settings));
  return publicSettings(settings);
}
// 로그인하러 다녀오는 동안 비밀값을 두는 곳. 웹: 이 탭의 sessionStorage
// 앱: 브라우저에 가 있는 사이 휴대폰이 앱을 꺼 버리기도 해서 localStorage (끝나거나 14분이 지나면 지운다)
const OAUTH_KEY = 'dm-oauth';
const oauthBox = WEB ? window.sessionStorage : window.localStorage;
const oauthPending = new Map(); // 소셜 로그인 진행 중: id -> { server, secret, ticket, kdf, account }
const needCloud = () => {
  if (!cloud) throw new Error('Daily Memo 클라우드에 로그인해야 공유할 수 있어요.');
  return cloud;
};
const cloudCall = (fn) => async (...a) => {
  try {
    return { ok: true, ...(await fn(...a)) };
  } catch (e) {
    return { ok: false, error: e.message, code: e.code };
  }
};

// ---------------------------------------------------------------- 반복 할 일 (1분마다)
const ymd = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function tickTodos() {
  if (!store) return;
  try {
    const todos = store.readTodos();
    if (Recur.materialize(todos, store.readRecurring(), ymd())) {
      store.writeTodos(todos);
      scheduleSyncSoon();
      emit('data:changed', ['todos.json']);
    }
  } catch {}
}

// 설정에서 알림을 켰을 때: 권한을 묻고, 허용하지 않으면 다시 끈다
async function alarmsTurnedOn() {
  const r = await alarms.enable().catch((e) => ({ ok: false, error: e.message }));
  if (!r.ok) {
    settings.alarms = false;
    saveSettings(settings);
    emit('settings:changed', publicSettings(settings));
    toast(r.error || '알림을 켜지 못했어요');
    return;
  }
  const s = await alarms.refresh(0);
  if (r.exact === false) toast('알림을 켰어요. 정확한 시간 알람을 허용하지 않아서 몇 분 늦게 울릴 수 있어요.');
  else toast(s && s.scheduled ? `알림을 켰어요. 할 일 ${s.scheduled}개를 예약했어요.` : '알림을 켰어요. 시간을 붙인 할 일을 그 시간에 알려 드려요.');
}

// ---------------------------------------------------------------- 앱 잠금
const pinHash = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
let pinFails = 0;
let pinWaitUntil = 0;
function verifyPin(pin) {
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

// ---------------------------------------------------------------- 시작
// 웹: 서비스 워커(sw.js)가 <앱 주소>/__asset/<이름> 을 이 페이지에 물어 이미지를 돌려준다
async function webAssets() {
  if (!('serviceWorker' in navigator)) return '';
  navigator.serviceWorker.addEventListener('message', async (m) => {
    if (!m.data || m.data.type !== 'dm-asset' || !m.ports[0]) return;
    const name = String(m.data.name || '');
    let out = null;
    if (/^[^/\\]+$/.test(name) && name !== '..') {
      try {
        const file = DATA_DIR + '/attachments/' + name;
        if (cloud && !vfs.existsSync(file)) await cloud.fetchImage(name); // 못 받으면 나중에 받아서 화면에 알린다
        const b = await vfs.promises.readFile(file);
        out = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      } catch {
        out = null;
      }
    }
    m.ports[0].postMessage(out, out ? [out] : []);
  });
  await navigator.serviceWorker.register('sw.js', { scope: './' });
  // 처음 방문: 서비스 워커가 이 페이지를 맡을 때까지 잠깐 기다린다 (그래야 첫 화면의 이미지도 보인다)
  if (!navigator.serviceWorker.controller) {
    await Promise.race([
      new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true })),
      new Promise((r) => setTimeout(r, 4000)),
    ]);
  }
  return new URL('__asset/', location.href).href;
}

async function assetBase() {
  if (WEB) return webAssets();
  if (!isNative) return '';
  const { uri } = await Filesystem.getUri({ path: 'notes/attachments', directory: Directory.Data });
  return Capacitor.convertFileSrc(uri).replace(/\/*$/, '/');
}

// 위젯 · 바로가기 · 공유로 적어 둔 빠른 메모를 메모에 합친다.
// 저장까지 끝난 뒤에 지운다: 중간에 꺼지면 다음에 다시 합친다 (사라지는 것보다 두 번 들어가는 편이 낫다)
let quickTaking = Promise.resolve();
const quickTaken = new Set(); // 이번 실행에서 이미 넣은 것 (저장이 안 돼 지우지 못했을 때 또 넣지 않게)
// iPad 의 웹뷰는 자신을 Macintosh 라고 하기도 한다
const quickDevice = () => (PLATFORM === 'ios' ? (/iPad|Macintosh/.test(navigator.userAgent) ? 'ipad' : 'iphone') : PLATFORM);
async function takeQuickNow(starting) {
  // 화면이 떠 있으면 화면이 직접 넣는다 (편집 중인 글과 섞여도 안전). 아직이면 화면이 준비됐을 때 다시 부른다 (quick.onAdd)
  const ui = listeners.get('quick:add') || [];
  if (!starting && !ui.length) return;
  for (const it of await quickInbox.list()) {
    const text = String(it.text || '').trim();
    if (!quickTaken.has(it.id) && text && /^\d{4}-\d\d-\d\d$/.test(it.date) && /^\d\d:\d\d$/.test(it.time)) {
      const entry = quickEntry({ time: it.time, text, device: quickDevice() });
      if (starting) {
        store.appendDaily(it.date, entry, settings.defaultFormat);
      } else {
        for (const cb of ui) await cb({ date: it.date, ...entry });
        await Promise.all(flushers.map((cb) => cb()));
      }
      quickTaken.add(it.id);
    }
    if (!(await vfs.flush())) throw new Error('메모를 저장하지 못해 빠른 메모를 남겨 둡니다');
    await quickInbox.done([it.id]);
  }
}
function takeQuick(starting = false) {
  quickTaking = quickTaking.then(() => takeQuickNow(starting)).catch((e) => console.warn('[빠른 메모]', e));
  return quickTaking;
}

const ready = (async () => {
  await vfs.load([''], { errorHandler: saveFailed });
  settings = await loadSettings();
  setNightMode(settings.theme);
  // 웹: "로그인 유지" 가 아니면 메모를 브라우저 저장소에 남기지 않는다 (메모리에만, 클라우드에서 다시 받는다).
  // 로그인돼 있지 않으면(로그아웃함) 남아 있을 수 있는 사본을 지우고 시작
  if (WEB) {
    if (!settings.cloud.enabled) for (const d of [DATA_DIR, CLOUD_DIR]) vfs.rmSync(d, { recursive: true, force: true });
    webPersist(localStorage.getItem(REMEMBER_KEY) === '1');
    if (settings.sync.enabled) settings.sync.enabled = false;
  }
  store = new Store(DATA_DIR);
  store.extraRefs = () => JSON.stringify(settings.template);
  window.MEMO_ASSET_BASE = await assetBase().catch(() => '');
  await takeQuick(true);
  quickInbox.onChange(() => ready.then(() => takeQuick()));
  if (isNative && !WEB) {
    alarms = createAlarms({
      enabled: () => !!settings.alarms,
      readTodos: () => store.readTodos(),
      readRecurring: () => store.readRecurring(),
      Recur,
      onOpen: () => emit('app:open-today'),
    });
    refreshAlarms();
  }
  tickTodos();
  setTimeout(() => {
    tickTodos();
    setInterval(tickTodos, 60 * 1000);
  }, 60 * 1000 - (Date.now() % 60000) + 500);
  startCloud();
  restartSyncTimer();

  // 웹: 쓰자마자 새로고침하거나 탭을 닫아도 마지막 글이 남게 (여기까지는 기다림 없이 한 번에 끝난다)
  if (WEB || !isNative) {
    window.addEventListener('pagehide', () => {
      requestFlush().then(() => vfs.stash());
    });
    // 브라우저에 메모를 남기지 않는 때에는, 아직 서버에 올리지 못한 글이 있으면 정말 나갈지 묻는다
    window.addEventListener('beforeunload', (e) => {
      if (!WEB || !cloud || localStorage.getItem(REMEMBER_KEY) === '1') return;
      if (!cloud.hasUnsent() && !(typeof dirty !== 'undefined' && dirty)) return;
      requestFlush();
      e.preventDefault();
    });
  }

  window.addEventListener('online', () => cloud && cloud.reconnectNow()); // 인터넷이 돌아왔다
  // 앱이 뒤로 가거나 다시 올라올 때
  App.addListener('pause', async () => {
    await requestFlush();
    await vfs.flush().catch(() => {});
    if (cloud) await cloud.flush(1500).catch(() => {});
    await vfs.flush().catch(() => {}); // 보내면서 바뀐 동기화 기록까지
    if (settings.sync.enabled && !settings.cloud.enabled) runSync();
  });
  App.addListener('resume', () => {
    if (typeof comeBack !== 'undefined') comeBack(); // 오래 비웠으면 잠그고, 날이 바뀌었으면 새 날로 (extras.js)
    emit('app:resume');
    takeQuick();
    if (cloud) cloud.reconnectNow();
    if (settings.sync.enabled && !settings.cloud.enabled) runSync();
    tickTodos();
    refreshAlarms();
  });
})();
ready.catch((e) => {
  console.error(e);
  document.body.textContent = '시작하지 못했어요: ' + e.message;
});

// 모든 호출은 준비가 끝난 뒤에, 그리고 IPC 처럼 값을 복사해서 주고받는다
const call = (fn) => async (...args) => {
  await ready;
  return structuredClone(await fn(...structuredClone(args)));
};
const changed = (fn) => call((...a) => {
  const r = fn(...a);
  scheduleSyncSoon();
  return r;
});
const unsupported = (what) => call(() => {
  toast(`${what}은(는) 컴퓨터 앱에서 할 수 있어요`);
  return { canceled: true, ok: false };
});

export const api = {
  platform: PLATFORM,
  mobile: true,
  storeApp: STORE_APP,
  settings: {
    get: call(() => publicSettings(settings)),
    set: call((patchIn) => {
      const { copyData: _cd, canAutoInstall: _a, version: _v, cloud: _c, mobile: _m, dataDir: _d, ...patch } = patchIn;
      if (patch.lock) patch.lock = { ...settings.lock, idleMin: Number(patch.lock.idleMin) || 0 };
      if (patch.backup) patch.backup = { ...settings.backup };
      const prevSync = JSON.stringify(settings.sync);
      const wasSyncOn = settings.sync.enabled;
      const wasAlarms = !!settings.alarms;
      settings = {
        ...settings,
        ...patch,
        dataDir: DATA_DIR,
        sync: patch.sync
          ? {
              ...settings.sync,
              ...patch.sync,
              type: 'webdav',
              webdav: { ...settings.sync.webdav, ...(patch.sync.webdav || {}) },
              encryption: { ...settings.sync.encryption, ...(patch.sync.encryption || {}) },
            }
          : settings.sync,
      };
      for (const k of NESTED) if (patch[k] && k !== 'cloud') settings[k] = { ...DEFAULT_SETTINGS[k], ...settings[k], ...patch[k] };
      if (settings.cloud.enabled) settings.sync.enabled = false;
      saveSettings(settings);
      setNightMode(settings.theme);
      if (!wasSyncOn && settings.sync.enabled) syncResume = true;
      if (JSON.stringify(settings.sync) !== prevSync) restartSyncTimer();
      if (alarms && !!settings.alarms !== wasAlarms) {
        if (settings.alarms) alarmsTurnedOn();
        else refreshAlarms();
      }
      return { ...publicSettings(settings), shortcutError: null };
    }),
  },
  daily: {
    list: call(() => store.listDaily()),
    read: call((date) => store.readDaily(date)),
    write: changed((date, content, format, opts) => store.writeDaily(date, content, format, opts)),
    append: changed((date, piece) => store.appendDaily(date, piece, settings.defaultFormat)),
    search: call((q) => store.searchDaily(q)),
    previews: call((dates) => Object.fromEntries(dates.map((d) => [d, store.dailyPreview(d)]))),
  },
  pinned: {
    list: call(() => store.listPinned()),
    read: call((id) => store.readPinned(id)),
    write: changed((note, opts) => store.writePinned(note, opts)),
    remove: changed((id) => store.deletePinned(id)),
  },
  todos: {
    get: call(() => store.readTodos()),
    set: changed((todos, base) => {
      const r = store.writeTodos(todos, { base });
      refreshAlarms();
      return r;
    }),
    ensure: call((date) => {
      const todos = store.readTodos();
      if (Recur.materialize(todos, store.readRecurring(), date)) {
        store.writeTodos(todos);
        scheduleSyncSoon();
      }
      return todos;
    }),
  },
  recurring: {
    get: call(() => store.readRecurring()),
    set: changed((rules) => {
      const r = store.writeRecurring(rules);
      refreshAlarms();
      return r;
    }),
  },
  index: {
    tags: call(() => store.listTags()),
    tag: call((tag) => store.notesWithTag(tag)),
    year: call((year) => store.yearStats(year)),
    backlinks: call((target) => store.backlinks(target)),
  },
  backup: { now: unsupported('백업'), open: call(() => false), onDone: (cb) => on('backup:done', cb) },
  lock: {
    set: call((pin) => {
      pin = String(pin || '');
      if (!/^\d{4,12}$/.test(pin)) return { ok: false, error: 'PIN 은 숫자 4~12자리로 정해주세요' };
      const salt = crypto.randomBytes(16).toString('hex');
      settings.lock = { ...settings.lock, enabled: true, salt, hash: pinHash(pin, salt) };
      saveSettings(settings);
      return { ok: true };
    }),
    clear: call(() => {
      settings.lock = { ...settings.lock, enabled: false, salt: '', hash: '' };
      saveSettings(settings);
      return { ok: true };
    }),
    verify: call((pin) => verifyPin(pin)),
  },
  // 휴대폰 앱은 스토어/APK 로 업데이트한다
  update: {
    check: call(() => ({ state: 'unsupported' })),
    state: call(() => ({ state: 'idle', supported: false })),
    install: call(() => false),
    open: call(() => false),
    onStatus: (cb) => on('update:status', cb),
  },
  history: { list: call((kind, key) => store.listHistory(kind, key)), read: call((id) => store.readHistory(id)) },
  trash: {
    list: call(() => store.listTrash()),
    restore: changed((id) => store.restoreTrash(id)),
    purge: call((id) => store.purgeTrash({ id })),
  },
  saveAsset: async (bytes, ext) => {
    await ready;
    const name = store.saveAttachment(Buffer.from(bytes), ext);
    await vfs.flush(); // 화면에 바로 보이도록 기기 저장소에 먼저 쓴다
    if (isNative && !vfs.stored(store.attachmentPath(name))) {
      store.removeAttachment(name);
      throw new Error('기기에 저장하지 못했어요');
    }
    scheduleSyncSoon();
    return name;
  },
  images: {
    scan: call(cloudCall(async () => {
      await requestFlush();
      return scanImages(imageCtx());
    })),
    clean: call(cloudCall(runImageClean)),
  },
  exportNote: unsupported('내보내기'),
  exportAll: unsupported('내보내기'),
  pickFolder: call(() => null),
  openDataDir: call(() => false),
  sync: {
    now: call(() => runSync()),
    test: call(async (cfg) => {
      try {
        return await testConnection({ ...cfg, type: 'webdav' });
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }),
    detect: call(() => []),
    onStatus: (cb) => on('sync:status', cb),
  },
  quick: {
    submit: call(() => {}),
    cancel: call(() => {}),
    openMain: call(() => {}),
    onShown: () => {},
    onAdd: (cb) => {
      on('quick:add', cb);
      ready.then(() => takeQuick()); // 켜지는 동안 적은 것
    },
  },
  cloud: {
    status: call(() => (cloud ? cloud.status() : { ...cloudStatus, server: settings.cloud.server, email: settings.cloud.email })),
    register: call(cloudCall(async ({ server, email, password, emailCode }) => {
      if (WEB) server = webServer();
      return useCloudAccount(await cloudAuth.register({ server, email, password, emailCode, ...(await deviceInfo()) }));
    })),
    login: call(cloudCall(async ({ server, email, password }) =>
      useCloudAccount(await cloudAuth.login({ server: WEB ? webServer() : server, email, password, ...(await deviceInfo()) })))),
    recover: call(cloudCall(async ({ server, email, code, password }) =>
      useCloudAccount(await cloudAuth.recover({ server: WEB ? webServer() : server, email, code, password, ...(await deviceInfo()) })))),
    // 웹: 로그인 유지 여부 (로그인하기 전에 정한다)
    remember: call((on) => {
      if (on) localStorage.setItem(REMEMBER_KEY, '1');
      else localStorage.removeItem(REMEMBER_KEY);
      if (!settings.cloud.enabled) webPersist(!!on); // 로그인한 뒤에는 바꾸지 않는다 (다음 로그인부터)
      return true;
    }),
    logout: call(cloudCall(async () => {
      if (cloud) await cloud.flush(2000);
      if (settings.cloud.token) await leaveCloud(() => cloudAuth.logout(cloudAccount()));
      return { settings: cloudSignedOut() };
    })),
    codeLeft: call(() => settings.cloud.code),
    codeSeen: call(() => {
      settings.cloud.code = '';
      saveSettings(settings);
      return true;
    }),
    me: call(cloudCall(async () => {
      const r = await cloudAuth.me(cloudAccount());
      if (cloud) cloud.setUser(r.user);
      return r;
    })),
    password: call(cloudCall(async ({ current, password }) => {
      await cloudAuth.changePassword({ ...cloudAccount(), current, password });
      return {};
    })),
    sessions: call(cloudCall(() => cloudAuth.sessions(cloudAccount()))),
    providers: call(cloudCall(({ server }) => cloudAuth.providers({ server: WEB ? webServer() : server }))),
    emailCode: call(cloudCall(({ server, email }) => cloudAuth.emailCode({ server: WEB ? webServer() : server, email }))),
    // 소셜 로그인. 웹: 이 탭에서 다녀온다 (비밀값은 이 탭에만 두고, 돌아오면 oauthResume) · 앱: 기본 브라우저로
    oauthStart: call(cloudCall(async ({ server, provider }) => {
      const b = cloudAuth.oauthBegin({ server: WEB ? webServer() : server, provider, device: deviceName(), web: WEB });
      const id = Math.random().toString(36).slice(2);
      oauthPending.clear();
      oauthPending.set(id, b);
      oauthBox.setItem(OAUTH_KEY, JSON.stringify({ id, server: b.server, secret: b.secret, at: Date.now() }));
      window.location.href = b.url; // 앱은 Capacitor 가 브라우저로 연다
      return { id };
    })),
    oauthResume: call(cloudCall(async () => {
      const o = JSON.parse(oauthBox.getItem(OAUTH_KEY) || 'null');
      const good = o && (WEB ? o.server === webServer() : Date.now() - o.at < 14 * 60_000);
      if (WEB || !good) oauthBox.removeItem(OAUTH_KEY); // 앱: 끝날 때까지 둔다 (또 꺼질 수 있다)
      if (!good) return { id: null };
      if (!oauthPending.has(o.id)) {
        oauthPending.clear();
        oauthPending.set(o.id, { server: o.server, secret: o.secret });
      }
      return { id: o.id };
    })),
    oauthPoll: call(cloudCall(async ({ id }) => {
      const o = oauthPending.get(id);
      if (!o) return { status: 'expired' };
      const r = await cloudAuth.oauthPoll(o);
      if (r.status === 'done') Object.assign(o, { ticket: r.ticket, kdf: r.kdf, account: r.account, email: r.email });
      if (r.status !== 'pending' && r.status !== 'done') oauthPending.delete(id);
      return { status: r.status, account: r.account, email: r.email, name: r.name };
    })),
    oauthFinish: call(cloudCall(async ({ id, password }) => {
      const o = oauthPending.get(id);
      if (!o || !o.ticket) throw new Error('로그인 시간이 지났어요. 처음부터 다시 해 주세요.');
      const r = await cloudAuth[o.account === 'new' ? 'oauthRegister' : 'oauthLogin']({ ...o, password, ...(await deviceInfo()) });
      oauthPending.delete(id);
      oauthBox.removeItem(OAUTH_KEY);
      return useCloudAccount(r);
    })),
    oauthCancel: call(() => (oauthPending.clear(), oauthBox.removeItem(OAUTH_KEY), true)),
    billing: call(cloudCall(() => cloudAuth.billing(cloudAccount()))),
    // 결제 페이지 열기. 웹: 클릭하는 순간 새 탭을 먼저 열어 둔다 (주소를 받은 뒤 열면 팝업 차단됨)
    //                    앱: 앱 밖 주소로 이동하면 Capacitor 가 기본 브라우저로 연다
    subscribe: __STORE__ ? undefined : (...a) => {
      const win = WEB ? window.open('', '_blank') : null;
      if (win) win.opener = null;
      return call(cloudCall(async () => {
        try {
          const acc = cloudAccount();
          const { url } = await cloudAuth.billingLink(acc);
          const u = new URL(url);
          if (!/^https?:$/.test(u.protocol) || u.hostname !== new URL(acc.server).hostname) throw new Error('결제 주소가 서버 주소와 달라요.');
          if (win) win.location.href = u.href;
          else if (WEB) location.href = u.href; // 새 탭이 막혔으면 이 탭에서
          else window.location.href = u.href;
          return {};
        } catch (e) {
          if (win) win.close();
          throw e;
        }
      }))(...a);
    },
    // 관리자 계정: 서버 관리 화면 (결제 페이지와 같은 방식으로 새 탭 · 기본 브라우저)
    admin: (...a) => {
      const win = WEB ? window.open('', '_blank') : null;
      if (win) win.opener = null;
      return call(cloudCall(async () => {
        try {
          const acc = cloudAccount();
          const { url } = await cloudAuth.adminLink(acc);
          const u = new URL(url);
          if (!/^https?:$/.test(u.protocol) || u.hostname !== new URL(acc.server).hostname || !u.pathname.startsWith('/admin/')) throw new Error('관리 화면 주소가 서버 주소와 달라요.');
          if (win) win.location.href = u.href;
          else if (WEB) location.href = u.href;
          else window.location.href = u.href;
          return {};
        } catch (e) {
          if (win) win.close();
          throw e;
        }
      }))(...a);
    },
    // 링크 공유 (구독자 전용) — lib/cloud.js 의 CloudSync 가 암호화 · 올리기
    shares: call(cloudCall(async () => ({ shares: await needCloud().shares() }))),
    share: call(cloudCall(async (arg) => ({ share: await needCloud().share(arg) }))),
    shareUpdate: call(cloudCall(async (arg) => ({ share: await needCloud().shareUpdate(arg) }))),
    shareExpiry: call(cloudCall(async ({ id, expires }) => ({ share: await needCloud().shareExpiry(id, expires) }))),
    unshare: call(cloudCall(async (id) => (await needCloud().unshare(id), {}))),
    revoke: call(cloudCall(async (id) => (await cloudAuth.revoke(cloudAccount(), id), {}))),
    remove: call(cloudCall(async ({ password }) => {
      await leaveCloud(() => cloudAuth.deleteAccount({ ...cloudAccount(), password }));
      return { settings: cloudSignedOut() };
    })),
    reconnect: call(() => (cloud && cloud.reconnectNow(), true)),
    // 웹: 복구 코드를 텍스트 파일로 내려받는다 (휴대폰 앱에는 이 단추가 없다)
    saveCode: call((text) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      a.download = 'DailyMemo-복구코드.txt';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
      return true;
    }),
    onStatus: (cb) => on('cloud:status', cb),
  },
  onSettingsChanged: (cb) => on('settings:changed', cb),
  onResume: (cb) => on('app:resume', cb),
  onDataChanged: (cb) => on('data:changed', cb),
  onFlushRequest: (cb) => flushers.push(cb),
  onOpenToday: (cb) => on('app:open-today', cb),
  onToast: (cb) => {
    on('app:toast', cb);
    early.splice(0).forEach(toast);
  },
};

// 시험용 (화면에서 window.__dm)
export const debug = { vfs, ready, syncHistory, get store() { return store; }, get settings() { return settings; }, runSync, requestFlush };
