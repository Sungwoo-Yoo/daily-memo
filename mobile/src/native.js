// 휴대폰 기본 기능 연결 (Android: android/app/src/main/java/.../NativePlugin.java, iOS: ios/App/App/NativePlugin.swift)
//  - request: WebView 의 fetch 는 다른 서버로 보낼 때 CORS 에 막히고, WebDAV 의 PROPFIND/MKCOL 도 못 보낸다
//            → 기기에서 직접 HTTP 요청을 보낸다
//  - secure*: 비밀번호·로그인 토큰은 기기의 보안 저장소(Android Keystore 로 암호화 / iOS 키체인)에 둔다
import { Capacitor, registerPlugin, SystemBars } from '@capacitor/core';
import { Buffer } from 'buffer';

export const isNative = Capacitor.isNativePlatform();
const Native = registerPlugin('DailyMemoNative');

const NULL_BODY = new Set([101, 103, 204, 205, 304]);

function headersObject(h) {
  const out = {};
  if (!h) return out;
  if (typeof h.forEach === 'function' && !Array.isArray(h)) h.forEach((v, k) => (out[k] = v));
  else if (Array.isArray(h)) for (const [k, v] of h) out[k] = v;
  else for (const k of Object.keys(h)) if (h[k] != null) out[k] = String(h[k]);
  return out;
}

async function bodyBase64(body) {
  if (body == null) return null;
  if (typeof body === 'string') return Buffer.from(body, 'utf8').toString('base64');
  if (body instanceof ArrayBuffer) return Buffer.from(body).toString('base64');
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('base64');
  if (typeof Blob !== 'undefined' && body instanceof Blob) return Buffer.from(await body.arrayBuffer()).toString('base64');
  return Buffer.from(String(body), 'utf8').toString('base64');
}

// fetch 와 같은 모양으로 쓰는 기기 HTTP
export async function nativeFetch(input, init = {}) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const signal = init.signal;
  if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const call = Native.request({
    url,
    method: (init.method || 'GET').toUpperCase(),
    headers: headersObject(init.headers),
    body: await bodyBase64(init.body),
    timeoutMs: 60000,
  });
  const r = await (signal
    ? Promise.race([call, new Promise((_, rej) => signal.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')), { once: true }))])
    : call);
  const status = r.status;
  const bytes = r.body ? Buffer.from(r.body, 'base64') : new Uint8Array(0);
  const res = new Response(NULL_BODY.has(status) ? null : bytes, { status: status < 200 || status > 599 ? 599 : status, headers: r.headers || {} });
  Object.defineProperty(res, 'status', { value: status });
  Object.defineProperty(res, 'url', { value: url });
  return res;
}

// ---------------------------------------------------------------- 보안 저장소
// 브라우저(isNative=false): 휴대폰 앱을 브라우저에서 시험할 때는 localStorage.
// 웹 버전(__WEB__)은 기본이 sessionStorage(탭·브라우저를 닫으면 로그아웃), "로그인 유지"를 고르면 localStorage.
const PREFIX = 'dm-secure:';
const WEB = typeof __WEB__ !== 'undefined' && __WEB__;
export const REMEMBER_KEY = 'dm-remember';
const browserStore = () => (!WEB || localStorage.getItem(REMEMBER_KEY) === '1' ? localStorage : sessionStorage);
export const secure = {
  async get(key) {
    if (!isNative) return browserStore().getItem(PREFIX + key) || '';
    return (await Native.secureGet({ key })).value || '';
  },
  async set(key, value) {
    if (!value) return secure.remove(key);
    if (!isNative) {
      if (WEB) for (const st of [localStorage, sessionStorage]) st.removeItem(PREFIX + key);
      return browserStore().setItem(PREFIX + key, value);
    }
    await Native.secureSet({ key, value });
  },
  async remove(key) {
    if (!isNative) {
      localStorage.removeItem(PREFIX + key);
      sessionStorage.removeItem(PREFIX + key);
      return;
    }
    await Native.secureRemove({ key });
  },
};

// 앱에서 고른 밝기(light/dark/system)를 기기에 알린다 → 상태 표시줄의 시계 · 배터리, 자판도 이 밝기로.
// Android 12 이상은 다음에 켤 때 시스템이 보여 주는 첫 화면부터 이 밝기로 (iOS 는 첫 화면이 늘 휴대폰 설정을 따른다)
let nightMode;
export function setNightMode(theme) {
  if (theme === nightMode || !isNative) return;
  nightMode = theme;
  Native.setNightMode({ theme }).catch((e) => console.warn('[밝기]', e));
  // Android 11 이하: 상태 표시줄 글자색만 맞춘다
  if (Capacitor.getPlatform() === 'android') SystemBars.setStyle({ style: { dark: 'DARK', light: 'LIGHT' }[theme] || 'DEFAULT' }).catch(() => {});
}

// ---------------------------------------------------------------- 빠른 메모 (위젯 · 바로가기 · 다른 앱의 공유)
// 적은 글은 기기 쪽에 잠깐 쌓여 있다 → list 로 꺼내 메모에 넣고, 저장한 뒤 done 으로 지운다
// (브라우저에서 시험할 때는 localStorage. 웹 버전에는 없다)
const QUICK_TEST = 'dm-quick-inbox';
const testInbox = () => (WEB ? [] : JSON.parse(localStorage.getItem(QUICK_TEST) || '[]'));
export const quickInbox = {
  list: async () => (isNative ? (await Native.quickList()).items || [] : testInbox()),
  done: async (ids) => {
    if (isNative) await Native.quickDone({ ids });
    else if (!WEB) localStorage.setItem(QUICK_TEST, JSON.stringify(testInbox().filter((x) => !ids.includes(x.id))));
  },
  onChange: (cb) => {
    if (isNative) Native.addListener('quick', cb);
    else if (!WEB) window.addEventListener('dm-quick-test', cb);
  },
};
