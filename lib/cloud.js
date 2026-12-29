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
const { imageNames } = require('./store');

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COMPACT_AFTER = 200;
const SNAPS_KEEP = 12;
const CHUNK = 200_000; // 한 번에 보내는 글자 수 (서버가 받는 변경 하나는 2MB 까지)
const MAX_DATA = 2_790_000; // 2MB 를 base64 로 적은 길이
const SEP = {
  md: '\n\n---\n*— 다른 기기의 내용과 함께 보존됨 —*\n\n',
  html: '<hr><div><i>— 다른 기기의 내용과 함께 보존됨 —</i></div>',
};

const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (t) => Buffer.from(String(t).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const NOTE_RE = /^(daily:\d{4}-\d{2}-\d{2}|pinned:[\w-]{1,80})$/;
const assetNames = (html) => [...new Set((String(html).match(/memo:\/\/asset\/[\w.-]+\.(?:png|jpe?g|gif|webp)/gi) || []).map((u) => u.slice(13)))];

// 정렬된 JSON (비교용)
const stable = (v) =>
  JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

// 문자열 old → new 차이를 Y.Text 에 적용
function applyDiff(ytext, oldStr, newStr) {
  if (oldStr === newStr) return;
  let pos = 0;
  for (const [op, s] of fastDiff(oldStr, newStr)) {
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

// ---------------------------------------------------------------- 계정 (HTTP)
async function api(server, method, p, body, token) {
  let res;
  try {
    res = await fetch(server.replace(/\/+$/, '') + '/v1' + p, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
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
    const acc = await C.makeAccount(password);
    const r = await api(server, 'POST', '/auth/register', { email, device, deviceKey, emailCode, ...acc.body });
    return { server, email: r.user.email, token: r.token, vaultKey: acc.vaultKey, user: r.user, recoveryCode: acc.recoveryCode };
  },
  async login({ server, email, password, device, deviceKey }) {
    server = normServer(server);
    const pre = await api(server, 'POST', '/auth/prelogin', { email });
    const k = await C.deriveKeys(password, pre.kdf);
    const r = await api(server, 'POST', '/auth/login', { email, authKey: k.authKey.toString('base64'), device, deviceKey });
    const vaultKey = C.open(k.wrapKey, Buffer.from(r.wrappedKey, 'base64'));
    return { server, email: r.user.email, token: r.token, vaultKey, user: r.user };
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
  async oauthLogin({ server, ticket, kdf, password, device, deviceKey }) {
    const k = await C.deriveKeys(password, kdf);
    const r = await api(server, 'POST', '/auth/oauth/login', { ticket, authKey: k.authKey.toString('base64'), device, deviceKey });
    const vaultKey = C.open(k.wrapKey, Buffer.from(r.wrappedKey, 'base64'));
    return { server, email: r.user.email, token: r.token, vaultKey, user: r.user };
  },
  async oauthRegister({ server, ticket, password, device, deviceKey }) {
    if (String(password).length < 8) throw new Error('잠금 비밀번호는 8자 이상으로 해 주세요.');
    const acc = await C.makeAccount(password);
    const r = await api(server, 'POST', '/auth/oauth/register', { ticket, device, deviceKey, ...acc.body });
    return { server, email: r.user.email, token: r.token, vaultKey: acc.vaultKey, user: r.user, recoveryCode: acc.recoveryCode };
  },
  // 비밀번호를 잊었을 때: 복구 코드로 금고 키를 되찾고 새 비밀번호를 정한다
  async recover({ server, email, code, password, device, deviceKey }) {
    server = normServer(server);
    if (String(password).length < 8) throw new Error('비밀번호는 8자 이상으로 해 주세요.');
    const start = await api(server, 'POST', '/auth/recover/start', { email });
    const rk = await C.deriveKeys(C.normRecovery(code), start.kdf);
    const r = await api(server, 'POST', '/auth/recover', { email, authKey: rk.authKey.toString('base64') });
    const vaultKey = C.open(rk.wrapKey, Buffer.from(r.wrapped, 'base64'));
    const kdf = C.newKdf();
    const k = await C.deriveKeys(password, kdf);
    const out = await api(server, 'POST', '/auth/reset', {
      resetToken: r.resetToken, kdf, authKey: k.authKey.toString('base64'),
      wrappedKey: C.seal(k.wrapKey, vaultKey).toString('base64'), device, deviceKey,
    });
    return { server, email: out.user.email, token: out.token, vaultKey, user: out.user };
  },
  async changePassword({ server, email, token, vaultKey, current, password }) {
    if (String(password).length < 8) throw new Error('비밀번호는 8자 이상으로 해 주세요.');
    const pre = await api(server, 'POST', '/auth/prelogin', { email });
    const old = await C.deriveKeys(current, pre.kdf);
    const kdf = C.newKdf();
    const k = await C.deriveKeys(password, kdf);
    await api(server, 'POST', '/auth/password', {
      authKey: old.authKey.toString('base64'), kdf, newAuthKey: k.authKey.toString('base64'),
      wrappedKey: C.seal(k.wrapKey, vaultKey).toString('base64'),
    }, token);
  },
  async deleteAccount({ server, email, token, password }) {
    const pre = await api(server, 'POST', '/auth/prelogin', { email });
    const k = await C.deriveKeys(password, pre.kdf);
    await api(server, 'DELETE', '/account', { authKey: k.authKey.toString('base64') }, token);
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
  constructor({ store, baseDir, account, log = () => {}, WebSocketImpl }) {
    super();
    this.store = store;
    this.account = account;
    this.vaultKey = account.vaultKey;
    this.log = log;
    this.WS = WebSocketImpl || globalThis.WebSocket;
    // 계정 + 저장 폴더마다 따로 (저장 폴더를 바꾸면 새 폴더와 처음부터 맞춘다)
    this.dir = path.join(baseDir, sha(account.server + '|' + account.email + '|' + store.dir).slice(0, 16));
    this.docs = new Map(); // key → { y, lastHash, count, snaps: Map }
    this.pending = new Map(); // id → { key, data }
    this.nextId = 1;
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
    this._load();
  }

  // ---------------------------------------------------------------- 저장 (이 컴퓨터)
  _load() {
    fs.mkdirSync(path.join(this.dir, 'docs'), { recursive: true });
    let meta = {};
    try {
      meta = JSON.parse(fs.readFileSync(path.join(this.dir, 'meta.json'), 'utf8'));
    } catch {}
    this.cursor = meta.cursor || 0;
    this.linked = !!meta.linked;
    const info = meta.docs || {};
    for (const [key, d] of Object.entries(info)) {
      try {
        const buf = fs.readFileSync(path.join(this.dir, 'docs', C.docId(this.vaultKey, key) + '.bin'));
        Y.applyUpdate(this._doc(key).y, new Uint8Array(buf), 'load');
      } catch {
        // 전원이 갑자기 꺼지는 등으로 기록이 깨졌다 → 빈 문서로 두고 서버에서 처음부터 다시 받는다
        this.docs.delete(key);
        this.cursor = 0;
      }
      const doc = this._doc(key);
      doc.lastHash = d.lastHash || '';
      doc.count = d.count || 0;
      doc.file = d.file;
      if (!d.queued) continue;
      // 받아 놓고 파일에 쓰기 전에 꺼졌다 (파일은 아직 옛 내용) → 그 옛 내용의 상태를 되살린다
      this.writeQueue.add(key);
      try {
        if (isText(key)) this._keepSnap(doc, doc.lastHash, new Uint8Array(fs.readFileSync(this._baseFile(key))));
        else if (d.base) doc.base = new Map(d.base);
      } catch {}
    }
    const f = path.join(this.dir, 'pending.json');
    if (!fs.existsSync(f)) return;
    try {
      for (const p of JSON.parse(fs.readFileSync(f, 'utf8'))) this.pending.set(this.nextId++, p);
    } catch {
      // 무엇을 못 보냈는지 모른다 → 문서를 통째로 다시 보낸다 (서버와 다른 기기는 모르던 것만 더한다)
      for (const d of this.docs.values()) if (d.y.store.clients.size) this._enqueue(d.key, Y.encodeStateAsUpdate(d.y));
    }
  }

  _baseFile(key) {
    return path.join(this.dir, 'docs', C.docId(this.vaultKey, key) + '.base');
  }

  _persistSoon() {
    clearTimeout(this._persistTimer);
    this._persistTimer = setTimeout(() => this.persist(), 800);
  }

  persist() {
    clearTimeout(this._persistTimer);
    try {
      const info = {};
      for (const [key, d] of this.docs) {
        if (d.dirty) {
          const f = path.join(this.dir, 'docs', C.docId(this.vaultKey, key) + '.bin');
          fs.writeFileSync(f + '.tmp', Y.encodeStateAsUpdate(d.y));
          fs.renameSync(f + '.tmp', f);
          d.dirty = false;
        }
        info[key] = { lastHash: d.lastHash, count: d.count, file: d.file };
        if (!this.writeQueue.has(key)) continue;
        info[key].queued = true;
        if (d.base) info[key].base = [...d.base];
        const snap = d.snaps.get(d.lastHash);
        if (snap) fs.writeFileSync(this._baseFile(key), snap);
      }
      const write = (name, obj) => {
        const f = path.join(this.dir, name);
        fs.writeFileSync(f + '.tmp', JSON.stringify(obj));
        fs.renameSync(f + '.tmp', f);
      };
      write('pending.json', [...this.pending.values()]);
      // 문서를 먼저 쓰고 커서를 쓴다 → 중간에 꺼져도 다시 받을 뿐 빠지지 않음
      write('meta.json', { cursor: this.cursor, linked: this.linked, docs: info });
    } catch (e) {
      this.log('cloud persist: ' + e.message);
    }
  }

  // ---------------------------------------------------------------- 문서
  _doc(key) {
    let d = this.docs.get(key);
    if (d) return d;
    const y = new Y.Doc();
    // lastHash · file: 마지막으로 파일과 맞춘 내용 · { 제목, 형식 }, base: 원격 변경을 받기 직전의 할 일 목록 (id → 항목)
    d = { key, y, lastHash: '', file: undefined, count: 0, snaps: new Map(), base: null, dirty: false };
    y.on('update', (update, origin) => {
      d.dirty = true;
      this._persistSoon();
      if (origin === 'remote' || origin === 'load') return;
      this._enqueue(key, update);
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
        d.lastHash = sha(text);
        return false;
      }
      over = true; // 방금 쓴 것을 남기고, 받은 것은 기록에 남긴다
      this._keepText(rel, cur, meta.get('format') || format);
    }
    this._edit(d, text, () => applyDiff(t, cur, text));
    d.lastHash = sha(text);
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
    if (key.startsWith('daily:')) {
      const date = key.slice(6);
      const r = st.readDaily(date);
      const d = this._doc(key);
      if (this._waitReady(d)) return;
      const meta = d.y.getMap('meta');
      this._edit(d, r.content, () => {
        const mine = !this.writeQueue.has(key) || !d.file || r.format !== d.file.format; // 받아 둔 형식 바꾸기를 되돌리지 않게
        const over = this._fileText(d, rel, r.content, r.format || meta.get('format'));
        if (r.format && (mine || over) && meta.get('format') !== r.format) meta.set('format', r.format);
      });
      if (r.format) d.file = { format: r.format };
      this.reviveImages(imageNames(r.content));
    } else if (key.startsWith('pinned:')) {
      const id = key.slice(7);
      const n = st.readPinned(id);
      const d = this._doc(key);
      if (this._waitReady(d)) return;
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
      if (n) d.file = { title: n.title, format: n.format };
      else d.lastHash = sha('');
      if (n) this.reviveImages(imageNames(n.content));
    } else if (key === 'todos' || key === 'recurring') {
      const list = key === 'todos' ? st.readTodos() : st.readRecurring();
      const d = this._doc(key);
      if (this._waitReady(d)) return;
      const items = d.y.getMap('items');
      // 받아 놓고 아직 파일에 쓰지 않은 변경이 있으면, 받기 전 목록과 견줘 이 기기에서 바뀐 것만 넣는다
      const base = this.writeQueue.has(key) ? d.base : null;
      const now = new Map(list.filter((it) => it && it.id != null).map((it) => [String(it.id), it]));
      d.y.transact(() => {
        for (const [id, it] of now) {
          const old = (base || items).get(id);
          if (!old || stable(old) !== stable(it)) items.set(id, it);
        }
        for (const id of [...(base || items).keys()]) if (!now.has(id)) items.delete(id);
      }, 'local');
      if (base) d.base = now;
      d.lastHash = sha(stable(list));
    } else if (key === 'attachments') {
      const name = rel.slice('attachments/'.length);
      const files = this._doc('attachments').y.getMap('files');
      if (!files.has(name)) this._upload(name);
    }
  }

  // 글과 제목 · 형식을 한 변경으로 묶는다. 아주 큰 글을 넣을 때는 묶지 않는다 → 조각마다 따로 보낸다
  _edit(d, text, fn) {
    if (text.length - d.y.getText('content').length > CHUNK) fn();
    else d.y.transact(fn, 'local');
  }

  // 앞서 받은 변경의 기준을 모르면 연결이 끝난 뒤 _reconcile 이 양쪽을 맞춘다
  _waitReady(d) {
    return this.writeQueue.has(d.key) && !this.ready && !(isText(d.key) ? d.snaps.has(d.lastHash) : d.base);
  }

  async _upload(name) {
    const file = this.store.attachmentPath(name);
    if (!file || !fs.existsSync(file)) return;
    if (this._uploading?.has(name)) return;
    (this._uploading ||= new Set()).add(name);
    try {
      const buf = await fs.promises.readFile(file);
      const id = C.blobId(this.vaultKey, name);
      const sealed = C.seal(this.vaultKey, buf);
      // 1) 서버에 크기를 알리고 서명된 올리기 주소를 받는다 (용량·구독 확인)
      const res = await fetch(this.account.server + '/v1/blobs/' + id, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + this.account.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ size: sealed.length }),
      });
      const r = await res.json().catch(() => ({}));
      // 용량 초과 · 구독 만료처럼 다시 해도 안 되는 것은 다음에 연결될 때 다시 해 본다
      if (!res.ok) throw Object.assign(new Error(r.message || 'HTTP ' + res.status), { later: res.status < 500 && res.status !== 429 });
      // 2) 그 주소(S3 또는 서버)로 암호문을 바로 올린다
      const up = await fetch(new URL(r.upload.url, this.account.server), { method: r.upload.method || 'PUT', body: sealed });
      if (!up.ok) throw new Error('upload HTTP ' + up.status);
      const files = this._doc('attachments').y.getMap('files');
      files.set(name, { size: buf.length, added: Date.now() });
    } catch (e) {
      this.log(`cloud upload ${name}: ${e.message}`);
      this._uploading.delete(name);
      // 잠깐 끊긴 것이면 곧 다시 올린다 (그러지 않으면 다른 기기에서 이 이미지가 계속 비어 보인다)
      if (!e.later) this._again('up:' + name, () => this._upload(name));
      return;
    }
    this._uploading.delete(name);
    this._retries?.delete('up:' + name);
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

  async _download(name) {
    const file = this.store.attachmentPath(name);
    if (!file || fs.existsSync(file) || this._downloading?.has(name) || this._gone(name)) return;
    (this._downloading ||= new Set()).add(name);
    try {
      const meta = await fetch(this.account.server + '/v1/blobs/' + C.blobId(this.vaultKey, name), {
        headers: { Authorization: 'Bearer ' + this.account.token },
      });
      if (!meta.ok) throw new Error('HTTP ' + meta.status);
      const { download } = await meta.json();
      const res = await fetch(new URL(download.url, this.account.server));
      if (!res.ok) throw new Error('download HTTP ' + res.status);
      const buf = C.open(this.vaultKey, Buffer.from(await res.arrayBuffer()));
      if (this._gone(name) || this.stopped) return; // 받는 사이 다른 기기에서 정리함
      fs.writeFileSync(file + '.part', buf);
      fs.renameSync(file + '.part', file);
      this._retries?.delete('down:' + name);
      this._emitChanged(['attachments/' + name]);
    } catch (e) {
      this.log(`cloud download ${name}: ${e.message}`);
      // 잠시 뒤 다시 시도 (네트워크 문제 등)
      this._again('down:' + name, () => this._download(name));
    } finally {
      this._downloading.delete(name);
    }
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
    if (!key || !isText(key) || (this.stopped && this.state !== 'loggedout')) return null;
    this._drainLocal();
    const d = this.docs.get(key);
    if (!d) return null;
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
    d.lastHash = sha(content);
    this._snap(d);
    return { content };
  }

  // ---------------------------------------------------------------- 클라우드 → 로컬
  _applyRemote(key, update) {
    const d = this._doc(key);
    this._drainLocal();
    // 적용 직전 상태 = 파일에 있고 지금 화면이 보고 있는 기준. 파일에 쓰기 전에 또 받으면 처음 것을 그대로 둔다
    if (!this.writeQueue.has(key)) {
      if (!d.lastHash && this.linked) d.lastHash = sha(isText(key) ? '' : '[]'); // 처음 보는 문서 = 이 기기에는 아직 없다
      if (isText(key)) this._snap(d);
      else if (key !== 'attachments') d.base = d.lastHash ? new Map(d.y.getMap('items')) : null;
    }
    Y.applyUpdate(d.y, update, 'remote');
    this.writeQueue.add(key);
    // 따라잡는 중에는 파일을 쓰지 않는다: 끝난 뒤 _reconcile 이 로컬 변경과 맞춰 본 다음 쓴다
    if (this.ready && !this._writeTimer) this._writeTimer = setTimeout(() => this._flushWrites(), 30);
  }

  _flushWrites() {
    this._writeTimer = null;
    this._drainLocal();
    const keys = [...this.writeQueue];
    this.writeQueue.clear();
    const rels = [];
    for (const key of keys) {
      try {
        rels.push(...this._toFile(key));
      } catch (e) {
        this.log(`cloud write ${key}: ${e.message}`);
      }
    }
    if (rels.length) this._emitChanged(rels);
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
    this.applyingRemote++;
    try {
      if (key.startsWith('daily:')) {
        const date = key.slice(6);
        if (!DATE_RE.test(date)) return [];
        const text = d.y.getText('content').toString();
        const format = d.y.getMap('meta').get('format') || 'html';
        const cur = st.readDaily(date);
        d.lastHash = sha(text);
        d.file = { format };
        this.reviveImages(imageNames(text));
        if (cur.content === text && (cur.format === format || (!cur.format && !text))) return [];
        st.writeDaily(date, text, format, {});
        return [`daily/${date}.${format}`];
      }
      if (key.startsWith('pinned:')) {
        const id = key.slice(7);
        const meta = d.y.getMap('meta');
        const cur = st.readPinned(id);
        if (meta.get('deleted')) {
          d.lastHash = sha('');
          if (cur) st.deletePinned(id);
          return cur ? [`pinned/${id}.json`] : [];
        }
        const text = d.y.getText('content').toString();
        const title = meta.get('title') ?? cur?.title ?? '새 메모';
        const format = meta.get('format') || cur?.format || 'html';
        d.lastHash = sha(text);
        d.file = { title, format };
        this.reviveImages(imageNames(text));
        if (cur && cur.content === text && cur.title === title && cur.format === format) return [];
        if (!cur && !meta.size && !text) return [];
        st.writePinned({ id, title, format, content: text, created: meta.get('created') });
        return [`pinned/${id}.json`];
      }
      if (key === 'todos' || key === 'recurring') {
        const items = [...d.y.getMap('items').values()];
        const cur = key === 'todos' ? st.readTodos() : st.readRecurring();
        const byId = (a) => [...a].sort((x, y) => String(x.id).localeCompare(String(y.id)));
        d.lastHash = sha(stable(items));
        if (stable(byId(cur)) === stable(byId(items))) return [];
        if (key === 'todos') st.writeTodos(items, { keepUpdated: true });
        else st.writeRecurring(items, { keepUpdated: true });
        return [key + '.json'];
      }
      if (key === 'attachments') {
        this._applyGone();
        for (const name of d.y.getMap('files').keys()) this._download(name);
        return [];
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
    for (const k of this.docs.keys()) keys.add(k);
    const rels = [];
    for (const key of keys) {
      try {
        rels.push(...this._reconcileOne(key));
      } catch (e) {
        this.log(`cloud reconcile ${key}: ${e.message}`);
      }
    }
    // 첨부: 클라우드에 없는 로컬 이미지는 올리고, 없는 건 받는다
    try {
      const files = this._doc('attachments').y.getMap('files');
      const dir = path.join(this.store.dir, 'attachments');
      for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        if (!files.has(name) && this.store.attachmentPath(name)) this._upload(name);
      }
      this._applyGone();
      for (const name of files.keys()) this._download(name);
    } catch (e) {
      this.log('cloud attachments: ' + e.message);
    }
    this.linked = true;
    this.persist();
    if (rels.length) this._emitChanged(rels);
  }

  _localText(key) {
    if (key.startsWith('daily:')) {
      const r = this.store.readDaily(key.slice(6));
      return { exists: !!r.format, text: r.content, format: r.format };
    }
    const n = this.store.readPinned(key.slice(7));
    return { exists: !!n, text: n ? n.content : '', format: n?.format, title: n?.title, created: n?.created };
  }

  _reconcileOne(key) {
    const d = this._doc(key);
    if (key === 'todos' || key === 'recurring') {
      const local = key === 'todos' ? this.store.readTodos() : this.store.readRecurring();
      const localHash = sha(stable(local));
      const items = d.y.getMap('items');
      if (!this.linked || localHash !== d.lastHash) {
        // 처음 연결했거나 꺼져 있는 동안 로컬에서 바뀜 → 항목마다 더 최근 것을 남긴다
        const t = (x) => Number(x.updated || x.created || 0);
        d.y.transact(() => {
          for (const it of local) {
            const cur = items.get(String(it.id));
            if (!cur || t(it) > t(cur)) items.set(String(it.id), it);
          }
          // 그 사이 이 기기에서 지운 것 (지운 뒤 다른 기기에서 고쳤으면 그대로 둔다)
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
    const remoteExists = isText(key) && (remote !== '' || meta.size > 0) && !meta.get('deleted');
    const rel = key.startsWith('daily:') ? `daily/${key.slice(6)}.${L.format}` : `pinned/${key.slice(7)}.json`;
    // 연결이 없는 동안 이 기기에서 제목 · 형식을 바꿨다
    const renamed = this.linked && L.exists && d.file && remoteExists && L.title !== d.file.title && L.title !== meta.get('title');
    const reformed = this.linked && L.exists && d.file && remoteExists && L.format !== d.file.format && L.format !== meta.get('format');
    const localHash = sha(L.exists ? L.text : '');
    const localChanged = !this.linked || localHash !== d.lastHash;
    const remoteChanged = !this.linked || sha(remote) !== d.lastHash;

    if (L.exists && localChanged && L.text !== remote) {
      let text = L.text;
      if (remoteExists && remoteChanged && remote) {
        // 양쪽 다 바뀜: 한쪽이 다른 쪽을 포함하면 긴 쪽, 아니면 둘 다 남김
        const fmt = meta.get('format') || L.format || 'html';
        if (reformed) this._keepText(rel, remote, fmt); // 형식이 달라 합칠 수 없다 → 진 쪽은 기록에
        else if (this.linked && L.format !== fmt) {
          this._keepText(rel, L.text, L.format);
          text = remote;
        } else if (remote.includes(L.text)) text = remote;
        else if (!L.text.includes(remote)) text = remote + (SEP[fmt] || SEP.html) + L.text;
      }
      this._edit(d, text, () => {
        if (L.format && !meta.get('format')) meta.set('format', L.format);
        if (key.startsWith('pinned:')) {
          if (meta.get('deleted')) meta.set('deleted', false);
          if (!meta.get('title')) meta.set('title', L.title);
          if (!meta.get('created') && L.created) meta.set('created', L.created);
          if (!meta.get('format')) meta.set('format', L.format);
        }
        applyDiff(t, remote, text);
      });
    } else if (!L.exists && this.linked && remoteExists && !remoteChanged && d.lastHash && d.lastHash !== sha('')) {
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

  // ---------------------------------------------------------------- 서버 연결
  _setState(state, error = '') {
    this.state = state;
    this.error = error;
    this.emit('status', this.status());
  }

  // 서버에서 새로 받은 계정 정보. 연결을 켜 둔 채 구독이 끝나거나 다시 시작돼도 바로 반영한다
  setUser(user) {
    this.user = user;
    if (!this.ready) return;
    if (user.active && this.state === 'readonly') {
      this._setState('online');
      this._sendPending();
    } else if (!user.active && this.state === 'online') this._setState('readonly');
  }

  status() {
    return {
      state: this.state,
      error: this.error,
      user: this.user,
      email: this.account.email,
      server: this.account.server,
      pending: this.pending.size,
      linked: this.linked,
    };
  }

  start() {
    this.stopped = false;
    this._connect();
  }

  _connect() {
    if (this.stopped) return;
    clearTimeout(this._retryTimer);
    const url = this.account.server.replace(/^http/, 'ws') + '/v1/sync';
    let ws;
    try {
      ws = new this.WS(url);
    } catch (e) {
      return this._scheduleRetry(e.message);
    }
    this.ws = ws;
    this.ready = false;
    if (this.state !== 'readonly') this._setState(this.retry ? 'offline' : 'connecting', this.error);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', token: this.account.token, since: this.cursor }));
    ws.onmessage = (ev) => {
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
      this.ws = null;
      this.ready = false;
      if (this.stopped) return;
      if (ev.code === 4401) {
        this.stopped = true;
        this._setState('loggedout', '다른 곳에서 로그아웃되었어요. 다시 로그인해 주세요.');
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

  // 네트워크가 돌아왔거나 절전에서 깨어남
  reconnectNow() {
    if (this.stopped || (this.ws && this.ready)) return;
    this.retry = 0;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    this._connect();
  }

  _onMessage(m) {
    if (m.t === 'welcome') {
      this.user = m.user;
    } else if (m.t === 'upd') {
      let opened;
      try {
        opened = C.openUpdate(this.vaultKey, Buffer.from(m.data, 'base64'));
      } catch {
        this.log('cloud: 열 수 없는 업데이트 ' + m.seq);
        this.cursor = Math.max(this.cursor, m.seq);
        return;
      }
      this._applyRemote(opened.docKey, opened.update);
      const d = this.docs.get(opened.docKey);
      if (d) d.count++;
      this.cursor = Math.max(this.cursor, m.seq);
      this._persistSoon();
    } else if (m.t === 'ready') {
      this.cursor = Math.max(this.cursor, m.seq);
      this.ready = true;
      this.retry = 0;
      this._drainLocal();
      clearTimeout(this._writeTimer);
      this._writeTimer = null;
      this.writeQueue.clear(); // _reconcile 이 모든 문서를 확인한다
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

  _enqueue(key, update) {
    const data = C.sealUpdate(this.vaultKey, key, update).toString('base64');
    const id = this.nextId++;
    this.pending.set(id, { key, data });
    this._persistSoon();
    if (this.ready) this._send(id);
    this.emit('status', this.status());
  }

  _send(id) {
    const p = this.pending.get(id);
    if (!p || !this.ws || !this.ready || this.state === 'readonly') return;
    if (p.data.length > MAX_DATA) return this._onAck({ id, error: 'too_large', message: '메모가 너무 커서 다른 기기와 맞추지 못했어요. 나누어 적어 주세요.' });
    p.sent = true;
    this.ws.send(JSON.stringify({ t: 'push', id, doc: C.docId(this.vaultKey, p.key), data: p.data }));
  }

  _sendPending() {
    if (this.state === 'readonly') return;
    for (const id of this.pending.keys()) this._send(id);
  }

  _onAck(m) {
    if (this._compacting?.has(m.id)) {
      const key = this._compacting.get(m.id);
      this._compacting.delete(m.id);
      if (!m.error) {
        const d = this.docs.get(key);
        if (d) d.count = 0;
        this.cursor = Math.max(this.cursor, m.seq);
        this._persistSoon();
      }
      return;
    }
    const p = this.pending.get(m.id);
    if (!p) return;
    if (m.error) {
      if (m.error === 'plan_expired') {
        if (this.user) this.user.active = false;
        this._setState('readonly', m.message);
        return;
      }
      if (m.error === 'too_large') {
        this.pending.delete(m.id);
        this.log(`cloud: 너무 큰 변경을 건너뜀 (${p.key})`);
      }
      this._setState('error', m.message || m.error);
      return;
    }
    this.pending.delete(m.id);
    this.cursor = Math.max(this.cursor, m.seq);
    const d = this.docs.get(p.key);
    if (d) {
      d.count++;
      if (d.count >= COMPACT_AFTER && ![...this.pending.values()].some((x) => x.key === p.key)) this._compact(p.key);
    }
    this._persistSoon();
    if (this.state === 'error') this._setState('online');
    else this.emit('status', this.status());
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
    const t0 = Date.now();
    while (this.pending.size && this.ready && Date.now() - t0 < timeout) await new Promise((r) => setTimeout(r, 50));
    this.persist();
  }

  stop() {
    this._drainLocal();
    if (this.ready) this._flushWrites();
    this.stopped = true;
    this.state = 'stopped';
    clearTimeout(this._retryTimer);
    clearTimeout(this._writeTimer);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    this.persist();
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
      // 휴대폰 · 웹은 이미지를 비동기로만 읽을 수 있다
      if (f && fs.existsSync(f)) images[n] = (await fs.promises.readFile(f)).toString('base64');
    }
    const box = C.seal(key, Buffer.from(JSON.stringify({ v: 1, title: String(title || ''), html: String(html || ''), images, updated: Date.now() }), 'utf8'));
    const meta = C.seal(this.vaultKey, Buffer.from(JSON.stringify({ note, key: b64url(key), title: String(title || '').slice(0, 200) }), 'utf8')).toString('base64');
    return { box, meta };
  }

  async _putBox(upload, box) {
    const res = await fetch(new URL(upload.url, this.account.server), { method: upload.method || 'PUT', body: box });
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
