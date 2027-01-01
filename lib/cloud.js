'use strict';
// Daily Memo 클라우드: 종단간 암호화 실시간 동기화 (서버 규격: daily-memo-server/PROTOCOL.md)
//
// 메모 파일(로컬 저장 폴더)이 기준이고, 문서마다 Yjs 문서를 하나씩 둔다.
//   로컬 변경:  store.onChange(rel) → 파일을 읽어 Yjs 에 글자 단위 차이로 반영 → 암호화해 서버로
//   원격 변경:  서버 → 복호화 → Yjs 적용 → 파일로 씀 → 화면에 'changed' 알림
//   편집 중 충돌: store.mergeHook → 편집을 시작한 시점(base)의 Yjs 상태에서 갈라져 내 변경을 적용한 뒤
//                 합친다 → 두 기기가 같은 줄을 고쳐도 글자 단위로 합쳐짐
//
// 문서 키: daily:YYYY-MM-DD, pinned:<id>  (meta: Y.Map, content: Y.Text)
//          todos, recurring              (items: Y.Map id → 항목)
//          attachments                   (files: Y.Map 이름 → { size, added, gone? })  gone = 정리해서 지운 시각
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const Y = require('yjs');
const fastDiff = require('fast-diff');
const C = require('./cloud-crypto');
const { netErrorKo } = require('./neterr');
const { imageNames, writeAtomic } = require('./store');

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
const BLANK = sha('');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COMPACT_AFTER = 200;
const SNAPS_KEEP = 12;
const CHUNK = 200_000; // 한 번에 보내는 글자 수 (서버가 받는 변경 하나는 2MB 까지)
const MAX_DATA = 2_790_000; // 2MB 를 base64 로 적은 길이
const MERGE_MAX = 300_000; // 보내지 못한 변경은 이 길이까지 하나로 모은다
const BULK = 10; // 이보다 많은 문서를 한꺼번에 쓸 때는 디스크에 닿기를 기다리지 않는다 (처음 맞출 때 앱이 오래 멈추지 않게)
const JOBS = 4; // 이미지는 몇 장씩만 함께 올리고 받는다 (한꺼번에 하면 모두 메모리에 올라온다)
const SEP = {
  md: '\n\n---\n*— 다른 기기의 내용과 함께 보존됨 —*\n\n',
  html: '<hr><div><i>— 다른 기기의 내용과 함께 보존됨 —</i></div>',
};

const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (t) => Buffer.from(String(t).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const NOTE_RE = /^(daily:\d{4}-\d{2}-\d{2}|pinned:[\w-]{1,80})$/;
const assetNames = (html) => [...new Set((String(html).match(/memo:\/\/asset\/[\w.-]+\.(?:png|jpe?g|gif|webp)/gi) || []).map((u) => u.slice(13)))];

// 할 일은 순서를 맞추지 않는다 → 순서만 다른 것을 "이 기기에서 바뀜" 으로 보지 않게
const byId = (list) => [...list].sort((a, b) => (String(a?.id) < String(b?.id) ? -1 : 1));
const listHash = (list) => sha(stable(byId(list)));

// 정렬된 JSON (비교용)
const stable = (v) =>
  JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

// 앞뒤로 같은 길이 [앞, 뒤]. 이모지(두 칸짜리 글자)의 앞 칸만 같으면 같은 것으로 치지 않는다 (Yjs 는 반으로 자른 글자를 � 로 바꾼다)
function same(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  let j = 0;
  while (i < n && a[i] === b[i]) i++;
  if (i && /[\uD800-\uDBFF]/.test(a[i - 1])) i--;
  while (j < n - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  if (j && /[\uDC00-\uDFFF]/.test(a[a.length - j])) j--;
  return [i, j];
}

// 줄 (html 은 문단) 단위로 자른다. 모두 이으면 원래 글
const TAGS = '(?:div|p|li|ul|ol|h[1-6]|blockquote|pre|table)\\b';
const LINE_END = `(?:</${TAGS}>|<br>|<hr>|\\n)`;
const LINES = new RegExp(`${LINE_END}|[\\s\\S]+?(?:${LINE_END}|(?=<${TAGS})|$)`, 'gi');
const lines = (s) => s.match(LINES) || [];

// 줄 목록끼리 견준다 → [연산(0 같음 · -1 빠짐 · 1 들어감), 줄들]
function diffLines(A, B) {
  const all = [[-1, A], [1, B]];
  const ids = new Map();
  const code = (l) => String.fromCharCode(ids.get(l) || (ids.set(l, ids.size + 1), ids.size));
  const x = A.map(code).join('');
  const y = B.map(code).join('');
  if (A.length * B.length > DIFF_MAX || ids.size > 0xd7ff) return all;
  let p = 0;
  let q = 0;
  return fastDiff(x, y).map(([op, t]) => {
    const n = t.length;
    const part = op === 1 ? B.slice(q, q + n) : A.slice(p, p + n);
    if (op !== 1) p += n;
    if (op !== -1) q += n;
    return [op, part];
  });
}

// 글자 단위 비교. 긴 글끼리 크게 다르면 수십 초씩 걸려 앱이 멈춘다
// → 줄 단위로 먼저 견주고 달라진 곳만 글자 단위로, 그래도 많으면 통째로 바꾼 것으로 본다
const DIFF_MAX = 2e7;
function diff(a, b) {
  const [i, j] = same(a, b);
  const x = a.slice(i, a.length - j);
  const y = b.slice(i, b.length - j);
  if (x.length * y.length < DIFF_MAX) return fastDiff(a, b);
  const out = [[0, a.slice(0, i)]];
  let left = DIFF_MAX * 2;
  let del = '';
  let ins = '';
  const flush = () => {
    left -= del.length * ins.length;
    if (del && ins && left > 0) out.push(...fastDiff(del, ins));
    else out.push([-1, del], [1, ins]);
    del = ins = '';
  };
  for (const [op, list] of diffLines(lines(x), lines(y))) {
    const t = list.join('');
    if (op === -1) del += t;
    else if (op === 1) ins += t;
    else {
      flush();
      out.push([0, t]);
    }
  }
  flush();
  out.push([0, a.slice(a.length - j)]);
  return out.filter(([, t]) => t);
}

// 문자열 old → new 차이를 Y.Text 에 적용
function applyDiff(ytext, oldStr, newStr) {
  if (oldStr === newStr) return;
  let pos = 0;
  for (const [op, s] of diff(oldStr, newStr)) {
    if (op === 0) pos += s.length;
    else if (op === -1) ytext.delete(pos, s.length);
    else {
      for (let i = 0; i < s.length; ) {
        let n = Math.min(CHUNK, s.length - i);
        if (/[\uD800-\uDBFF]/.test(s[i + n - 1]) && i + n < s.length) n--; // 이모지를 반으로 자르지 않게
        ytext.insert(pos, s.slice(i, i + n));
        pos += n;
        i += n;
      }
    }
  }
}

const words = (text) => text.match(/<[^>]*>|[^<\s]+/g) || []; // 낱말 · 태그

// 낱말마다 몇 번 나오는지
function bag(text) {
  const m = new Map();
  for (const w of words(text)) m.set(w, (m.get(w) || 0) + 1);
  return m;
}

// a 에 b 의 낱말이 차례대로 모두 들어 있다 (b 를 버려도 잃는 글이 없다)
function covers(a, b) {
  const list = words(a);
  let i = 0;
  return a.includes(b) || words(b).every((w) => (i = list.indexOf(w, i) + 1));
}

// 판(a)에서 파일(b)이 되려면 넣고 빼야 하는 글자 수. 빼는 쪽을 크게 친다:
// 판을 잘못 고르면 다른 기기가 쓴 글을 이 기기가 지운 것으로 보게 된다 (겹쳐 남는 것이 낫다)
function distance(a, b, count) {
  const [i, j] = same(a, b);
  const near = b.length - i - j + (a.length - i - j) * 3;
  const m = bag(a);
  let n = 0;
  for (const [w, c] of count) n += Math.max(0, c - (m.get(w) || 0)) * w.length;
  for (const [w, c] of m) n += Math.max(0, c - (count.get(w) || 0)) * w.length * 3;
  return Math.min(near, n);
}

// 어디서 갈라졌는지 모르는 두 글: 같은 줄은 한 번만 두고 한쪽에만 있는 줄은 모두 남긴다
// (지운 줄이 되살아날 수는 있어도 사라지는 글은 없다). 같은 줄이 없으면 sep 으로 이어 붙인다
function union(a, b, format, sep) {
  if (covers(a, b)) return a;
  if (covers(b, a)) return b;
  const md = format === 'md';
  const parts = md ? diffLines(a.split('\n'), b.split('\n')) : diffLines(lines(a), lines(b));
  const all = [];
  let rest = []; // a 에만 있는 줄 (고친 줄이면 바로 뒤에 b 의 줄이 온다)
  for (const [op, list] of [...parts, [0, []]]) {
    if (op === -1) rest = list;
    else {
      const mine = op ? list : [];
      const left = rest.filter((x) => !mine.some((y) => covers(y, x)));
      all.push(...left, ...(op ? mine.filter((y) => !left.some((x) => covers(x, y))) : list));
      rest = [];
    }
  }
  const ended = new RegExp(LINE_END + '$', 'i');
  const starts = new RegExp('^<' + TAGS, 'i');
  const glue = (list) => list.map((l, i) => (i && !ended.test(list[i - 1]) && !starts.test(l) ? '<br>' : '') + l).join('');
  const text = md ? all.join('\n') : glue(all);
  if (parts.some(([op, list]) => !op && list.some((l) => l.trim())) && (md || nested(text))) return text;
  return sep ? a + sep + b : md ? a + '\n' + b : glue([a, b]);
}

// 여닫는 문단 태그의 짝이 맞는지
function nested(html) {
  const open = [];
  for (const [, end, tag] of html.matchAll(new RegExp(`<(/?)(${TAGS})`, 'gi'))) {
    if (!end) open.push(tag.toLowerCase());
    else if (open.pop() !== tag.toLowerCase()) return false;
  }
  return !open.length;
}

function snapText(snap) {
  const y = new Y.Doc();
  Y.applyUpdate(y, snap);
  const s = y.getText('content').toString();
  y.destroy();
  return s;
}

function relToKey(rel) {
  let m = /^daily\/(\d{4}-\d{2}-\d{2})\.(md|html)$/.exec(rel);
  if (m) return 'daily:' + m[1];
  m = /^pinned\/([a-zA-Z0-9_-]+)\.json$/.exec(rel);
  if (m) return 'pinned:' + m[1];
  if (rel === 'todos.json') return 'todos';
  if (rel === 'recurring.json') return 'recurring';
  if (/^attachments\/[^/]+$/.test(rel)) return 'attachments';
  return null;
}
const isText = (key) => key.startsWith('daily:') || key.startsWith('pinned:');
// 문서와 맞춘 파일이 이 기기에 있는지
const onFile = (d) => !!d.lastHash && d.lastHash !== BLANK;
// 할 일이 아주 많아도 변경 하나가 서버가 받는 크기를 넘지 않게 나눈다
const parts = (list, n = 500) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));

// 멈춘 연결 하나가 다음 이미지까지 막지 않게 시간을 정해 둔다
const within = (sec) => ({ signal: AbortSignal.timeout(sec * 1000) });
const FILE_SEC = 600; // 25MB 를 느린 회선(0.4Mbps)으로도

// ---------------------------------------------------------------- 계정 (HTTP)
async function api(server, method, p, body, token, ms = 20000) {
  let res;
  try {
    res = await fetch(server.replace(/\/+$/, '') + '/v1' + p, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(ms),
    });
  } catch (e) {
    const err = new Error(netErrorKo(e, '서버'));
    err.code = 'network';
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || `서버 오류 (${res.status})`);
    err.code = data.error || 'http_' + res.status;
    err.status = res.status;
    throw err;
  }
  return data;
}

function normServer(s) {
  let v = String(s || '').trim().replace(/\/+$/, '');
  if (!v) throw new Error('서버 주소를 입력하세요.');
  if (!/^https?:\/\//.test(v)) v = 'https://' + v;
  const u = new URL(v);
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
  if (u.protocol !== 'https:' && !local) throw new Error('서버 주소는 https:// 로 시작해야 해요.');
  return v;
}

// 비밀번호에서 열쇠를 만드는 세기는 서버가 알려 준다. 앱이 정한 것보다 약하면 멈춘다:
// 서버가 뚫렸을 때, 약한 값으로 만든 열쇠를 받아 비밀번호를 쉽게 맞혀 보지 못하게
function derive(secret, kdf) {
  if (!kdf || kdf.alg !== C.KDF.alg || !(kdf.N >= C.KDF.N && kdf.r >= C.KDF.r)) throw new Error('서버가 보낸 암호 설정이 안전하지 않아 멈췄어요. 앱을 최신 버전으로 업데이트한 뒤 다시 해 주세요.');
  return C.deriveKeys(secret, kdf);
}

// 요청이 서버에 닿은 뒤 답만 끊기기도 한다. 휴대폰의 웹 화면은 그때 같은 요청을 몰래 한 번 더 보내서,
// 이미 된 일을 두고 '이미 있다' · '맞지 않는다' 는 답을 받기도 한다 → 실패하면 서버가 가진 열쇠 설정을 보고 됐는지 확인한다
const saltOf = async (server, email) => (await api(server, 'POST', '/auth/prelogin', { email }, null, 6000)).kdf.salt;
const authLogin = (server, email, authKey, device, deviceKey) => api(server, 'POST', '/auth/login', { email, authKey, device, deviceKey });

// 가입: 계정은 생겼는데 복구 코드를 보여 주지 못하는 일이 없게. 확인도 못 하면 그때 만든 열쇠를 들고 있다가,
// 다시 누르거나 로그인해서 들어온 곳이 그 계정이면 복구 코드까지 이어서 보여 준다
let unsure = null; // { id: 서버와 이메일, acc }
async function signUp(server, path, { email, password, device, deviceKey }, body) {
  const id = server + ' ' + String(email).trim().toLowerCase();
  let acc = null;
  if (unsure && unsure.id === id) {
    const k = await C.deriveKeys(password, unsure.acc.body.kdf);
    if (k.authKey.toString('base64') === unsure.acc.body.authKey) acc = unsure.acc; // 같은 비밀번호로 다시 눌렀다
  }
  if (!acc) acc = await C.makeAccount(password);
  let r;
  try {
    r = await api(server, 'POST', path, { ...body, device, deviceKey, ...acc.body });
  } catch (e) {
    try {
      if ((await saltOf(server, email)) === acc.body.kdf.salt) r = await authLogin(server, email, acc.body.authKey, device, deviceKey);
    } catch {
      unsure = { id, acc };
    }
    if (!r) throw e;
  }
  unsure = null;
  return { server, email: r.user.email, token: r.token, vaultKey: acc.vaultKey, user: r.user, recoveryCode: acc.recoveryCode };
}
function lateCode(vaultKey) {
  if (!unsure || unsure.acc.vaultKey.toString('base64') !== vaultKey.toString('base64')) return undefined;
  const code = unsure.acc.recoveryCode;
  unsure = null;
  return code;
}

const auth = {
  // 서버가 켜 둔 로그인 방법 (소셜 로그인 · 인증 메일). 옛 서버는 404 → 이메일만
  async providers({ server }) {
    server = normServer(server);
    try {
      return await api(server, 'GET', '/auth/providers');
    } catch (e) {
      if (e.status === 404) return { providers: [], verifyEmail: false };
      throw e;
    }
  },
  emailCode: ({ server, email }) => api(normServer(server), 'POST', '/auth/email/start', { email }),
  async register({ server, email, password, device, deviceKey, emailCode }) {
    server = normServer(server);
    if (String(password).length < 8) throw new Error('비밀번호는 8자 이상으로 해 주세요.');
    return signUp(server, '/auth/register', { email, password, device, deviceKey }, { email, emailCode });
  },
  async login({ server, email, password, device, deviceKey }) {
    server = normServer(server);
    const pre = await api(server, 'POST', '/auth/prelogin', { email });
    const k = await derive(password, pre.kdf);
    const r = await authLogin(server, email, k.authKey.toString('base64'), device, deviceKey);
    const vaultKey = C.open(k.wrapKey, Buffer.from(r.wrappedKey, 'base64'));
    return { server, email: r.user.email, token: r.token, vaultKey, user: r.user, recoveryCode: lateCode(vaultKey) };
  },
  // 소셜 로그인: 브라우저에서 열 주소와, 결과를 받아 올 비밀값 (비밀값은 이 기기 밖으로 나가지 않는다)
  oauthBegin({ server, provider, device, web }) {
    server = normServer(server);
    // base64url 은 휴대폰용 Buffer 에 없어서 직접 바꾼다
    const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const secret = b64url(crypto.randomBytes(32));
    const p = b64url(crypto.createHash('sha256').update(secret).digest());
    const url = `${server}/v1/oauth/start/${encodeURIComponent(provider)}?p=${p}&d=${encodeURIComponent(device || '')}${web ? '&w=1' : ''}`; // w: 끝나면 웹 앱(/app/)으로 돌아온다
    return { server, secret, url };
  },
  oauthPoll: ({ server, secret }) => api(server, 'POST', '/oauth/poll', { secret }),
  // 소셜 계정 + 메모 잠금 비밀번호
  async oauthLogin({ server, ticket, email, kdf, password, device, deviceKey }) {
    const k = await derive(password, kdf);
    const authKey = k.authKey.toString('base64');
    let r;
    try {
      r = await api(server, 'POST', '/auth/oauth/login', { ticket, authKey, device, deviceKey });
    } catch (e) {
      // 표를 이미 썼다 (먼젓번 답이 끊겼다) · 비밀번호를 넣는 데 오래 걸렸다 → 같은 비밀번호로 그냥 로그인
      if (e.code === 'oauth_ticket') r = await authLogin(server, email, authKey, device, deviceKey).catch(() => null);
      if (!r) throw e;
    }
    const vaultKey = C.open(k.wrapKey, Buffer.from(r.wrappedKey, 'base64'));
    return { server, email: r.user.email, token: r.token, vaultKey, user: r.user, recoveryCode: lateCode(vaultKey) };
  },
  async oauthRegister({ server, ticket, email, password, device, deviceKey }) {
    if (String(password).length < 8) throw new Error('잠금 비밀번호는 8자 이상으로 해 주세요.');
    return signUp(server, '/auth/oauth/register', { email, password, device, deviceKey }, { ticket });
  },
  // 비밀번호를 잊었을 때: 복구 코드로 금고 키를 되찾고 새 비밀번호를 정한다
  async recover({ server, email, code, password, device, deviceKey }) {
    server = normServer(server);
    if (String(password).length < 8) throw new Error('비밀번호는 8자 이상으로 해 주세요.');
    const start = await api(server, 'POST', '/auth/recover/start', { email });
    const rk = await derive(C.normRecovery(code), start.kdf);
    const r = await api(server, 'POST', '/auth/recover', { email, authKey: rk.authKey.toString('base64') });
    const vaultKey = C.open(rk.wrapKey, Buffer.from(r.wrapped, 'base64'));
    const kdf = C.newKdf();
    const k = await C.deriveKeys(password, kdf);
    const authKey = k.authKey.toString('base64');
    let out;
    try {
      out = await api(server, 'POST', '/auth/reset', {
        resetToken: r.resetToken, kdf, authKey,
        wrappedKey: C.seal(k.wrapKey, vaultKey).toString('base64'), device, deviceKey,
      });
    } catch (e) {
      if ((await saltOf(server, email).catch(() => '')) !== kdf.salt) throw e;
      out = await authLogin(server, email, authKey, device, deviceKey);
    }
    return { server, email: out.user.email, token: out.token, vaultKey, user: out.user };
  },
  async changePassword({ server, email, token, vaultKey, current, password }) {
    if (String(password).length < 8) throw new Error('비밀번호는 8자 이상으로 해 주세요.');
    const pre = await api(server, 'POST', '/auth/prelogin', { email });
    const old = await derive(current, pre.kdf);
    const kdf = C.newKdf();
    const k = await C.deriveKeys(password, kdf);
    try {
      await api(server, 'POST', '/auth/password', {
        authKey: old.authKey.toString('base64'), kdf, newAuthKey: k.authKey.toString('base64'),
        wrappedKey: C.seal(k.wrapKey, vaultKey).toString('base64'),
      }, token);
    } catch (e) {
      if ((await saltOf(server, email).catch(() => '')) !== kdf.salt) throw e;
    }
  },
  async deleteAccount({ server, email, token, password }) {
    const pre = await api(server, 'POST', '/auth/prelogin', { email });
    const k = await derive(password, pre.kdf);
    try {
      await api(server, 'DELETE', '/account', { authKey: k.authKey.toString('base64') }, token);
    } catch (e) {
      if ((await saltOf(server, email).catch(() => pre.kdf.salt)) === pre.kdf.salt) throw e; // 계정이 그대로 있다
    }
  },
  me: ({ server, token }) => api(server, 'GET', '/me', null, token),
  // 구독 결제: 상태 보기 · 결제 페이지 일회용 주소 받기 (결제를 받지 않는 서버는 404 / enabled:false)
  billing: ({ server, token }) => api(server, 'GET', '/billing', null, token),
  billingLink: ({ server, token }) => api(server, 'POST', '/billing/link', {}, token),
  // 관리자 계정만: 서버 관리 화면 일회용 주소
  adminLink: ({ server, token }) => api(server, 'POST', '/admin/open', {}, token),
  sessions: ({ server, token }) => api(server, 'GET', '/sessions', null, token),
  revoke: ({ server, token }, id) => api(server, 'DELETE', '/sessions/' + encodeURIComponent(id), null, token),
  logout: ({ server, token }) => api(server, 'POST', '/auth/logout', {}, token).catch(() => {}),
};

// ---------------------------------------------------------------- 실시간 동기화
class CloudSync extends EventEmitter {
  // account: { server, email, token, vaultKey(Buffer) }
  // lazyImages: 이미지를 미리 받지 않고 볼 때 받는다 (웹) → fetchImage
  // settle: 지금까지 쓴 파일이 기기에 다 저장되면 끝나는 함수 (휴대폰 · 웹: 파일 쓰기가 뒤에서 일어난다)
  constructor({ store, baseDir, account, log = () => {}, WebSocketImpl, lazyImages = false, settle = null }) {
    super();
    this.store = store;
    this.account = account;
    this.vaultKey = account.vaultKey;
    this.log = log;
    this.WS = WebSocketImpl || globalThis.WebSocket;
    // 계정 + 저장 폴더마다 따로 (저장 폴더를 바꾸면 새 폴더와 처음부터 맞춘다)
    this.dir = path.join(baseDir, sha(account.server + '|' + account.email + '|' + store.dir).slice(0, 16));
    this.vault = C.docId(this.vaultKey, ''); // 어느 계정의 기록인지
    this.docs = new Map(); // key → _doc 참고
    this.pending = new Map(); // id → { key, data, sent, failed }  아직 서버가 받지 않은 변경
    this.held = new Set(); // 연결되기 전에 고쳐 파일에만 있는 것 (_waitReady). 대기 개수에 보인다
    this.nextId = 1;
    this.saves = 0; // 지금까지 남긴 기록 수
    this.unsaved = new Set(); // 기록을 남겨야 하는 문서
    this.state = 'connecting';
    this.user = null;
    this.error = '';
    this.ready = false;
    this.cursor = 0;
    this.linked = false;
    this.stopped = false;
    this.retry = 0;
    this.applyingRemote = 0;
    this.localQueue = new Set();
    this.writeQueue = new Set();
    this.changedRels = new Set();
    this.lazyImages = lazyImages;
    this.settle = settle;
    this.jobs = [];
    this.running = 0;
    this.uploading = new Set();
    this.downloading = new Map(); // 이름 → 다 받으면 끝나는 약속
    this.later = new Set(); // 용량 · 구독 때문에 올리지 못한 이미지
    this.checkEvery = 60_000; // 연결이 살아 있는지 물어보는 간격
    this.checkWait = 15_000;
    this.heard = 0; // 서버에서 받은 메시지 수
    this._load();
    this.listed = new Set(this._doc('attachments').y.getMap('files').keys()); // 화면에 알린 이미지 (lazyImages)
  }

  // ---------------------------------------------------------------- 저장 (이 컴퓨터)
  // docs/<id>.y  문서 하나의 모든 것: Yjs 상태, 파일과 맞춘 내용, 아직 보내지 못한 변경. 한 파일이라 언제 꺼져도 서로 어긋나지 않는다.
  //              내 글은 서버로 보내기 전에, 받은 글은 파일에 쓰기 전에 쓴다 → 다시 켰을 때 어느 글이 새로 쓴 것인지 헷갈리지 않는다
  // state.json   어디까지 받았는지(cursor)와 문서마다 몇 번째 기록인지(n) → 기록이 깨졌거나 옛것이면 서버에서 처음부터 다시 받는다
  _load() {
    const dir = path.join(this.dir, 'docs');
    fs.mkdirSync(dir, { recursive: true });
    let st = this._readJson('state.json') || this._loadOld();
    if (st.vault !== this.vault) st = {}; // 계정을 지우고 같은 이메일로 다시 가입했다
    this.cursor = st.cursor || 0;
    // 메모가 하나도 없는 곳(웹 · 새로 깐 앱)은 이미 맞춘 것으로 본다 → 받는 동안 쓴 글이 "다른 기기의 내용" 과 나뉘지 않고 이어진다
    this.linked = !!st.linked || !(this.store.listDaily().length || this.store.listPinned().length);
    this.epoch = st.epoch || ''; // 서버의 되살림 번호
    this.resync = !!st.resync; // 서버가 되살아나 처음부터 다시 맞추는 중
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.y')) continue;
      try {
        this._readDoc(name);
      } catch (e) {
        this.log(`cloud ${name}: ${e.message}`);
      }
    }
    for (const [key, n] of Object.entries(st.docs || {})) {
      const d = this._doc(key);
      this.saves = Math.max(this.saves, n);
      if (d.n >= n) continue;
      this.cursor = 0;
      d.late = d.lost = true;
    }
    // 꺼져 있는 동안 고쳤거나, 파일만 쓰고 기록은 남기기 전에 꺼졌다 → 서버와 맞춘 다음 합친다 (_reconcileOne)
    for (const [key, d] of this.docs) {
      if (key === 'attachments') continue;
      const hash = this._fileHash(key);
      if (this.writeQueue.has(key) && hash !== d.lastHash && hash === this._docHash(d)) {
        this.writeQueue.delete(key); // 받은 것을 파일에 쓴 다음 꺼졌다
        this._mark(d, hash);
      } else if (hash !== d.lastHash) d.late = true;
    }
  }

  _readJson(name) {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8'));
    } catch {
      return null;
    }
  }

  // 1.2.12 까지의 기록 (meta.json · pending.json · docs/*.bin)
  _loadOld() {
    const meta = this._readJson('meta.json');
    if (!meta) return {};
    this.old = true; // 새로 다 쓴 뒤 지운다 (persist)
    const docs = {};
    const read = (key, ext) => new Uint8Array(fs.readFileSync(path.join(this.dir, 'docs', C.docId(this.vaultKey, key) + ext)));
    for (const [key, o] of Object.entries(meta.docs || {})) {
      const d = this._doc(key);
      Object.assign(d, { lastHash: o.lastHash || '', count: o.count || 0, file: o.file });
      try {
        const state = read(key, '.bin');
        if (!state[0]) throw new Error('깨진 기록'); // 0 으로 찬 파일
        Y.applyUpdate(d.y, state, 'load');
        d.n = 1;
        this.unsaved.add(d);
      } catch {
        if (!['', BLANK, sha('[]')].includes(d.lastHash)) docs[key] = 1;
      }
      if (!o.queued) continue;
      this.writeQueue.add(key);
      if (o.base) d.base = new Map(o.base);
      try {
        if (isText(key)) this._keepSnap(d, d.lastHash, read(key, '.base'));
      } catch {}
    }
    try {
      for (const { key, data } of this._readJson('pending.json') || []) this._unsent(this._doc(key), data);
    } catch {}
    return { ...meta, docs, vault: this.vault };
  }

  _docFile(key) {
    return path.join(this.dir, 'docs', C.docId(this.vaultKey, key) + '.y');
  }

  // 확인값(SHA-1) 줄 + 정보(JSON) 줄 + Yjs 상태 + 파일에 있는 옛 내용의 Yjs 상태(받은 것을 아직 파일에 쓰지 못했을 때)
  _saveDoc(d, flush) {
    const unsent = [...d.unsent.values()].map((p) => p.data);
    if (!d.y.store.clients.size && !unsent.length) return;
    const queued = this.writeQueue.has(d.key);
    const state = Y.encodeStateAsUpdate(d.y);
    const info = { key: d.key, n: ++this.saves, linked: this.linked, lastHash: d.lastHash, count: d.count, file: d.file, size: state.length, unsent };
    if (queued) Object.assign(info, { queued, items: d.base ? [...d.base] : null });
    const body = Buffer.concat([Buffer.from(JSON.stringify(info) + '\n'), state, (queued && d.snaps.get(d.lastHash)) || new Uint8Array(0)]);
    writeAtomic(this._docFile(d.key), Buffer.concat([Buffer.from(sha(body) + '\n'), body]), { flush });
    d.n = info.n;
  }

  _readDoc(name) {
    const b = fs.readFileSync(path.join(this.dir, 'docs', name));
    const body = b.subarray(41);
    // 전원이 나가면 크기만 맞고 내용이 0 으로 찬 파일이 남기도 한다
    if (sha(body) !== b.toString('latin1', 0, 40)) throw new Error('깨진 기록');
    const at = body.indexOf(10) + 1;
    const o = JSON.parse(body.toString('utf8', 0, at));
    if (path.basename(this._docFile(o.key)) !== name) return; // 예전 계정의 것
    if (o.linked) this.linked = true; // state.json 이 깨졌어도
    const d = this._doc(o.key);
    Y.applyUpdate(d.y, new Uint8Array(body.subarray(at, at + o.size)), 'load');
    Object.assign(d, { n: o.n, lastHash: o.lastHash, count: o.count, file: o.file });
    this.saves = Math.max(this.saves, o.n);
    for (const data of o.unsent) this._unsent(d, data);
    if (!o.queued) return;
    this.writeQueue.add(o.key);
    if (o.items) d.base = new Map(o.items);
    const base = body.subarray(at + o.size);
    if (base.length) this._keepSnap(d, d.lastHash, new Uint8Array(base));
  }

  // 이 문서의 기록을 새로 남겨야 한다. 잠깐 쉴 때 한꺼번에 남기되, 쉬지 않고 쓰는 중이어도 4초에 한 번은 남긴다
  _touch(d) {
    this.unsaved.add(d);
    this._persistSoon();
  }

  _persistSoon() {
    const now = Date.now();
    if (!this._persistTimer) this._persistBy = now + 4000;
    clearTimeout(this._persistTimer);
    this._persistTimer = setTimeout(() => this.persist(), Math.max(0, Math.min(800, this._persistBy - now)));
  }

  _saveDocs(which = () => true) {
    if (this.closed) return; // 이 폴더를 새로 이어받은 쪽의 기록을 덮어쓰지 않게
    const list = [...this.unsaved].filter(which);
    const flush = !this.fast && list.length <= BULK;
    for (const d of list) {
      try {
        this._saveDoc(d, flush);
        this.unsaved.delete(d);
      } catch (e) {
        this.log(`cloud save ${d.key}: ${e.message}`);
      }
    }
  }

  persist() {
    clearTimeout(this._persistTimer);
    this._persistTimer = null;
    this._saveDocs();
    this.fast = false;
    if (this.closed || this.unsaved.size) return; // 문서를 못 남겼으면 "여기까지 받았다" 도 남기지 않는다
    try {
      const docs = {};
      for (const [key, d] of this.docs) if (d.n) docs[key] = d.n;
      const { vault, cursor, linked, epoch, resync } = this;
      writeAtomic(path.join(this.dir, 'state.json'), JSON.stringify({ v: 2, vault, cursor, linked, epoch, resync, docs }));
      if (!this.old) return;
      this.old = false;
      for (const name of ['meta.json', 'pending.json']) fs.rmSync(path.join(this.dir, name), { force: true });
      const dir = path.join(this.dir, 'docs');
      for (const name of fs.readdirSync(dir)) if (/\.(bin|base)$/.test(name)) fs.rmSync(path.join(dir, name), { force: true });
    } catch (e) {
      this.log('cloud persist: ' + e.message);
    }
  }

  // ---------------------------------------------------------------- 문서
  _doc(key) {
    let d = this.docs.get(key);
    if (d) return d;
    const y = new Y.Doc();
    d = {
      key,
      y,
      n: 0, // 몇 번째 기록인지 (0 = 기록이 없다)
      lastHash: '', // 마지막으로 파일과 맞춘 내용
      file: undefined, // 그때의 { 제목, 형식 }
      count: 0, // 서버에 쌓인 변경 수
      unsent: new Map(), // 보내지 못한 변경 (this.pending 의 일부)
      snaps: new Map(), // 내용 → 그때의 Yjs 상태 (_snap)
      base: null, // 할 일: 원격 변경을 받기 직전의 목록 (id → 항목)
      late: false, // 파일이 기록보다 앞서 있다 → 맞출 때까지 파일에만 둔다
      lost: false, // 기록이 깨졌다 → 서버에서 처음부터 다시 받는다
      trail: null, // 연결하며 받은 변경 (_applyRemote)
    };
    y.on('update', (update, origin) => {
      if (origin === 'load') return;
      this._touch(d);
      if (origin !== 'remote') this._enqueue(d, update);
    });
    this.docs.set(key, d);
    return d;
  }

  _text(key) {
    const d = this.docs.get(key);
    return d ? d.y.getText('content').toString() : '';
  }

  // 지금 내용의 Yjs 상태를 기억 → 나중에 이 내용을 기준(base)으로 한 편집을 글자 단위로 합칠 수 있음
  _snap(d) {
    const text = d.y.getText('content').toString();
    const h = sha(text);
    this._keepSnap(d, h, Y.encodeStateAsUpdate(d.y));
  }

  // 파일과 문서를 이 내용으로 맞췄다
  _mark(d, hash, file = d.file) {
    if (d.lastHash === hash && stable(d.file) === stable(file)) return;
    d.lastHash = hash;
    d.file = file;
    this._touch(d);
  }

  _docHash(d) {
    if (isText(d.key)) return sha(d.y.getMap('meta').get('deleted') ? '' : d.y.getText('content').toString());
    return listHash([...d.y.getMap('items').values()]);
  }

  _fileHash(key) {
    if (key === 'todos') return listHash(this.store.readTodos());
    if (key === 'recurring') return listHash(this.store.readRecurring());
    return sha(this._localText(key).text);
  }

  _keepSnap(d, h, state) {
    d.snaps.delete(h); // 같은 글로 돌아왔으면 지금 상태로 (오래된 것부터 버리므로 맨 뒤로)
    d.snaps.set(h, state);
    while (d.snaps.size > SNAPS_KEEP) d.snaps.delete(d.snaps.keys().next().value);
  }

  // ---------------------------------------------------------------- 로컬 → 클라우드
  onLocalChange(rel) {
    // 로그아웃된 채로 고친 것도 쌓아 둔다 → 다시 로그인하면 이어서 보낸다
    if ((this.stopped && this.state !== 'loggedout') || this.applyingRemote) return;
    if (!relToKey(rel)) return;
    this.localQueue.add(rel);
    if (!this._localTimer) this._localTimer = setTimeout(() => this._drainLocal());
  }

  // 원격 변경을 적용하거나 파일에 쓰기 전에도 부른다: 방금 저장한 글을 먼저 문서에 넣어야 덮어쓰지 않는다
  _drainLocal() {
    clearTimeout(this._localTimer);
    this._localTimer = null;
    if (!this.linked) return; // 처음 연결할 때는 서버의 것을 다 받은 뒤 한 번에 맞춘다 (_reconcile)
    const rels = [...this.localQueue];
    this.localQueue.clear();
    for (const r of rels) {
      try {
        this._fromFile(r);
      } catch (e) {
        this.log(`cloud local ${r}: ${e.message}`);
      }
    }
  }

  // 파일이 base 상태(snap)에서 text 로 바뀐 것을, 그 사이 앞서 나간 문서에 글자 단위로 합친다.
  // 갈래 문서는 새 clientID 를 쓴다 (같은 ID 를 두 문서가 쓰면 Yjs 가 충돌로 본다).
  // 실제로 동시에 고친 경우에만 생기므로 기록이 크게 늘지 않는다
  _mergeFork(d, snap, base, text) {
    const fork = new Y.Doc();
    Y.applyUpdate(fork, snap);
    const ft = fork.getText('content');
    const ok = ft.toString() === base;
    if (ok) {
      applyDiff(ft, base, text);
      // 화면이 이 내용(text)을 기준으로 또 저장할 수 있으니 이 상태도 기억해 둔다
      this._keepSnap(d, sha(text), Y.encodeStateAsUpdate(fork));
      Y.applyUpdate(d.y, Y.encodeStateAsUpdate(fork, Y.encodeStateVectorFromUpdate(snap)), 'local');
    }
    fork.destroy();
    return ok;
  }

  // 저장된 글(text)을 문서에 넣는다. 받아 놓고 아직 파일에 쓰지 않은 원격 변경이 있으면 (writeQueue)
  // 파일에는 그것이 없으므로, 그대로 맞추면 다른 기기가 쓴 글을 지우게 된다 → 옛 내용에서 갈라 합친다.
  // 형식이 달라 합치지 못하고 덮어썼으면 true
  _fileText(d, rel, text, format) {
    const t = d.y.getText('content');
    const meta = d.y.getMap('meta');
    const cur = t.toString();
    let over = false;
    if (this.writeQueue.has(d.key) && cur !== text) {
      if (d.lastHash === sha(text)) return false;
      const snap = d.snaps.get(d.lastHash);
      if (snap && (meta.get('format') || format) === format && this._mergeFork(d, snap, snapText(snap), text)) {
        this._mark(d, sha(text));
        return false;
      }
      over = true; // 방금 쓴 것을 남기고, 받은 것은 기록에 남긴다
      this._keepText(rel, cur, meta.get('format') || format);
    }
    this._edit(d, text, () => applyDiff(t, cur, text));
    this._mark(d, sha(text));
    this._snap(d);
    return over;
  }

  _keepText(rel, text, format) {
    if (!text) return;
    if (rel.startsWith('pinned/')) this.store.keepVersion(rel, JSON.stringify({ content: text, format }));
    else this.store.keepVersion(rel.replace(/\.\w+$/, '.' + format), text);
  }

  _fromFile(rel) {
    const key = relToKey(rel);
    const st = this.store;
    const d = this._doc(key);
    if (key !== 'attachments' && this._waitReady(d)) {
      if (this.ready || this.held.has(key)) return;
      this.held.add(key);
      return this.emit('status', this.status());
    }
    if (key.startsWith('daily:')) {
      const date = key.slice(6);
      const r = st.readDaily(date);
      const meta = d.y.getMap('meta');
      this._edit(d, r.content, () => {
        const mine = !this.writeQueue.has(key) || !d.file || r.format !== d.file.format; // 받아 둔 형식 바꾸기를 되돌리지 않게
        const over = this._fileText(d, rel, r.content, r.format || meta.get('format'));
        if (r.format && (mine || over) && meta.get('format') !== r.format) meta.set('format', r.format);
      });
      if (r.format) this._mark(d, d.lastHash, { format: r.format });
      this.reviveImages(imageNames(r.content));
    } else if (key.startsWith('pinned:')) {
      const id = key.slice(7);
      const n = st.readPinned(id);
      const meta = d.y.getMap('meta');
      this._edit(d, n ? n.content : '', () => {
        if (!n) {
          if (!meta.get('deleted')) meta.set('deleted', true);
          return;
        }
        if (meta.get('deleted')) meta.set('deleted', false);
        const mine = (k) => (!this.writeQueue.has(key) || !d.file || n[k] !== d.file[k]) && meta.get(k) !== n[k];
        const format = mine('format');
        const over = this._fileText(d, rel, n.content, n.format);
        if (mine('title')) meta.set('title', n.title);
        if (format || over) meta.set('format', n.format);
        if (!meta.get('created') && n.created) meta.set('created', n.created);
      });
      if (n) this._mark(d, d.lastHash, { title: n.title, format: n.format });
      else this._mark(d, BLANK);
      if (n) this.reviveImages(imageNames(n.content));
    } else if (key === 'todos' || key === 'recurring') {
      const list = key === 'todos' ? st.readTodos() : st.readRecurring();
      const items = d.y.getMap('items');
      // 받아 놓고 아직 파일에 쓰지 않은 변경이 있으면, 받기 전 목록과 견줘 이 기기에서 바뀐 것만 넣는다
      const base = this.writeQueue.has(key) ? d.base : null;
      const now = new Map(list.filter((it) => it && it.id != null).map((it) => [String(it.id), it]));
      const was = base || items;
      const gone = [...was.keys()].filter((id) => !now.has(id));
      for (const part of parts([...now].filter(([id, it]) => !was.has(id) || stable(was.get(id)) !== stable(it)))) {
        d.y.transact(() => part.forEach(([id, it]) => items.set(id, it)), 'local');
      }
      d.y.transact(() => gone.forEach((id) => items.delete(id)), 'local');
      if (base) d.base = now;
      this._mark(d, listHash(list));
    } else {
      const name = rel.slice('attachments/'.length);
      if (!d.y.getMap('files').has(name)) this._upload(name);
    }
  }

  // 글과 제목 · 형식을 한 변경으로 묶는다. 아주 큰 글을 넣을 때는 묶지 않는다 → 조각마다 따로 보낸다
  _edit(d, text, fn) {
    if (text.length - d.y.getText('content').length > CHUNK) fn();
    else d.y.transact(fn, 'local');
  }

  // 지금 문서에 넣지 않고 파일에만 둔다 → 연결이 끝난 뒤 _reconcile 이 양쪽을 맞춘다
  _waitReady(d) {
    if (d.late) return true;
    if (this.ready) return false;
    // 처음 쓰는 메모: 같은 날 메모를 다른 기기에서도 새로 썼을 수 있다. 받아 놓은 변경의 기준을 모를 때도
    return !d.y.store.clients.size || (this.writeQueue.has(d.key) && !(isText(d.key) ? d.snaps.has(d.lastHash) : d.base));
  }

  _job(fn) {
    return new Promise((done) => {
      this.jobs.push(() => (this.stopped ? Promise.resolve() : fn()).catch((e) => this.log('cloud image: ' + e.message)).then(done));
      this._nextJob();
    });
  }

  _nextJob() {
    if (this.running >= JOBS || !this.jobs.length) return;
    this.running++;
    this.jobs.shift()().then(() => {
      this.running--;
      this._nextJob();
    });
  }

  _upload(name) {
    const file = this.store.attachmentPath(name);
    if (!file || !fs.existsSync(file) || this.uploading.has(name)) return;
    this.uploading.add(name);
    return this._job(() => this._uploadNow(name, file)).then(() => this.uploading.delete(name));
  }

  async _uploadNow(name, file) {
    try {
      const buf = await fs.promises.readFile(file);
      const id = C.blobId(this.vaultKey, name);
      const sealed = C.seal(this.vaultKey, buf);
      // 1) 서버에 크기를 알리고 서명된 올리기 주소를 받는다 (용량·구독 확인)
      const res = await fetch(this.account.server + '/v1/blobs/' + id, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + this.account.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ size: sealed.length }),
        ...within(30),
      });
      const r = await res.json().catch(() => ({}));
      // 용량 초과 · 구독 만료처럼 다시 해도 안 되는 것은 공간이 생기거나 다시 구독했을 때, 또는 다음에 연결될 때 해 본다
      if (!res.ok) throw Object.assign(new Error(r.message || 'HTTP ' + res.status), { later: res.status < 500 && res.status !== 429 });
      // 2) 그 주소(S3 또는 서버)로 암호문을 바로 올린다
      const up = await fetch(new URL(r.upload.url, this.account.server), { method: r.upload.method || 'PUT', body: sealed, ...within(FILE_SEC) });
      if (!up.ok) throw new Error('upload HTTP ' + up.status);
      this._doc('attachments').y.getMap('files').set(name, { size: buf.length, added: Date.now() });
      this.later.delete(name);
      this._retries?.delete('up:' + name);
    } catch (e) {
      this.log(`cloud upload ${name}: ${e.message}`);
      // 잠깐 끊긴 것이면 곧 다시 올린다 (그러지 않으면 다른 기기에서 이 이미지가 계속 비어 보인다)
      if (e.later) this.later.add(name);
      else this._again('up:' + name, () => this._upload(name));
    }
  }

  // 공간이 생겼거나 다시 구독했다. 아직도 안 되면 거기서 멈춘다
  async _uploadLater() {
    for (const name of [...this.later]) {
      this.later.delete(name);
      await this._upload(name);
      if (this.stopped || this.later.has(name)) return;
    }
  }

  // 30초 뒤에 다시. 계속 안 되면 간격을 두 배씩 늘린다 (30분까지)
  _again(id, fn) {
    if (this.stopped) return;
    const r = (this._retries ||= new Map()).get(id) || { wait: 15_000 };
    clearTimeout(r.timer);
    r.wait = Math.min(r.wait * 2, 30 * 60_000);
    r.timer = setTimeout(() => !this.stopped && fn(), r.wait);
    r.timer.unref?.();
    this._retries.set(id, r);
  }

  _download(name) {
    const file = this.store.attachmentPath(name);
    if (!file || fs.existsSync(file) || this._gone(name)) return;
    let p = this.downloading.get(name);
    if (!p) {
      p = this._job(() => this._downloadNow(name, file)).then(() => void this.downloading.delete(name));
      this.downloading.set(name, p);
    }
    return p;
  }

  async _downloadNow(name, file) {
    try {
      const meta = await fetch(this.account.server + '/v1/blobs/' + C.blobId(this.vaultKey, name), {
        headers: { Authorization: 'Bearer ' + this.account.token },
        ...within(30),
      });
      if (!meta.ok) throw new Error('HTTP ' + meta.status);
      const { download } = await meta.json();
      const res = await fetch(new URL(download.url, this.account.server), within(FILE_SEC));
      if (!res.ok) throw new Error('download HTTP ' + res.status);
      const buf = C.open(this.vaultKey, Buffer.from(await res.arrayBuffer()));
      if (this._gone(name) || this.stopped) return; // 받는 사이 다른 기기에서 정리함
      await fs.promises.writeFile(file + '.part', buf, { flush: true }); // 디스크에 다 닿은 뒤에 제 이름으로 (반쪽 이미지가 남지 않게)
      if (this.stopped) return fs.rmSync(file + '.part', { force: true });
      fs.renameSync(file + '.part', file);
      this._retries?.delete('down:' + name);
      this._emitChanged(['attachments/' + name]);
    } catch (e) {
      this.log(`cloud download ${name}: ${e.message}`);
      // 잠시 뒤 다시 시도 (네트워크 문제 등)
      if (!this.lazyImages) this._again('down:' + name, () => this._download(name));
    }
  }

  // 이미지 하나를 지금 받는다 (lazyImages). 방금 붙여넣어 아직 올라오는 중일 수 있어 몇 번 더 해 본다.
  // 그래도 못 받았으면 뒤에서 다시 해 보고, 받으면 화면에 알린다 (_downloadNow)
  async fetchImage(name) {
    const file = this.store.attachmentPath(name);
    for (let i = 0; file && i < 4 && !this.stopped && !this._gone(name); i++) {
      if (i) await new Promise((r) => setTimeout(r, 1500));
      await this._download(name);
      if (fs.existsSync(file)) return true;
    }
    if (file && !this._gone(name)) this._again('down:' + name, () => this.fetchImage(name));
    return false;
  }

  // 인터넷이 돌아왔다: 화면이 기다리는 이미지를 바로 받아 본다 (lazyImages)
  _fetchWaiting() {
    for (const id of this._retries?.keys() || []) if (this.lazyImages && id.startsWith('down:')) this._download(id.slice(5));
  }

  // 이 기기에만 있는 이미지는 올리고, 클라우드에만 있는 것은 받는다
  _syncImages() {
    const files = this._doc('attachments').y.getMap('files');
    const dir = path.join(this.store.dir, 'attachments');
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (!files.has(name) && this.store.attachmentPath(name)) this._upload(name);
    }
    this._applyGone();
    if (this.lazyImages) this._fetchWaiting();
    else for (const name of files.keys()) this._download(name);
  }

  // ---------------------------------------------------------------- 안 쓰는 이미지 정리 (lib/images.js)
  // files 에서 이름을 빼면 다른 기기(옛 버전 포함)가 새 이미지로 보고 다시 올린다 → gone 표시를 남긴다
  _gone(name) {
    return !!this._doc('attachments').y.getMap('files').get(name)?.gone;
  }

  needOnline() {
    if (!this.stopped && this.ws && this.ready && this.state === 'online') return;
    throw new Error(this.state === 'readonly' ? '구독이 끝나 읽기만 할 수 있어서 지금은 정리할 수 없어요.' : '클라우드에 연결된 뒤에 정리할 수 있어요. 인터넷 연결을 확인해 주세요.');
  }

  // 클라우드에 있는 이미지 [이름, 크기]
  imageSizes() {
    return [...this._doc('attachments').y.getMap('files')].filter(([, v]) => v && !v.gone).map(([n, v]) => [n, v.size || 0]);
  }

  // 아직 파일로 쓰지 않은 원격 메모까지 포함해 쓰는 이미지를 더한다
  addRefs(set) {
    for (const [key, d] of this.docs) {
      if (!isText(key) || d.y.getMap('meta').get('deleted')) continue;
      for (const n of imageNames(d.y.getText('content').toString())) set.add(n);
    }
  }

  // 서버에서 지우고 표시를 남긴다. 지워진 이름들을 돌려준다
  async deleteImages(names) {
    const files = this._doc('attachments').y.getMap('files');
    const done = new Set(names.filter((n) => !files.has(n) || this._gone(n))); // 이 기기에만 있는 것
    const rest = names.filter((n) => !done.has(n));
    const { server, token } = this.account;
    for (let i = 0; i < rest.length; i += 200) {
      const part = rest.slice(i, i + 200);
      let r;
      try {
        r = await api(server, 'DELETE', '/blobs', { ids: part.map((n) => C.blobId(this.vaultKey, n)) }, token);
      } catch (e) {
        if (i) break; // 앞에서 지운 것까지는 마무리한다
        if (e.status === 404 || e.status === 405) throw new Error('서버가 아직 이미지 정리를 지원하지 않아요. 서버를 업데이트한 뒤 다시 해 주세요.');
        throw e;
      }
      const ok = new Set(r.deleted);
      const now = Date.now();
      files.doc.transact(() => {
        for (const n of part) {
          if (!ok.has(C.blobId(this.vaultKey, n))) continue;
          files.set(n, { ...files.get(n), gone: now });
          done.add(n);
        }
      }, 'local');
    }
    this._uploadLater(); // 공간이 생겼다
    return done;
  }

  // 정리된 이미지를 메모에서 다시 쓰게 됨 (기록 · 휴지통에서 복원 등) → 이 기기에 파일이 있으면 다시 올린다
  reviveImages(names) {
    for (const n of new Set(names)) if (this._gone(n)) this._upload(n);
  }

  // 다른 기기가 정리한 이미지: 여기서도 안 쓰면 지우고, 메모에서 쓰면 다시 올린다.
  // 휴지통 · 기록에만 있으면 파일은 두고 다시 올리지는 않는다 (복원하면 그때 올라감)
  _applyGone() {
    const gone = [...this._doc('attachments').y.getMap('files')]
      .filter(([, v]) => v && v.gone)
      .map(([n]) => n)
      .filter((n) => {
        const f = this.store.attachmentPath(n);
        return f && fs.existsSync(f);
      });
    if (!gone.length) return;
    const refs = this.store.imageRefs();
    this.addRefs(refs.note);
    for (const n of gone) {
      if (refs.note.has(n)) this._upload(n);
      else if (!refs.trash.has(n) && !refs.history.has(n)) this.store.removeAttachment(n);
    }
  }

  // 편집 중 다른 기기에서 바뀐 경우의 병합 (store.mergeHook)
  merge(rel, base, mine, _cur, format) {
    const key = relToKey(rel);
    if (!key || !isText(key) || !this.linked || (this.stopped && this.state !== 'loggedout')) return null;
    this._drainLocal();
    const d = this.docs.get(key);
    if (!d || this._waitReady(d)) return null;
    const meta = d.y.getMap('meta');
    if ((meta.get('format') || format) !== format) return null;
    const t = d.y.getText('content');
    if (t.toString() === base) {
      this._edit(d, mine, () => applyDiff(t, base, mine));
    } else {
      const snap = d.snaps.get(sha(base));
      if (!snap) return null; // 기준 상태를 모르면 기본(줄 단위) 병합
      if (!this._mergeFork(d, snap, base, mine)) return null;
    }
    const content = t.toString();
    this._mark(d, sha(content));
    this._snap(d);
    return { content };
  }

  // ---------------------------------------------------------------- 클라우드 → 로컬
  _applyRemote(key, update) {
    const d = this._doc(key);
    this._drainLocal();
    // 연결하며 받는 동안의 판들: 파일이 그중 어느 것에서 갈라져 나왔는지 찾을 때 쓴다 (_closest · _reconcileOne)
    const trail = !this.ready && key !== 'attachments';
    if (trail && isText(key)) {
      if (!d.trail) d.fresh = !d.late && !d.y.store.clients.size; // 이 기기는 모르던 메모
      (d.trail ||= [Y.encodeStateAsUpdate(d.y)]).push(update);
    } else if (trail) d.trail ||= new Map(d.y.getMap('items')); // 할 일은 항목마다 마지막 모습 (지워진 것까지)
    // 적용 직전 상태 = 파일에 있고 지금 화면이 보고 있는 기준. 파일에 쓰기 전에 또 받으면 처음 것을 그대로 둔다
    if (!this.writeQueue.has(key)) {
      if (!d.lastHash && this.linked) d.lastHash = isText(key) ? BLANK : listHash([]); // 처음 보는 문서 = 이 기기에는 아직 없다
      if (isText(key)) this._snap(d);
      else if (key !== 'attachments') d.base = d.lastHash ? new Map(d.y.getMap('items')) : null;
    }
    Y.applyUpdate(d.y, update, 'remote');
    this.writeQueue.add(key);
    if (trail && !isText(key)) for (const [id, it] of d.y.getMap('items')) d.trail.set(id, it);
    // 따라잡는 중에는 파일을 쓰지 않는다: 끝난 뒤 _reconcile 이 로컬 변경과 맞춰 본 다음 쓴다
    if (this.ready && !this._writeTimer) this._writeTimer = setTimeout(() => this._flushWrites(), 30);
  }

  _flushWrites() {
    this._writeTimer = null;
    this._drainLocal();
    const rels = [];
    const first = new Set([...this.writeQueue].map((k) => this.docs.get(k)).filter((d) => d.key !== 'attachments' && !onFile(d)));
    for (const key of this._takeQueue()) {
      try {
        rels.push(...this._toFile(key));
      } catch (e) {
        this.log(`cloud write ${key}: ${e.message}`);
      }
    }
    // 이 기기에 처음 생긴 메모는 바로 기록한다. 기록이 없는 채로 이어 쓰다가 꺼지면 다른 기기의 글과 이어지지 않아 겹쳐 들어간다
    this._saveDocs((d) => first.has(d));
    if (rels.length) this._emitChanged(rels);
  }

  // 파일에 쓸 문서들. 먼저 "받았지만 아직 파일에 쓰지 못함" 으로 기록하고 (이 기기에 없던 메모는 잃을 것이 없으니 빼고),
  // 다 쓴 다음 그 표시를 지워 다시 기록하게 한다
  _takeQueue() {
    const keys = [...this.writeQueue];
    this.fast = keys.length > BULK;
    this._saveDocs(onFile);
    this.writeQueue.clear();
    for (const key of keys) this._touch(this.docs.get(key));
    return keys;
  }

  _emitChanged(rels) {
    for (const r of rels) this.changedRels.add(r);
    clearTimeout(this._changedTimer);
    this._changedTimer = setTimeout(() => {
      const list = [...this.changedRels];
      this.changedRels.clear();
      this.emit('changed', list);
    }, 40);
  }

  // Yjs 문서 → 파일. 바뀐 파일 경로 목록을 돌려준다
  _toFile(key) {
    const d = this.docs.get(key);
    if (!d) return [];
    const st = this.store;
    const flush = !this.fast || !!d.unsent.size;
    this.applyingRemote++;
    try {
      if (key.startsWith('daily:')) {
        const date = key.slice(6);
        if (!DATE_RE.test(date)) return [];
        const text = d.y.getText('content').toString();
        const format = d.y.getMap('meta').get('format') || 'html';
        const cur = st.readDaily(date);
        this._mark(d, sha(text), { format });
        this.reviveImages(imageNames(text));
        if (cur.content === text && (cur.format === format || (!cur.format && !text))) return [];
        st.writeDaily(date, text, format, { flush });
        return [`daily/${date}.${format}`];
      }
      if (key.startsWith('pinned:')) {
        const id = key.slice(7);
        const meta = d.y.getMap('meta');
        let cur = null;
        try {
          cur = st.readPinned(id);
        } catch {
          st.setAside(`pinned/${id}.json`); // 깨진 파일은 옆에 남겨 두고 다시 받는다
        }
        if (meta.get('deleted')) {
          this._mark(d, BLANK);
          if (cur) st.deletePinned(id);
          return cur ? [`pinned/${id}.json`] : [];
        }
        const text = d.y.getText('content').toString();
        const title = meta.get('title') ?? cur?.title ?? '새 메모';
        const format = meta.get('format') || cur?.format || 'html';
        this._mark(d, sha(text), { title, format });
        this.reviveImages(imageNames(text));
        if (cur && cur.content === text && cur.title === title && cur.format === format) return [];
        if (!cur && !meta.size && !text) return [];
        st.writePinned({ id, title, format, content: text, created: meta.get('created') }, { flush });
        return [`pinned/${id}.json`];
      }
      if (key === 'todos' || key === 'recurring') {
        const items = [...d.y.getMap('items').values()];
        const cur = key === 'todos' ? st.readTodos() : st.readRecurring();
        this._mark(d, listHash(items));
        if (listHash(cur) === d.lastHash) return [];
        if (key === 'todos') st.writeTodos(items, { keepUpdated: true });
        else st.writeRecurring(items, { keepUpdated: true });
        return [key + '.json'];
      }
      if (key === 'attachments') {
        this._applyGone();
        const names = [...d.y.getMap('files').keys()];
        if (!this.lazyImages) for (const name of names) this._download(name);
        // 글이 먼저 오고 이미지는 나중에 올라온다 → 새 이름을 알려, 빈 채로 보이던 자리를 화면이 다시 달라고 하게 한다
        const added = this.lazyImages ? names.filter((n) => !this.listed.has(n)) : [];
        this.listed = new Set(names);
        return added.map((n) => 'attachments/' + n);
      }
      return [];
    } finally {
      this.applyingRemote--;
    }
  }

  // ---------------------------------------------------------------- 처음 연결 / 다시 켰을 때 맞추기
  _localKeys() {
    const keys = new Set();
    for (const date of this.store.listDaily()) keys.add('daily:' + date);
    for (const p of this.store.listPinned()) keys.add('pinned:' + p.id);
    keys.add('todos');
    keys.add('recurring');
    return keys;
  }

  _reconcile() {
    const keys = this._localKeys();
    const gone = this._vanished(keys);
    this.keepAll = gone > 0;
    for (const k of this.docs.keys()) keys.add(k);
    const rels = [];
    for (const key of keys) {
      try {
        rels.push(...this._reconcileOne(key));
      } catch (e) {
        this.log(`cloud reconcile ${key}: ${e.message}`);
      }
    }
    try {
      this._syncImages();
    } catch (e) {
      this.log('cloud attachments: ' + e.message);
    }
    this.linked = true;
    this.persist();
    if (rels.length) this._emitChanged(rels);
    if (gone) this.emit('notice', `저장 폴더에서 메모 ${gone}개가 사라져 있어서, 지우지 않고 클라우드에서 다시 받았어요.`);
  }

  // 앱이 꺼진 사이 저장 폴더가 통째로 비었거나 절반 넘게 사라졌으면 (폴더를 옮김 · 지움 · 디스크 문제) 그 수.
  // 지운 것으로 보면 클라우드와 다른 기기의 메모까지 모두 지워진다 (lib/sync.js 의 massDelete 와 같은 까닭)
  _vanished(local) {
    if (!this.linked) return 0;
    const known = [...this.docs].filter(([key, d]) => isText(key) && onFile(d));
    const gone = known.filter(([key]) => !local.has(key)).length;
    return gone === known.length || (gone >= 5 && gone * 2 > known.length) ? gone : 0;
  }

  _localText(key) {
    if (key.startsWith('daily:')) {
      const r = this.store.readDaily(key.slice(6));
      // 앱은 빈 메모를 파일로 남기지 않는다 → 비었거나 0 으로 찬 파일은 깨진 것이다. 지운 것으로 보지 않는다
      const broken = !!r.format && !r.content.replace(/[\s\0]/g, '');
      return { exists: !!r.format && !broken, broken, text: broken ? '' : r.content, format: r.format };
    }
    let n;
    try {
      n = this.store.readPinned(key.slice(7));
    } catch {
      return { exists: false, broken: true, text: '' };
    }
    return { exists: !!n, text: n ? n.content : '', format: n?.format, title: n?.title, created: n?.created };
  }

  _reconcileOne(key) {
    const d = this._doc(key);
    const { trail } = d;
    d.trail = null;
    d.late = false;
    const { lost } = d;
    d.lost = false;
    if (key === 'todos' || key === 'recurring') {
      const items = d.y.getMap('items');
      if (!this.linked || !d.y.store.clients.size || this._fileHash(key) !== d.lastHash) {
        // 처음 연결했거나 꺼져 있는 동안 로컬에서 바뀜 → 항목마다 더 최근 것을 남긴다
        const t = (x) => Number(x.updated || x.created || 0);
        for (const part of parts(key === 'todos' ? this.store.readTodos() : this.store.readRecurring())) {
          d.y.transact(() => {
            for (const it of part) {
              const id = String(it.id);
              const cur = items.get(id) || trail?.get(id); // 클라우드에 있다가 없어진 것은 다른 기기에서 지운 것이다
              if (!cur || t(it) > t(cur)) items.set(id, it);
            }
          }, 'local');
        }
        // 그 사이 이 기기에서 지운 것 (지운 뒤 다른 기기에서 고쳤으면 그대로 둔다)
        d.y.transact(() => {
          for (const [id, at] of this.store.deletedItems(key)) if (items.has(id) && at > t(items.get(id))) items.delete(id);
        }, 'local');
      }
      return this._toFile(key);
    }
    if (key === 'attachments' || !isText(key)) return [];

    const L = this._localText(key);
    const t = d.y.getText('content');
    const meta = d.y.getMap('meta');
    const remote = t.toString();
    const known = d.y.store.clients.size > 0; // 클라우드에 아무 기록도 없으면 (계정을 새로 만듦 · 기록이 깨짐) 새 메모로 보고 올린다
    const remoteExists = (remote !== '' || meta.size > 0) && !meta.get('deleted');
    const rel = key.startsWith('daily:') ? `daily/${key.slice(6)}.${L.format}` : `pinned/${key.slice(7)}.json`;
    // 연결이 없는 동안 이 기기에서 제목 · 형식을 바꿨다
    const renamed = this.linked && L.exists && d.file && remoteExists && L.title !== d.file.title && L.title !== meta.get('title');
    const reformed = this.linked && L.exists && d.file && remoteExists && L.format !== d.file.format && L.format !== meta.get('format');
    const localHash = sha(L.exists ? L.text : '');
    const localChanged = !this.linked || !known || localHash !== d.lastHash;
    const remoteChanged = !this.linked || sha(remote) !== d.lastHash;

    if (L.exists && localChanged && (L.text !== remote || !known)) {
      let text = L.text;
      if (remoteExists && remoteChanged && remote) {
        // 양쪽 다 바뀜
        const fmt = meta.get('format') || L.format || 'html';
        if (reformed) this._keepText(rel, remote, fmt); // 형식이 달라 합칠 수 없다 → 진 쪽은 기록에
        else if (this.linked && L.format !== fmt) {
          this._keepText(rel, L.text, L.format);
          text = remote;
        } else text = this._mergeBoth(d, trail, L.text, remote, fmt, !lost);
      }
      this._edit(d, text, () => {
        if (L.format && !meta.get('format')) meta.set('format', L.format);
        if (key.startsWith('pinned:')) {
          if (meta.get('deleted')) meta.set('deleted', false);
          if (!meta.get('title')) meta.set('title', L.title);
          if (!meta.get('created') && L.created) meta.set('created', L.created);
          if (!meta.get('format')) meta.set('format', L.format);
        }
        applyDiff(t, t.toString(), text);
      });
    } else if (!L.exists && !L.broken && !this.keepAll && this.linked && remoteExists && !remoteChanged && onFile(d)) {
      // 꺼져 있는 동안 이 컴퓨터에서 지움
      d.y.transact(() => {
        if (key.startsWith('pinned:')) meta.set('deleted', true);
        else applyDiff(t, remote, '');
      }, 'local');
    }
    if (renamed || reformed) {
      d.y.transact(() => {
        if (renamed) meta.set('title', L.title);
        if (reformed) meta.set('format', L.format);
      }, 'local');
    }
    const rels = this._toFile(key);
    this._snap(d);
    return rels;
  }

  // 연결이 없는 사이 이 기기의 파일(mine)과 클라우드(remote)가 모두 바뀌었다 → 합친 글
  _mergeBoth(d, trail, mine, remote, format, sure) {
    const { state, exact } = this._closest(d, trail || [Y.encodeStateAsUpdate(d.y)], mine);
    const base = snapText(state);
    // 처음 연결했거나 서로 모르던 메모, 기록이 깨진 메모는 예전 판과 똑같을 때만 (다른 기기의 글을 지운 것으로 보지 않게)
    if (exact || (base && sure && this.linked && !(trail && d.fresh))) {
      this._mergeFork(d, state, base, mine);
      return d.y.getText('content').toString();
    }
    return union(remote, mine, format, this.linked ? '' : SEP[format] || SEP.html);
  }

  // 파일이 갈라져 나온 판. 받은 변경을 차례로 얹어 보며 파일과 똑같은 판을 찾는다. 없으면 기록에 있는 두 판
  // (파일과 맞췄던 내용, 받았지만 파일에는 썼는지 모르는 내용) 가운데 파일과 더 비슷한 것
  _closest(d, trail, mine) {
    const count = bag(mine);
    const y = new Y.Doc();
    let best = { cost: Infinity };
    for (const [i, u] of [d.snaps.get(d.lastHash), ...trail].entries()) {
      if (!u) continue;
      Y.applyUpdate(y, u);
      const text = y.getText('content').toString();
      const exact = text === mine;
      const cost = exact ? -1 : i < 2 ? distance(text, mine, count) : Infinity;
      if (cost < best.cost) best = { cost, exact, state: Y.encodeStateAsUpdate(y) };
      if (exact) break;
    }
    y.destroy();
    return best;
  }

  // ---------------------------------------------------------------- 서버 연결
  _setState(state, error = '') {
    this.state = state;
    this.error = error;
    this.emit('status', this.status());
  }

  // 서버에서 새로 받은 계정 정보. 연결을 켜 둔 채 구독이 끝나거나 다시 시작돼도 바로 반영한다
  setUser(user) {
    const room = (u) => (u && u.active ? u.quota - u.usage : 0);
    const more = room(user) > room(this.user);
    const changed = JSON.stringify(user) !== JSON.stringify(this.user);
    this.user = user;
    if (!this.ready) return;
    if (!user.active) {
      if (this.state !== 'readonly') return this._setState('readonly');
    } else if (this.state === 'readonly') this._setState('online');
    else if (changed) this.emit('status', this.status());
    if (!user.active) return;
    this._sendPending();
    if (more) this._uploadLater();
  }

  status() {
    return {
      state: this.state,
      error: this.error,
      user: this.user,
      email: this.account.email,
      server: this.account.server,
      pending: this.pending.size + this.held.size,
      linked: this.linked,
    };
  }

  // 아직 서버에 없는 것이 이 기기에 있는지 (웹은 탭을 닫으면 사라질 수 있어서 닫기 전에 묻는다)
  hasUnsent() {
    if (this.pending.size || this.localQueue.size || this.uploading.size || this.later.size) return true;
    if ([...(this._retries?.keys() || [])].some((id) => id.startsWith('up:'))) return true;
    if (this.ready) return false;
    // 연결되기 전에 쓴 것은 파일에만 있다 (_waitReady)
    const empty = (key) => (isText(key) ? BLANK : listHash([]));
    return [...this.docs].some(([key, d]) => key !== 'attachments' && this._fileHash(key) !== (d.lastHash || empty(key)));
  }

  start() {
    this.stopped = false;
    this.closed = false;
    this._connect();
    this._startCheck();
  }

  // 끊긴 줄 모르는 연결을 찾아낸다. 절전에서 깨어나거나 네트워크가 바뀌면 닫혔다는 소식이 오지 않아,
  // 이어진 것처럼 보이면서 다른 기기의 변경이 오지 않는다. 답(pong)에는 새 계정 정보도 들어 있다
  _startCheck() {
    clearInterval(this._checkTimer);
    this._checkTimer = setInterval(() => {
      if (this.stopped || !this.ws) return;
      if (this.ready) return this._ask(this.checkWait);
      if (this.heardThen === this.heard) this._reopen(); // 이어지다 만 채로 멈춰 있다
      this.heardThen = this.heard;
    }, this.checkEvery);
    this._checkTimer.unref?.();
  }

  _ask(wait) {
    const { ws, heard } = this;
    const at = Date.now();
    const left = ws.bufferedAmount || 0;
    try {
      ws.send('{"t":"ping"}');
    } catch {}
    clearTimeout(this._askTimer);
    this._askTimer = setTimeout(
      () => {
        if (this.ws !== ws || this.stopped || this.heard !== heard) return;
        // 그 사이 기기가 잠들어 있었거나, 느린 회선으로 큰 변경을 올리는 중이다 → 다시 물어본다
        if (Date.now() - at > wait * 5 + 5000 || (left && ws.bufferedAmount < left)) return this._ask(wait);
        this._reopen();
      },
      left ? wait * 4 : wait,
    );
    this._askTimer.unref?.();
  }

  _reopen() {
    const ws = this.ws;
    this._lost();
    try {
      ws.close();
    } catch {}
    this._connect();
  }

  // 답을 받지 못한 것은 다음에 이어지면 다시 보낸다 (같은 변경이 두 번 가도 괜찮다)
  _lost() {
    this.ws = null;
    this.ready = false;
    clearTimeout(this._askTimer);
    for (const p of this.pending.values()) p.sent = p.failed = false;
    this._compacting?.clear();
  }

  _connect() {
    if (this.stopped) return;
    clearTimeout(this._retryTimer);
    if (this.resync && !this.seen) {
      this.cursor = 0;
      this.seen = new Map(); // key → 서버에서 받은 변경들
    }
    const url = this.account.server.replace(/^http/, 'ws') + '/v1/sync';
    let ws;
    try {
      ws = new this.WS(url);
    } catch (e) {
      return this._scheduleRetry(e.message);
    }
    this.ws = ws;
    this.ready = false;
    this.heardThen = -1;
    if (this.state !== 'readonly') this._setState(this.retry ? 'offline' : 'connecting', this.error);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', token: this.account.token, since: this.cursor }));
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.heard++;
      let m;
      try {
        m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      } catch {
        return;
      }
      try {
        this._onMessage(m);
      } catch (e) {
        this.log('cloud message: ' + (e.stack || e.message));
      }
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this._lost();
      if (this.stopped) return;
      if (ev.code === 4401) {
        this.stopped = true;
        clearInterval(this._checkTimer);
        this.kicked = true;
        if (!this.leaving) this._kickedOut();
        return;
      }
      this._scheduleRetry();
    };
    ws.onerror = () => {};
  }

  _scheduleRetry(msg) {
    if (this.stopped) return;
    this.retry = Math.min(this.retry + 1, 6);
    const delay = Math.min(30000, 1000 * 2 ** (this.retry - 1)) * (0.8 + Math.random() * 0.4);
    this._setState('offline', msg || '');
    this._retryTimer = setTimeout(() => this._connect(), delay);
  }

  _kickedOut() {
    this._setState('loggedout', '다른 곳에서 로그아웃되었어요. 다시 로그인해 주세요.');
  }

  // 이 기기에서 직접 로그아웃 · 계정 삭제: 서버가 연결을 끊어도 "다른 곳에서 로그아웃" 이라고 하지 않는다
  async leave(run) {
    this.leaving = true;
    try {
      return await run();
    } catch (e) {
      this.leaving = false; // 못 나갔다 → 그사이 끊겼으면 이제 알린다
      if (this.kicked) this._kickedOut();
      throw e;
    }
  }

  // 네트워크가 돌아왔거나 절전에서 깨어남
  reconnectNow() {
    if (this.stopped) return;
    if (this.ws && this.ready) {
      this._fetchWaiting();
      return this._ask(5000); // 이어져 있는 줄 알지만 끊겼을 수 있다
    }
    this.retry = 0;
    if (this.ws) this._reopen();
    else this._connect();
  }

  _onMessage(m) {
    if (m.t === 'welcome') {
      this.user = m.user;
      // 서버를 예전 백업으로 되살렸다 (되살림 번호가 다르거나, 서버의 끝 번호가 내가 받은 번호보다 앞이다)
      // → 처음부터 다시 받아 맞추고, 서버에 없는 것은 이 기기가 다시 올린다
      const back = (this.epoch && m.epoch && m.epoch !== this.epoch) || m.head < this.cursor;
      this.epoch = m.epoch || this.epoch;
      if (back) {
        this.log('cloud: 서버가 되살아남 → 처음부터 다시 맞춤');
        this.resync = true;
        this.seen = null;
        this.persist();
        this._reopen();
      }
    } else if (m.t === 'pong') {
      if (m.user) this.setUser(m.user);
      else this._sendPending();
    } else if (m.t === 'upd') {
      let opened;
      try {
        opened = C.openUpdate(this.vaultKey, Buffer.from(m.data, 'base64'));
      } catch {
        this.log('cloud: 열 수 없는 업데이트 ' + m.seq);
        this.cursor = Math.max(this.cursor, m.seq);
        return;
      }
      if (this.seen) this.seen.set(opened.docKey, [...(this.seen.get(opened.docKey) || []), opened.update]);
      this._applyRemote(opened.docKey, opened.update);
      const d = this.docs.get(opened.docKey);
      if (d) d.count++;
      this.cursor = Math.max(this.cursor, m.seq);
      this._persistSoon();
    } else if (m.t === 'ready') {
      this.cursor = Math.max(this.cursor, m.seq);
      this.ready = true;
      this.retry = 0;
      if (this.seen) this._pushMissing();
      this._drainLocal();
      this.localQueue.clear();
      this.held.clear();
      clearTimeout(this._writeTimer);
      this._writeTimer = null;
      this._takeQueue(); // _reconcile 이 모든 문서를 확인한다
      this._reconcile();
      this._setState(this.user && !this.user.active ? 'readonly' : 'online');
      this._sendPending();
      this.emit('ready');
    } else if (m.t === 'ack') {
      this._onAck(m);
    } else if (m.t === 'err') {
      this.error = m.message || m.code;
    }
  }

  // 되살아난 서버에 없는 것을 올린다: 서버에서 받은 것(과 어차피 보낼 것)만으로 만든 문서에
  // 이 기기의 문서를 더해 보고, 늘어난 만큼만 보낸다
  _pushMissing() {
    for (const p of this.pending.values()) this.seen.set(p.key, [...(this.seen.get(p.key) || []), this._unseal(p)]);
    for (const [key, d] of this.docs) {
      if (!d.y.store.clients.size) continue;
      const y = new Y.Doc();
      const have = this.seen.get(key);
      if (have) Y.applyUpdate(y, Y.mergeUpdates(have));
      const more = [];
      y.on('update', (u) => more.push(u));
      Y.applyUpdate(y, Y.encodeStateAsUpdate(d.y, Y.encodeStateVector(y)));
      y.destroy();
      if (more.length) this._enqueue(d, Y.mergeUpdates(more));
    }
    this.seen = null;
    this.resync = false;
    this.persist();
  }

  _unseal(p) {
    return C.openUpdate(this.vaultKey, Buffer.from(p.data, 'base64')).update;
  }

  _unsent(d, data) {
    const p = { key: d.key, data };
    d.unsent.set(this.nextId, p);
    this.pending.set(this.nextId++, p);
  }

  _enqueue(d, update) {
    const p = [...d.unsent.values()].pop();
    const merge = p && !p.sent && p.data.length + update.length < MERGE_MAX; // 오래 보내지 못해도 끝없이 쌓이지 않게
    if (merge) update = Y.mergeUpdates([this._unseal(p), update]);
    const data = C.sealUpdate(this.vaultKey, d.key, update).toString('base64');
    if (merge) p.data = data;
    else this._unsent(d, data);
    this._touch(d);
    this._sendSoon();
    this.emit('status', this.status());
  }

  // 보내기 전에 기록부터 남긴다. 기록 없이 꺼지면, 되돌아온 내 글을 다른 기기의 글로 보고 한 번 더 넣게 된다
  _sendSoon() {
    if (this._sending) return;
    this._sending = true;
    queueMicrotask(() => {
      this._sending = false;
      this._saveDocs();
      this._sendPending(false);
    });
  }

  _send(id) {
    const p = this.pending.get(id);
    if (!p || p.sent || !this.ws || !this.ready || this.state === 'readonly') return;
    if (p.data.length > MAX_DATA) return this._onAck({ id, error: 'too_large' });
    p.sent = true;
    this.ws.send(JSON.stringify({ t: 'push', id, doc: C.docId(this.vaultKey, p.key), data: p.data }));
  }

  // retry: 저장 공간이 차서 보내지 못한 것도
  _sendPending(retry = true) {
    if (!this.ws || !this.ready || this.state === 'readonly') return;
    const room = this.user?.quota ? this.user.quota - this.user.usage : Infinity;
    let wait = false;
    for (const [id, p] of this.pending) {
      if (p.sent || (p.failed && !(retry && p.data.length * 0.75 < room))) continue;
      if (this.settle && p.kept !== p.data) wait = true;
      else this._send(id);
    }
    if (wait) this._keep(retry);
  }

  // 보낼 것의 기록이 기기에 다 저장될 때까지 기다렸다가 보낸다 (_sendSoon 과 같은 까닭)
  async _keep(retry) {
    this._keepRetry ||= retry;
    if (this._keeping) return;
    this._keeping = true;
    this._saveDocs();
    const now = [...this.pending.values()].map((p) => [p, p.data]);
    try {
      await this.settle();
    } catch {}
    for (const [p, data] of now) p.kept = data; // 저장할 공간이 없어도 서버에는 보낸다
    this._keeping = false;
    retry = this._keepRetry;
    this._keepRetry = false;
    if (!this.stopped) this._sendPending(retry);
  }

  _onAck(m) {
    if (this._compacting?.has(m.id)) {
      const key = this._compacting.get(m.id);
      this._compacting.delete(m.id);
      if (!m.error) {
        const d = this.docs.get(key);
        d.count = 0;
        this.cursor = Math.max(this.cursor, m.seq);
        this._touch(d);
      }
      return;
    }
    const p = this.pending.get(m.id);
    if (!p) return;
    const d = this.docs.get(p.key);
    const done = () => {
      this.pending.delete(m.id);
      d.unsent.delete(m.id);
      this._touch(d);
    };
    if (m.error) {
      p.sent = false;
      if (m.error === 'plan_expired') {
        if (this.user) this.user.active = false;
        this._setState('readonly', m.message);
        return;
      }
      if (m.error === 'too_large') {
        done();
        this.log(`cloud: 너무 큰 변경을 건너뜀 (${p.key})`);
        this.emit('notice', '메모가 너무 커서 다른 기기와 맞추지 못했어요. 나누어 적어 주세요.');
      } else {
        // 저장 공간이 찼거나 서버 문제 → 이어서 쓴 것과 모아 두었다가 다시 보낸다 (_startCheck · setUser)
        p.failed = true;
        this._setState('error', m.message || m.error);
      }
      return;
    }
    done();
    this.cursor = Math.max(this.cursor, m.seq);
    if (++d.count >= COMPACT_AFTER && !d.unsent.size) this._compact(p.key);
    const failed = [...this.pending.values()].some((x) => x.failed);
    if (this.state === 'error' && !failed) return this._setState('online');
    this.emit('status', this.status());
    if (!failed || Date.now() < (this._askNext || 0)) return;
    this._askNext = Date.now() + 5000;
    this._ask(this.checkWait); // 다시 받아 준다 → 공간이 얼마나 남았는지 물어보고 못 보낸 것을 이어서 보낸다
  }

  // 업데이트가 많이 쌓인 문서를 스냅샷 하나로 (서버 용량 · 새 기기 받는 시간 절약)
  _compact(key) {
    const d = this.docs.get(key);
    if (!d || !this.ready) return;
    const data = C.sealUpdate(this.vaultKey, key, Y.encodeStateAsUpdate(d.y)).toString('base64');
    if (data.length > MAX_DATA) return void (d.count = 0); // 한 번에 보낼 수 없을 만큼 크면 쌓인 그대로 둔다
    const id = this.nextId++;
    (this._compacting ||= new Map()).set(id, key);
    this.ws.send(JSON.stringify({ t: 'compact', id, doc: C.docId(this.vaultKey, key), upTo: this.cursor, data }));
  }

  // 종료 전: 보낼 게 남았으면 잠깐 기다린다
  async flush(timeout = 3000) {
    this._drainLocal();
    this._saveDocs();
    this._sendPending();
    const t0 = Date.now();
    const busy = () => this._keeping || [...this.pending.values()].some((p) => p.sent);
    while (this.ready && busy() && Date.now() - t0 < timeout) await new Promise((r) => setTimeout(r, 50));
    this.persist();
  }

  stop() {
    this._drainLocal();
    if (this.ready) this._flushWrites();
    this._saveDocs();
    this._sendPending();
    this.stopped = true;
    this.state = 'stopped';
    for (const t of [this._retryTimer, this._writeTimer, this._askTimer]) clearTimeout(t);
    clearInterval(this._checkTimer);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    this.persist();
    this.closed = true;
  }

  // ---------------------------------------------------------------- 링크 공유 (PROTOCOL.md 4장)
  // 공유마다 새 열쇠 K 로 메모 묶음(이미지 포함)을 암호화해 올린다. 링크: <서버>/s/<id>#<K>
  // 어느 메모의 공유인지와 K 는 금고 열쇠로 암호화한 meta 에 담아, 내 다른 기기도 같은 공유를 고칠 수 있다.
  async shares() {
    const { server, token } = this.account;
    const r = await api(server, 'GET', '/shares', null, token);
    const out = [];
    for (const sh of r.shares || []) {
      let m;
      try {
        m = JSON.parse(C.open(this.vaultKey, Buffer.from(sh.meta, 'base64')).toString('utf8'));
      } catch {
        continue; // 다른 계정 열쇠 등 (없어야 정상)
      }
      if (!m || !NOTE_RE.test(m.note || '') || !m.key) continue;
      out.push({
        id: sh.id, note: m.note, title: m.title || '', key: m.key, link: `${server.replace(/\/+$/, '')}/s/${sh.id}#${m.key}`,
        expires: sh.expires, views: sh.views, updated: sh.updated, size: sh.size, disabled: sh.disabled,
      });
    }
    this._shares = out;
    return out;
  }

  async _shareBox(key, { note, title, html }) {
    const images = {};
    for (const n of assetNames(html)) {
      const f = this.store.attachmentPath(n);
      if (this.lazyImages) await this.fetchImage(n);
      // 휴대폰 · 웹은 이미지를 비동기로만 읽을 수 있다
      if (f && fs.existsSync(f)) images[n] = (await fs.promises.readFile(f)).toString('base64');
    }
    const box = C.seal(key, Buffer.from(JSON.stringify({ v: 1, title: String(title || ''), html: String(html || ''), images, updated: Date.now() }), 'utf8'));
    const meta = C.seal(this.vaultKey, Buffer.from(JSON.stringify({ note, key: b64url(key), title: String(title || '').slice(0, 200) }), 'utf8')).toString('base64');
    return { box, meta };
  }

  async _putBox(upload, box) {
    const res = await fetch(new URL(upload.url, this.account.server), { method: upload.method || 'PUT', body: box, ...within(FILE_SEC) }).catch((e) => {
      throw new Error(netErrorKo(e, '서버'));
    });
    if (!res.ok) throw new Error(`공유 내용을 올리지 못했어요 (${res.status})`);
  }

  // 공유 만들기 (이미 공유 중이면 내용 · 기한만 고침). expires: null(기한 없음) | 끝나는 시각(ms) | undefined(그대로)
  async share({ note, title, html, expires }) {
    if (!NOTE_RE.test(String(note))) throw new Error('공유할 메모를 찾지 못했어요.');
    const { server, token } = this.account;
    const cur = (await this.shares()).find((x) => x.note === note);
    const key = cur ? fromB64url(cur.key) : crypto.randomBytes(32);
    const { box, meta } = await this._shareBox(key, { note, title, html });
    const r = cur
      ? await api(server, 'PUT', '/shares/' + cur.id, { size: box.length, meta, ...(expires !== undefined ? { expires } : {}) }, token)
      : await api(server, 'POST', '/shares', { size: box.length, meta, expires: expires ?? null }, token);
    await this._putBox(r.upload, box);
    return (await this.shares()).find((x) => x.id === (cur ? cur.id : r.id));
  }

  // 메모가 바뀌었을 때: 공유 중인 메모면 같은 링크에 새 내용을 올린다 (공유 중이 아니면 아무것도 안 함)
  async shareUpdate({ note, title, html }) {
    const list = this._shares || (await this.shares());
    const cur = list.find((x) => x.note === note);
    if (!cur) return null;
    const { box, meta } = await this._shareBox(fromB64url(cur.key), { note, title, html });
    try {
      const r = await api(this.account.server, 'PUT', '/shares/' + cur.id, { size: box.length, meta }, this.account.token);
      await this._putBox(r.upload, box);
    } catch (e) {
      // 다른 기기에서 끊었다 → 다시 만들지 않는다
      if (e.status === 404) {
        this._shares = list.filter((x) => x.id !== cur.id);
        return null;
      }
      throw e;
    }
    cur.updated = Date.now();
    return cur;
  }

  async shareExpiry(id, expires) {
    await api(this.account.server, 'PUT', '/shares/' + id, { expires }, this.account.token);
    return (await this.shares()).find((x) => x.id === id);
  }

  async unshare(id) {
    await api(this.account.server, 'DELETE', '/shares/' + id, null, this.account.token);
    await this.shares();
  }

  // 로그아웃: 이 컴퓨터의 클라우드 상태 지우기 (메모 파일은 그대로)
  wipe() {
    this.stop();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}

module.exports = { CloudSync, auth, normServer, applyDiff, relToKey };
