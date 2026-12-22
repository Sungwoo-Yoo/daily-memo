// 외부 저장소 동기화
//
// 지원 방식
//  1) folder : 클라우드 클라이언트가 동기화하는 폴더로 미러링
//              - iCloud Drive, Google Drive(데스크톱용 Drive), Synology Drive Client,
//                OneDrive, Dropbox, NAS 네트워크 드라이브(SMB) 등 "폴더"로 보이는 모든 곳
//  2) webdav : 서버에 직접 접속 (Synology NAS의 WebDAV Server 패키지, Nextcloud 등)
//
// 선택: 암호화 — 외부 저장소에는 AES-256-GCM 으로 암호화된 내용만 올라간다 (이 기기에는 평문)
//
// 알고리즘: 마지막 동기화 시점의 상태(manifest)를 기억해두고
//   - 한쪽만 바뀌었으면 그쪽을 반영
//   - 양쪽 다 바뀌었으면 더 최근 것이 이김 (진 쪽은 conflict 사본으로 보관)
//   - 이전에 동기화됐는데 한쪽에서 사라졌으면 삭제로 간주
const fs = require('fs');
const { netErrorKo, httpErrorKo } = require('./neterr');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { writeAtomic } = require('./store');

const REMOTE_ROOT = 'DailyMemo';
const SYNC_DIRS = ['daily', 'pinned', 'attachments'];

// ---------------------------------------------------------------- 폴더 어댑터
class FolderRemote {
  constructor(folder) {
    if (!folder) throw new Error('동기화 폴더가 지정되지 않았습니다.');
    this.base = folder;
    this.root = path.join(folder, REMOTE_ROOT);
  }
  id() {
    return 'folder:' + this.root;
  }
  async init() {
    // 고른 폴더 자체가 없으면(드라이브 로그아웃, NAS 연결 끊김) 새로 만들지 않는다
    if (!fs.existsSync(this.base)) {
      throw new Error(`동기화 폴더를 찾을 수 없어요: ${this.base} — 드라이브 로그인이나 NAS 연결을 확인하세요. 이 기기의 메모는 그대로예요.`);
    }
    for (const sub of ['', ...SYNC_DIRS]) fs.mkdirSync(path.join(this.root, sub), { recursive: true });
  }
  async readOptional(rel) {
    const f = path.join(this.root, rel);
    return fs.existsSync(f) ? fs.readFileSync(f) : null;
  }
  async list() {
    const out = {};
    const walk = (rel) => {
      const abs = path.join(this.root, rel);
      if (!fs.existsSync(abs)) return;
      for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
        const r = rel ? rel + '/' + ent.name : ent.name;
        if (ent.isDirectory()) {
          if (SYNC_DIRS.includes(r)) walk(r);
        } else if (isSyncName(r)) {
          const st = fs.statSync(path.join(abs, ent.name));
          out[r] = { ver: String(Math.floor(st.mtimeMs)) + ':' + st.size, time: st.mtimeMs };
        }
      }
    };
    walk('');
    return out;
  }
  async read(rel) {
    return fs.readFileSync(path.join(this.root, rel));
  }
  async write(rel, buf, mtimeMs) {
    const f = path.join(this.root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, buf);
    if (mtimeMs) fs.utimesSync(f, new Date(), new Date(mtimeMs));
    const st = fs.statSync(f);
    return { ver: String(Math.floor(st.mtimeMs)) + ':' + st.size, time: st.mtimeMs };
  }
  async remove(rel) {
    const f = path.join(this.root, rel);
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
}

// ---------------------------------------------------------------- WebDAV 어댑터
class WebDavRemote {
  constructor({ url, username, password }) {
    if (!url) throw new Error('WebDAV 주소가 지정되지 않았습니다.');
    this.base = url.replace(/\/+$/, '') + '/' + REMOTE_ROOT + '/';
    this.auth = 'Basic ' + Buffer.from(`${username || ''}:${password || ''}`).toString('base64');
  }
  id() {
    return 'webdav:' + this.base;
  }
  _url(rel) {
    return this.base + rel.split('/').map(encodeURIComponent).join('/');
  }
  async _req(method, rel, { body, headers = {}, ok = [200, 201, 204, 207] } = {}) {
    let res;
    try {
      res = await fetch(this._url(rel), {
        method,
        body,
        headers: { Authorization: this.auth, ...headers },
      });
    } catch (e) {
      throw new Error(netErrorKo(e, 'NAS'));
    }
    if (!ok.includes(res.status)) {
      const err = new Error(httpErrorKo(res.status, 'NAS'));
      err.status = res.status;
      err.detail = `WebDAV ${method} ${rel || '/'}`;
      throw err;
    }
    return res;
  }
  async init() {
    for (const d of ['', ...SYNC_DIRS.map((x) => x + '/')]) {
      // 이미 있으면 405 를 돌려주는 서버가 많다
      await this._req('MKCOL', d, { ok: [200, 201, 204, 405, 301] });
    }
  }
  async _propfind(dir) {
    const res = await this._req('PROPFIND', dir, {
      headers: { Depth: '1', 'Content-Type': 'application/xml' },
      body:
        '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop>' +
        '<d:getlastmodified/><d:getetag/><d:getcontentlength/><d:resourcetype/>' +
        '</d:prop></d:propfind>',
      ok: [207, 404],
    });
    if (res.status === 404) return [];
    const xml = await res.text();
    const items = [];
    const resp = xml.split(/<(?:[a-zA-Z0-9]+:)?response[\s>]/i).slice(1);
    for (const r of resp) {
      const href = tag(r, 'href');
      if (!href) continue;
      if (/<(?:[a-zA-Z0-9]+:)?collection\s*\/?>/i.test(r)) continue;
      const name = decodeURIComponent(href.replace(/\/+$/, '').split('/').pop());
      const lm = tag(r, 'getlastmodified');
      const etag = tag(r, 'getetag') || '';
      const len = tag(r, 'getcontentlength') || '';
      items.push({ name, time: lm ? Date.parse(lm) : 0, ver: `${etag}|${lm}|${len}` });
    }
    return items;
  }
  async list() {
    const out = {};
    for (const dir of ['', ...SYNC_DIRS.map((x) => x + '/')]) {
      for (const it of await this._propfind(dir)) {
        const rel = dir + it.name;
        if (isSyncName(rel)) out[rel] = { ver: it.ver, time: it.time };
      }
    }
    return out;
  }
  async read(rel) {
    const res = await this._req('GET', rel, { ok: [200] });
    return Buffer.from(await res.arrayBuffer());
  }
  async readOptional(rel) {
    const res = await this._req('GET', rel, { ok: [200, 404] });
    return res.status === 404 ? null : Buffer.from(await res.arrayBuffer());
  }
  async write(rel, buf) {
    await this._req('PUT', rel, { body: buf, ok: [200, 201, 204] });
    const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/') + 1) : '';
    const name = rel.slice(dir.length);
    const it = (await this._propfind(dir)).find((x) => x.name === name);
    return it ? { ver: it.ver, time: it.time } : { ver: 'unknown', time: Date.now() };
  }
  async remove(rel) {
    await this._req('DELETE', rel, { ok: [200, 204, 404] });
  }
}

function tag(xml, name) {
  const m = xml.match(new RegExp(`<(?:[a-zA-Z0-9]+:)?${name}[^>]*>([\\s\\S]*?)</(?:[a-zA-Z0-9]+:)?${name}>`, 'i'));
  return m ? m[1].trim().replace(/&quot;/g, '"').replace(/&amp;/g, '&') : null;
}

// 데이터 폴더 맨 위에 있는 동기화 파일 (JSON 배열, 충돌하면 id 기준으로 합친다)
const ROOT_FILES = ['todos.json', 'recurring.json'];

function isSyncName(rel) {
  return (
    ROOT_FILES.includes(rel) ||
    /^daily\/\d{4}-\d{2}-\d{2}\.(html|md)$/.test(rel) ||
    /^pinned\/[a-zA-Z0-9_-]+\.json$/.test(rel) ||
    /^attachments\/[a-zA-Z0-9_-]+\.(png|jpe?g|gif|webp)$/i.test(rel)
  );
}

// ---------------------------------------------------------------- 암호화 (선택)
const ENC_META = 'encryption.json';
const MAGIC = Buffer.from('DMENC1\n');
const CHECK_TEXT = 'daily-memo-key-check';

class EncryptedRemote {
  constructor(inner, passphrase) {
    if (!passphrase) throw new Error('암호화 비밀번호가 비어 있습니다.');
    this.inner = inner;
    this.passphrase = passphrase;
    this.plain = new Set(); // 아직 암호화 안 된 채 올라가 있는 파일 (다시 올려야 함)
  }
  id() {
    return this.inner.id() + '|enc';
  }
  _key(salt) {
    return crypto.scryptSync(this.passphrase, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  }
  _enc(buf) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const ct = Buffer.concat([c.update(buf), c.final()]);
    return Buffer.concat([MAGIC, iv, c.getAuthTag(), ct]);
  }
  _dec(buf) {
    const iv = buf.subarray(MAGIC.length, MAGIC.length + 12);
    const tag = buf.subarray(MAGIC.length + 12, MAGIC.length + 28);
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(buf.subarray(MAGIC.length + 28)), d.final()]);
  }
  async init() {
    await this.inner.init();
    const raw = await this.inner.readOptional(ENC_META);
    if (raw) {
      const meta = JSON.parse(raw.toString('utf8'));
      this.key = this._key(Buffer.from(meta.salt, 'base64'));
      try {
        if (this._dec(Buffer.from(meta.check, 'base64')).toString() !== CHECK_TEXT) throw new Error();
      } catch {
        throw new Error('암호화 비밀번호가 다른 기기와 다릅니다.');
      }
    } else {
      const salt = crypto.randomBytes(16);
      this.key = this._key(salt);
      const meta = { v: 1, kdf: 'scrypt', salt: salt.toString('base64'), check: this._enc(Buffer.from(CHECK_TEXT)).toString('base64') };
      await this.inner.write(ENC_META, Buffer.from(JSON.stringify(meta)));
    }
  }
  list() {
    return this.inner.list();
  }
  async read(rel) {
    const buf = await this.inner.read(rel);
    if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) {
      this.plain.add(rel);
      return buf;
    }
    try {
      return this._dec(buf);
    } catch {
      throw new Error('복호화 실패 (비밀번호 확인)');
    }
  }
  write(rel, buf, mtime) {
    return this.inner.write(rel, this._enc(buf), mtime);
  }
  remove(rel) {
    return this.inner.remove(rel);
  }
  isPlain(rel) {
    return this.plain.has(rel);
  }
}

function makeRemote(cfg) {
  const base = cfg.type === 'webdav' ? new WebDavRemote(cfg.webdav || {}) : new FolderRemote(cfg.folder);
  if (cfg.encryption && cfg.encryption.enabled) return new EncryptedRemote(base, cfg.encryption.passphrase);
  return base;
}

async function prepareRemote(cfg) {
  const remote = makeRemote(cfg);
  await remote.init();
  if (!(remote instanceof EncryptedRemote) && (await remote.readOptional(ENC_META))) {
    throw new Error('외부 저장소가 암호화되어 있습니다. 설정에서 암호화를 켜고 같은 비밀번호를 입력하세요.');
  }
  return remote;
}

// ---------------------------------------------------------------- 동기화 엔진
// 할 일·반복 규칙 목록 합치기: 같은 id 는 updated(없으면 created)가 더 늦은 쪽.
// 지운 항목은 { id, deleted: true, updated } 표시로 남아 있어서 다시 살아나지 않는다
function mergeLists(winArr, loseArr) {
  const t = (x) => Number(x.updated || x.created || 0);
  const pick = new Map();
  for (const x of loseArr) if (x && x.id != null) pick.set(x.id, x);
  for (const x of winArr) {
    if (!x || x.id == null) continue;
    const y = pick.get(x.id);
    if (!y || t(x) >= t(y)) pick.set(x.id, x);
  }
  const order = [];
  const seen = new Set();
  for (const x of [...winArr, ...loseArr]) {
    if (!x || x.id == null || seen.has(x.id)) continue;
    seen.add(x.id);
    order.push(pick.get(x.id));
  }
  return order;
}

// 한 번에 이만큼 넘게 지워지려 하면 연결 문제로 보고 멈춘다 (추적 중인 파일의 절반 초과, 6개 이상)
const massDelete = (n, tracked) => n > 5 && n * 2 > tracked;

// resume: 사용자가 동기화를 방금 다시 켰음 → 저장소가 비었거나 대량 삭제로 보여도
//         지우지 않고 양쪽을 처음 만난 것처럼 합친다
async function syncOnce({ dataDir, manifestDir, cfg, log = () => {}, hooks = {}, resume = false }) {
  const remote = await prepareRemote(cfg);

  const manifestFile = path.join(
    manifestDir,
    'sync-manifest-' + crypto.createHash('sha1').update(remote.id() + '|' + dataDir).digest('hex').slice(0, 12) + '.json'
  );
  let manifest = {};
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  } catch {}

  const localAbs = (rel) => path.join(dataDir, ...rel.split('/'));
  const localStat = (rel) => {
    const f = localAbs(rel);
    if (!fs.existsSync(f)) return null;
    const st = fs.statSync(f);
    return { ver: String(Math.floor(st.mtimeMs)) + ':' + st.size, time: st.mtimeMs };
  };

  const local = {};
  for (const sub of SYNC_DIRS) {
    const d = path.join(dataDir, sub);
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) {
      const rel = sub + '/' + f;
      if (isSyncName(rel)) local[rel] = localStat(rel);
    }
  }
  for (const f of ROOT_FILES) if (fs.existsSync(localAbs(f))) local[f] = localStat(f);

  const remoteList = await remote.list();

  // 안전장치: 한쪽이 통째로 비었거나 한꺼번에 많이 사라졌으면 삭제를 퍼뜨리지 않는다
  const tracked = Object.keys(manifest).length;
  const isRoot = (rel) => ROOT_FILES.includes(rel);
  // 이미지가 이 기기 어디에 쓰이는지: note · trash · history · none. 아무 데도 안 쓰는 이미지가 사라진 것은
  // 다른 기기에서 "안 쓰는 이미지 정리"를 한 것이라 대량 삭제로 세지 않는다
  let refs = null;
  const imageUse = (rel) => {
    if (!rel.startsWith('attachments/') || !hooks.imageRefs) return '';
    refs ||= hooks.imageRefs();
    const name = rel.slice('attachments/'.length);
    return ['note', 'trash', 'history'].find((k) => refs[k].has(name)) || 'none';
  };
  const delLocal = Object.keys(manifest).filter((r) => !isRoot(r) && local[r] && !remoteList[r] && local[r].ver === manifest[r].l && (!imageUse(r) || imageUse(r) === 'note')).length;
  const delRemote = Object.keys(manifest).filter((r) => !isRoot(r) && !local[r] && remoteList[r] && remoteList[r].ver === manifest[r].r && !['none', 'history'].includes(imageUse(r))).length;
  const remoteEmpty = tracked > 0 && Object.keys(remoteList).length === 0 && Object.keys(local).length > 0;
  const localEmpty = tracked > 0 && Object.keys(local).length === 0 && Object.keys(remoteList).length > 0;
  if (resume && (remoteEmpty || localEmpty || massDelete(delLocal, tracked) || massDelete(delRemote, tracked))) {
    manifest = {}; // 지우지 않고 다시 합치기
  } else if (remoteEmpty) {
    const e = new Error('외부 저장소에 메모가 하나도 없어서 동기화를 멈췄어요. 연결이 끊겼거나 폴더가 바뀌었을 수 있어요 (이 기기의 메모는 그대로예요). 저장소를 일부러 비운 거라면 설정에서 동기화를 껐다 켜세요.');
    e.code = 'REMOTE_EMPTY';
    throw e;
  } else if (localEmpty) {
    const e = new Error('이 기기의 저장 폴더가 비어 있어서 동기화를 멈췄어요 (외부 저장소의 메모는 그대로예요). 저장 폴더 위치를 확인하거나, 저장소에서 다시 받으려면 설정에서 동기화를 껐다 켜세요.');
    e.code = 'LOCAL_EMPTY';
    throw e;
  }
  const holdLocal = massDelete(delLocal, tracked);
  const holdRemote = massDelete(delRemote, tracked);

  const all = new Set([...Object.keys(local), ...Object.keys(remoteList), ...Object.keys(manifest)]);
  const stats = { pushed: 0, pulled: 0, deleted: 0, conflicts: 0, held: 0, later: 0 };
  const changedLocal = [];
  const next = {};

  // 네트워크를 기다리는 동안 사용자가 메모를 고칠 수 있다. 목록을 만들 때와 파일이 달라졌으면
  // 이번에는 건드리지 않고 다음 동기화로 미룬다 (방금 쓴 글을 덮어쓰거나 지우지 않게)
  const verOf = (rel) => localStat(rel)?.ver;
  const moved = (rel) => verOf(rel) !== local[rel]?.ver;
  const later = (rel) => {
    if (manifest[rel]) next[rel] = manifest[rel];
    stats.later++;
  };

  const push = async (rel) => {
    // 읽기 전에 버전을 적어 둔다: 올리는 사이 또 고치면 다음 동기화가 "바뀜"으로 알아본다
    const st = localStat(rel);
    if (!st) return later(rel);
    const buf = await fs.promises.readFile(localAbs(rel));
    const r = await remote.write(rel, buf, st.time);
    next[rel] = { l: st.ver, r: r.ver };
    stats.pushed++;
  };
  const pull = async (rel) => {
    const buf = await remote.read(rel);
    if (moved(rel)) return later(rel);
    const f = localAbs(rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (fs.existsSync(f) && hooks.beforeOverwrite) hooks.beforeOverwrite(rel); // 버전 기록에 남김
    writeAtomic(f, buf);
    if (remoteList[rel].time) fs.utimesSync(f, new Date(), new Date(remoteList[rel].time));
    next[rel] = { l: localStat(rel).ver, r: remoteList[rel].ver };
    changedLocal.push(rel);
    stats.pulled++;
  };

  // 메모를 먼저 맞춘 다음 이미지를 본다 → 방금 받은 메모가 쓰는 이미지를 지우지 않는다
  const isImage = (rel) => rel.startsWith('attachments/');
  const order = [...all].sort((a, b) => isImage(a) - isImage(b));
  let imagesStarted = false;
  for (const rel of order) {
    if (!imagesStarted && isImage(rel)) {
      imagesStarted = true;
      refs = null;
    }
    const L = local[rel];
    const R = remoteList[rel];
    const M = manifest[rel];
    try {
      if (L && R) {
        const lc = !M || L.ver !== M.l;
        const rc = !M || R.ver !== M.r;
        if (!M || (lc && rc)) {
          // 처음 만났거나 양쪽 모두 바뀜 → 내용이 다르면 충돌 처리
          const lb = await fs.promises.readFile(localAbs(rel));
          const rb = await remote.read(rel);
          if (moved(rel)) later(rel);
          else if (lb.equals(rb)) {
            if (remote.isPlain && remote.isPlain(rel)) await push(rel); // 암호화를 새로 켠 경우 다시 올림
            else next[rel] = { l: L.ver, r: R.ver };
          }
          else await resolveConflict(rel, lb, rb, L.time >= R.time);
        } else if (lc) await push(rel);
        else if (rc) await pull(rel);
        else next[rel] = M;
      } else if (L && !R) {
        const lc = !M || L.ver !== M.l;
        if (M && !lc && isRoot(rel)) await push(rel); // 할 일 목록은 동기화로 지우지 않는다
        else if (M && !lc && imageUse(rel) === 'note') await push(rel); // 다른 기기가 정리했지만 여기서는 쓰는 중
        else if (M && !lc && ['trash', 'history'].includes(imageUse(rel))) next[rel] = M; // 복원할 수 있게 이 기기에만 둔다
        else if (M && !lc && holdLocal && imageUse(rel) !== 'none') {
          next[rel] = M;
          stats.held++;
        } else if (M && !lc) {
          if (moved(rel)) {
            later(rel);
            continue;
          }
          if (hooks.beforeDelete) hooks.beforeDelete(rel); // 휴지통으로
          fs.unlinkSync(localAbs(rel));
          changedLocal.push(rel);
          stats.deleted++;
        } else await push(rel);
      } else if (!L && R) {
        const rc = !M || R.ver !== M.r;
        if (M && !rc && isRoot(rel)) await pull(rel);
        else if (M && !rc && imageUse(rel) === 'note') await pull(rel); // 메모에서 쓰는데 파일만 없어졌다
        else if (M && !rc && holdRemote && !['none', 'history'].includes(imageUse(rel))) {
          next[rel] = M;
          stats.held++;
        } else if (M && !rc) {
          if (moved(rel)) {
            later(rel); // 그 사이 다시 만들었다
            continue;
          }
          await remote.remove(rel);
          stats.deleted++;
        } else await pull(rel);
      }
      // 양쪽 다 없으면 manifest 에서 제거 (next 에 넣지 않음)
    } catch (e) {
      log(`동기화 실패: ${rel} - ${e.message}`);
      if (M) next[rel] = M;
    }
  }

  // 충돌 해결 (두 기기에서 같은 메모를 동시에 고친 경우)
  //  - 날짜 메모 · 자주 보는 메모: 마지막에 고친 내용만 남긴다.
  //    밀려난 쪽 내용은 이 기기의 메모 "기록"에 남겨서 되돌릴 수 있다
  //  - 할 일: 최신 목록에 다른 쪽에만 있는 항목을 추가
  async function resolveConflict(rel, lb, rb, localWins) {
    stats.conflicts++;
    const win = (localWins ? lb : rb).toString('utf8');
    const lose = (localWins ? rb : lb).toString('utf8');
    const writeLocal = (text) => {
      writeAtomic(localAbs(rel), text);
      local[rel] = localStat(rel);
      changedLocal.push(rel);
    };
    if (rel.startsWith('attachments/')) {
      // 이미지는 이름이 고유해서 사실상 충돌하지 않는다. 혹시 생기면 최신 것을 쓴다
      if (!localWins) {
        writeAtomic(localAbs(rel), rb);
        local[rel] = localStat(rel);
        changedLocal.push(rel);
      }
      await push(rel);
    } else if (rel.startsWith('daily/') || rel.startsWith('pinned/')) {
      if (localWins) {
        if (hooks.keepVersion) hooks.keepVersion(rel, lose); // 다른 기기 내용을 기록에
      } else if (hooks.beforeOverwrite) hooks.beforeOverwrite(rel); // 이 기기 내용을 기록에
      writeLocal(win);
      await push(rel);
    } else {
      let merged = win;
      try {
        const w = JSON.parse(win);
        const l = JSON.parse(lose);
        if (Array.isArray(w) && Array.isArray(l)) merged = JSON.stringify(mergeLists(w, l), null, 2);
      } catch {}
      writeLocal(merged);
      await push(rel);
    }
  }

  if (stats.held) {
    log(`메모 ${stats.held}개가 한꺼번에 지워지려고 해서 이번엔 지우지 않았어요. 외부 저장소 연결을 확인하세요. 일부러 지운 거라면 설정에서 동기화를 껐다 켜면 지우지 않고 다시 합쳐요.`);
  }
  fs.mkdirSync(manifestDir, { recursive: true });
  writeAtomic(manifestFile, JSON.stringify(next));
  return { ...stats, changedLocal };
}

async function testConnection(cfg) {
  const remote = await prepareRemote(cfg);
  const list = await remote.list();
  return { ok: true, files: Object.keys(list).length };
}

// 자주 쓰는 클라우드 폴더 자동 감지
function detectCloudFolders() {
  const home = os.homedir();
  const found = [];
  const add = (label, p) => {
    try {
      if (p && fs.existsSync(p) && fs.statSync(p).isDirectory()) found.push({ label, path: p });
    } catch {}
  };
  const globDir = (dir, re) => {
    try {
      return fs.readdirSync(dir).filter((n) => re.test(n)).map((n) => path.join(dir, n));
    } catch {
      return [];
    }
  };

  if (process.platform === 'darwin') {
    add('iCloud Drive', path.join(home, 'Library/Mobile Documents/com~apple~CloudDocs'));
    for (const g of globDir(path.join(home, 'Library/CloudStorage'), /^GoogleDrive/)) {
      add('Google Drive', path.join(g, 'My Drive'));
      add('Google Drive', path.join(g, '내 드라이브'));
    }
    for (const o of globDir(path.join(home, 'Library/CloudStorage'), /^OneDrive/)) add('OneDrive', o);
    add('Dropbox', path.join(home, 'Library/CloudStorage/Dropbox'));
  } else if (process.platform === 'win32') {
    add('iCloud Drive', path.join(home, 'iCloudDrive'));
    for (const d of 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('')) {
      add('Google Drive', `${d}:\\My Drive`);
      add('Google Drive', `${d}:\\내 드라이브`);
    }
    add('Google Drive', path.join(home, 'Google Drive'));
    add('OneDrive', process.env.OneDrive);
  } else {
    add('Google Drive', path.join(home, 'GoogleDrive'));
    add('Google Drive', path.join(home, 'Google Drive'));
    add('Nextcloud', path.join(home, 'Nextcloud'));
  }
  add('Synology Drive', path.join(home, 'SynologyDrive'));
  add('Synology Drive', path.join(home, 'Synology Drive'));
  add('Dropbox', path.join(home, 'Dropbox'));
  const seen = new Set();
  return found.filter((f) => (seen.has(f.path) ? false : seen.add(f.path)));
}

module.exports = { syncOnce, testConnection, detectCloudFolders, mergeLists };
