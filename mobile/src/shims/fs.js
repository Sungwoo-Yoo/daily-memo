// 휴대폰용 fs: 데스크톱 코드(lib/store.js 등)는 동기 fs 를 쓰므로,
// 메모(글자 파일)는 메모리에 올려 두고 바뀐 내용을 뒤에서 기기 저장소에 쓴다.
// 이미지(attachments/)는 크기 목록만 메모리에 두고 내용은 필요할 때 읽는다 (메모리 절약).
//
// 경로는 모두 '/data/...' 형태의 가상 경로 → 기기 저장소의 앱 전용 폴더(Directory.Data) 아래로 저장.
//
// 기기의 파일 쓰기는 "비우고 새로 쓰기" 라서, 쓰는 도중에 앱이 꺼지면 반쪽 파일이 남는다. 그래서
//  - 글자 파일: 바뀐 것을 통째로 일지(LOGS)에 먼저 적고 → 하나씩 쓰고 → 일지를 지운다. 켤 때 일지가 남아 있으면 그 내용을 다시 쓴다.
//    일지를 적다가 꺼졌으면 아직 아무 파일도 건드리지 않은 것이다 → 언제 꺼져도 파일들은 "바뀌기 전" 아니면 "바뀐 뒤" 로 서로 맞는다.
//  - 이미지: 다른 이름(PART)으로 다 쓴 뒤에 제 이름으로 바꾼다.
import { Buffer } from 'buffer';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';

const ROOT = '/data';
const files = new Map(); // path -> { data: Buffer|null, size, mtimeMs }
const dirs = new Set([ROOT]);
const pending = new Map(); // path -> 'write' | 'delete' (아직 기기 저장소에 안 쓴 것, 마지막으로 바뀐 순서)
const disk = new Set(); // 기기 저장소에 있는(있을 수 있는) 파일
let flushTimer = null;
let flushing = null;
let inflight = []; // 지금 쓰는 중인 것 [path, op]
let since = 0; // 밀린 것이 처음 생긴 때
let wait = 1000; // 못 썼을 때 다시 해 보기까지 (점점 길게)
let onError = (e) => console.warn('[fs]', e);
// 수정 시각: 동기화가 "바뀐 파일"을 수정 시각으로 판단하므로, 앱을 다시 켜도 같은 값이 나오게 따로 저장한다
const META = '.fsmeta.json';
let metaDirty = false;
// 일지: 번호가 META 의 번호(SEQ)보다 크면 아직 다 반영하지 못한 것이다
const LOGS = ['.fslog-0.json', '.fslog-1.json'];
const SEQ = '#';
const LOG_MAX = 8 * 1024 * 1024; // 한 번에 아주 많이 바뀌었으면 (처음 동기화) 이만큼씩 나누어 쓴다
let seq = 0;
let openLog = ''; // 못 쓴 것이 있어서 아직 지우면 안 되는 일지
const PART = '.dm-part';
const WEB_STORE = Capacitor.getPlatform() === 'web'; // IndexedDB: 파일 하나는 늘 통째로 바뀐다

const norm = (p) => {
  const parts = [];
  for (const s of String(p).split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') parts.pop();
    else parts.push(s);
  }
  return '/' + parts.join('/');
};
const parent = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
const rel = (p) => p.slice(ROOT.length + 1); // 기기 저장소 안 경로
const isLazy = (p) => /\/attachments\/[^/]+$/.test(p); // 이미지: 내용은 필요할 때만

function err(code, p, msg) {
  const e = new Error(`${code}: ${msg}, '${p}'`);
  e.code = code;
  return e;
}
function toBuf(data, enc) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return Buffer.from(String(data), typeof enc === 'string' ? enc : 'utf8');
}
function addDirs(p) {
  for (let d = parent(p); d && d !== '/' && !dirs.has(d); d = parent(d)) dirs.add(d);
}

// 기기 저장소에 쓰지 않고 메모리에만 두는 폴더 (웹 버전에서 "로그인 유지" 를 고르지 않았을 때의 메모)
let volatile = [];
const isVolatile = (p) => volatile.some((d) => p === d || p.startsWith(d + '/'));
export function setVolatile(prefixes) {
  volatile = prefixes.map(norm);
}

function later(ms) {
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => flush().catch(onError), ms);
}
function schedule(p, op) {
  if (isVolatile(p)) return;
  if (!pending.size) since = Date.now();
  pending.delete(p); // 다시 바뀌었으면 맨 뒤로: 바뀐 순서대로 쓴다
  pending.set(p, op);
  metaDirty = true;
  later(Math.max(0, Math.min(300, since + 2000 - Date.now()))); // 쉬지 않고 바뀌어도 2초를 넘기지 않는다
}

// ---------------------------------------------------------------- 기기 저장소와 주고받기
const where = { directory: Directory.Data };
const put = (r, buf) => Filesystem.writeFile({ ...where, path: r, data: buf.toString('base64'), recursive: true });
const drop = (r) =>
  Filesystem.deleteFile({ ...where, path: r }).catch((e) => {
    if (!/not exist/i.test(String(e && e.message))) throw e;
  });

// 밀린 것을 지금 다 쓴다 → 부를 때까지 바뀐 것이 모두 기기에 저장됐으면 true (못 썼으면 뒤에서 다시 해 본다)
export async function flush() {
  while (flushing) await flushing;
  if (!pending.size && !metaDirty) return true;
  let ok = false;
  flushing = flushAll();
  try {
    ok = await flushing;
  } finally {
    flushing = null;
    inflight = [];
  }
  if (!ok) {
    later(wait);
    wait = Math.min(wait * 2, 30000);
  } else {
    wait = 1000;
    if (!pending.size) dropStash();
  }
  return ok;
}

async function flushAll() {
  let ok = true;
  const failed = []; // 못 쓴 이미지
  while (pending.size || metaDirty) {
    const texts = takeTexts();
    if ((texts.length || metaDirty) && !(await writeTexts(texts))) {
      ok = false; // 못 쓴 것은 pending 에 다시 들어 있다
      break;
    }
    // 이미지는 한 장씩: 쓰는 동안 바뀐 글이 있으면 그 글부터 쓴다
    const img = [...pending].find(([p]) => isLazy(p));
    if (!img) continue;
    pending.delete(img[0]);
    inflight = [img];
    try {
      await writeImage(...img);
    } catch (e) {
      onError(e);
      failed.push(img);
    }
  }
  for (const [p, op] of failed) if (!pending.has(p)) pending.set(p, op);
  return ok && !failed.length;
}

function takeTexts() {
  const out = [];
  let size = 0;
  for (const [p, op] of pending) {
    if (isLazy(p)) continue;
    const f = files.get(p);
    const data = op === 'write' && f ? f.data : null;
    // 앞의 일지에 못 쓴 것이 있으면 나누지 않는다 (그것까지 모두 새 일지에 담아야 앞의 일지를 지울 수 있다)
    if (out.length && !openLog && size + (data ? data.length : 0) > LOG_MAX) break;
    size += data ? data.length : 0;
    out.push({ p, op, data, t: f ? f.mtimeMs : 0 });
  }
  for (const x of out) pending.delete(x.p);
  return out.filter((x) => x.data || disk.has(x.p)); // 기기에 쓴 적 없는 임시 파일은 지울 것도 없다
}

async function writeTexts(list) {
  inflight = list.map((x) => [x.p, x.op]);
  metaDirty = false;
  const failed = [];
  const again = () => {
    // 그 사이 또 바뀐 것은 새 내용으로
    for (const x of failed) if (!pending.has(x.p)) pending.set(x.p, x.op);
    metaDirty = true;
    return false;
  };
  seq++;
  if (list.length) {
    const log = LOGS[openLog === LOGS[0] ? 1 : 0];
    const rows = list.map((x) => [rel(x.p), x.data && x.data.toString('base64'), x.t]);
    try {
      await Filesystem.writeFile({ ...where, path: log, data: JSON.stringify({ seq, files: rows }), encoding: Encoding.UTF8 });
    } catch (e) {
      // 일지도 못 적으면(저장 공간이 없을 때 등) 파일에는 손대지 않는다: 비우기만 하고 못 쓰면 예전 글까지 잃는다
      onError(e);
      await drop(log).catch(() => {});
      failed.push(...list);
      return again();
    }
    if (openLog) await drop(openLog).catch(() => {});
    openLog = log;
  }
  for (const x of list) {
    try {
      if (x.data) {
        disk.add(x.p);
        await put(rel(x.p), x.data);
      } else {
        await drop(rel(x.p));
        disk.delete(x.p);
      }
    } catch (e) {
      onError(e);
      failed.push(x);
    }
  }
  if (failed.length) return again();
  const meta = { [SEQ]: seq };
  for (const [p, f] of files) if (!isVolatile(p)) meta[rel(p)] = [Math.floor(f.mtimeMs), f.size]; // 크기도: 기기마다 readdir 의 크기 표기가 달라서
  try {
    await put(META, Buffer.from(JSON.stringify(meta)));
  } catch (e) {
    onError(e);
    return again();
  }
  if (openLog) await drop(openLog).catch(() => {});
  openLog = '';
  return true;
}

async function writeImage(p, op) {
  const r = rel(p);
  if (op === 'delete') {
    if (disk.has(p)) await drop(r);
    disk.delete(p);
    return;
  }
  const f = files.get(p);
  if (!f || !f.data) return;
  disk.add(p);
  if (WEB_STORE) await put(r, f.data);
  else {
    try {
      await put(r + PART, f.data);
      await Filesystem.rename({ ...where, from: r + PART, to: r, toDirectory: Directory.Data });
    } catch (e) {
      await drop(r + PART).catch(() => {});
      throw e;
    }
  }
  if (!pending.has(p)) f.data = null; // 저장한 이미지는 메모리에서 내린다
}

// 켰을 때: 쓰다 만 묶음이 있으면 마저 쓴다
async function replay(done) {
  const logs = [];
  for (const path of LOGS) {
    let l = null;
    try {
      l = JSON.parse((await Filesystem.readFile({ ...where, path, encoding: Encoding.UTF8 })).data);
    } catch {} // 없거나(보통), 적다가 꺼졌다 (그러면 파일은 그대로다)
    if (l && l.seq > done && Array.isArray(l.files)) logs.push({ path, seq: l.seq, files: l.files });
    else if (l) await drop(path).catch(() => {});
  }
  for (const l of logs.sort((a, b) => a.seq - b.seq)) {
    for (const [r, data, t] of l.files) restore(norm(ROOT + '/' + r), data, t);
    seq = Math.max(seq, l.seq);
    openLog = l.path; // 새 일지에 모두 담은 뒤에 지운다
  }
}
function restore(p, data, t) {
  if (data === null) files.delete(p);
  else {
    const buf = Buffer.from(data, 'base64');
    files.set(p, { data: buf, size: buf.length, mtimeMs: t });
    addDirs(p);
  }
  schedule(p, data === null ? 'delete' : 'write');
}

// 웹: 새로고침하거나 탭을 닫으면 뒤에서 쓰던 것이 끊긴다 → 아직 못 쓴 것을 바로 쓸 수 있는 localStorage 에 맡겨 두고,
// 다음에 열 때 되살린다. 이미지는 커서 맡기지 않는다 (이미지는 넣을 때 바로 쓴다)
const STASH = 'dm-unsaved';
let stashed = false;
function dropStash() {
  if (!stashed) return;
  stashed = false;
  localStorage.removeItem(STASH);
}
export function stash() {
  const out = [];
  for (const [p, op] of new Map([...inflight, ...pending])) {
    const f = files.get(p);
    if (isVolatile(p) || isLazy(p)) continue;
    if (op === 'delete' && !f) out.push([p, null, Date.now()]);
    else if (f && f.data) out.push([p, f.data.toString('base64'), f.mtimeMs]);
  }
  if (!out.length) return;
  out.sort((a, b) => (a[1] || '').length - (b[1] || '').length);
  // 넘치면(약 5MB) 큰 것부터 뺀다
  for (; out.length; out.pop()) {
    try {
      localStorage.setItem(STASH, JSON.stringify(out));
      stashed = true;
      return;
    } catch {}
  }
}
function unstash() {
  let list;
  try {
    list = JSON.parse(localStorage.getItem(STASH) || 'null');
  } catch {}
  if (!Array.isArray(list)) return;
  stashed = true; // 기기 저장소에 다 쓰면 지운다
  for (const [p, data, t] of list) {
    const f = files.get(p);
    if (f && f.mtimeMs > t) continue; // 그 뒤에 다시 저장된 것이 있다 (다른 탭 등)
    restore(p, data, t);
  }
  if (!pending.size) dropStash();
}

// 시작할 때 한 번: 기기 저장소의 파일을 메모리로 올린다
export async function load(subdirs, { eagerAll = false, errorHandler } = {}) {
  if (errorHandler) onError = errorHandler;
  let meta = {};
  try {
    meta = JSON.parse(Buffer.from((await Filesystem.readFile({ ...where, path: META })).data, 'base64').toString('utf8')) || {};
  } catch {}
  const todo = [];
  async function walk(r) {
    let list;
    try {
      list = (await Filesystem.readdir({ ...where, path: r })).files;
    } catch {
      return;
    }
    dirs.add(norm(ROOT + '/' + r));
    for (const ent of list) {
      const childRel = r ? r + '/' + ent.name : ent.name;
      if (ent.type === 'directory') {
        await walk(childRel);
        continue;
      }
      if (!r && (ent.name === META || LOGS.includes(ent.name))) continue;
      if (ent.name.endsWith(PART)) {
        await drop(childRel).catch(() => {}); // 쓰다 만 이미지
        continue;
      }
      const p = norm(ROOT + '/' + childRel);
      const m = meta[childRel];
      const mtimeMs = (Array.isArray(m) ? Number(m[0]) : Number(m)) || Number(ent.mtime) || Date.now();
      disk.add(p);
      addDirs(p);
      // 자리를 먼저 잡아 두고(순서 유지) 내용은 아래에서 읽는다
      files.set(p, { data: null, size: Array.isArray(m) && m[1] >= 0 ? m[1] : Number(ent.size) || 0, mtimeMs });
      if (!isLazy(p) || eagerAll) todo.push([p, childRel]);
    }
  }
  for (const s of subdirs) await walk(s);
  // 여러 개를 함께 읽는다 (메모가 많으면 하나씩 읽는 데 오래 걸린다)
  let i = 0;
  const reader = async () => {
    while (i < todo.length) {
      const [p, r] = todo[i++];
      const data = Buffer.from((await Filesystem.readFile({ ...where, path: r })).data, 'base64');
      Object.assign(files.get(p), { data, size: data.length });
    }
  };
  await Promise.all(Array.from({ length: 8 }, reader));
  const done = Number(meta[SEQ]) || 0;
  seq = done;
  await replay(done);
  if (typeof localStorage !== 'undefined') unstash();
}

// 이미지 등 메모리에 없는 파일을 기기 저장소에서 읽기
async function loadData(p) {
  const f = files.get(p);
  if (!f) throw err('ENOENT', p, 'no such file or directory');
  if (f.data) return f.data;
  const r = await Filesystem.readFile({ path: rel(p), directory: Directory.Data });
  return Buffer.from(r.data, 'base64');
}

// 기기에 다 쓴 파일인지
export const stored = (p) => ((p = norm(p)), files.has(p) && !pending.has(p) && !inflight.some(([q]) => q === p));
export const has = (p) => files.has(norm(p));
export const memoryData = (p) => files.get(norm(p))?.data || null;
export const pendingCount = () => pending.size + inflight.length;

// ---------------------------------------------------------------- Node fs 와 같은 모양의 함수들
export function existsSync(p) {
  p = norm(p);
  return files.has(p) || dirs.has(p);
}
export function readFileSync(p, opt) {
  p = norm(p);
  const f = files.get(p);
  if (!f) throw err('ENOENT', p, 'no such file or directory');
  if (!f.data) throw err('EAGAIN', p, '이미지는 비동기로 읽어야 합니다 (fs.promises.readFile)');
  const enc = typeof opt === 'string' ? opt : opt && opt.encoding;
  return enc ? f.data.toString(enc) : Buffer.from(f.data);
}
export function writeFileSync(p, data, opt) {
  p = norm(p);
  if (!dirs.has(parent(p))) throw err('ENOENT', p, 'no such file or directory');
  const buf = Buffer.from(toBuf(data, typeof opt === 'string' ? opt : opt && opt.encoding));
  files.set(p, { data: buf, size: buf.length, mtimeMs: Date.now() });
  schedule(p, 'write');
}
export function mkdirSync(p) {
  p = norm(p);
  addDirs(p + '/x');
  dirs.add(p);
}
export function readdirSync(p, opt) {
  p = norm(p);
  if (!dirs.has(p)) throw err('ENOENT', p, 'no such file or directory');
  const names = new Map();
  const pre = p === '/' ? '/' : p + '/';
  for (const f of files.keys()) if (f.startsWith(pre) && !f.slice(pre.length).includes('/')) names.set(f.slice(pre.length), false);
  for (const d of dirs) if (d.startsWith(pre) && d !== p && !d.slice(pre.length).includes('/')) names.set(d.slice(pre.length), true);
  const sorted = [...names.keys()].sort();
  if (opt && opt.withFileTypes) {
    return sorted.map((name) => ({ name, isDirectory: () => names.get(name), isFile: () => !names.get(name) }));
  }
  return sorted;
}
export function statSync(p, opt) {
  p = norm(p);
  const f = files.get(p);
  if (f) return { size: f.size, mtimeMs: f.mtimeMs, mtime: new Date(f.mtimeMs), isDirectory: () => false, isFile: () => true };
  if (dirs.has(p)) return { size: 0, mtimeMs: 0, mtime: new Date(0), isDirectory: () => true, isFile: () => false };
  if (opt && opt.throwIfNoEntry === false) return undefined;
  throw err('ENOENT', p, 'no such file or directory');
}
export function unlinkSync(p) {
  p = norm(p);
  if (!files.delete(p)) throw err('ENOENT', p, 'no such file or directory');
  schedule(p, 'delete');
}
export function renameSync(a, b) {
  a = norm(a);
  b = norm(b);
  const f = files.get(a);
  if (!f) throw err('ENOENT', a, 'no such file or directory');
  if (!f.data && isLazy(a)) {
    // 메모리에 없는 이미지: 기기 저장소에서 직접 옮긴다
    files.delete(a);
    files.set(b, { ...f, mtimeMs: Date.now() });
    addDirs(b);
    Filesystem.rename({ from: rel(a), to: rel(b), directory: Directory.Data, toDirectory: Directory.Data }).catch(onError);
    return;
  }
  files.delete(a);
  files.set(b, f);
  addDirs(b);
  schedule(a, 'delete');
  schedule(b, 'write');
}
export function copyFileSync(a, b) {
  const data = readFileSync(a);
  writeFileSync(b, data);
}
export function utimesSync(p, _atime, mtime) {
  const f = files.get(norm(p));
  if (!f) return;
  f.mtimeMs = mtime instanceof Date ? mtime.getTime() : Number(mtime) * 1000;
  metaDirty = true;
  later(300);
}
export function rmSync(p, opt = {}) {
  p = norm(p);
  if (files.has(p)) return unlinkSync(p);
  if (!dirs.has(p)) {
    if (opt.force) return;
    throw err('ENOENT', p, 'no such file or directory');
  }
  const pre = p + '/';
  for (const f of [...files.keys()]) if (f.startsWith(pre)) unlinkSync(f);
  for (const d of [...dirs]) if (d === p || d.startsWith(pre)) dirs.delete(d);
}

export const promises = {
  async readFile(p, opt) {
    p = norm(p);
    const data = await loadData(p);
    const enc = typeof opt === 'string' ? opt : opt && opt.encoding;
    return enc ? data.toString(enc) : Buffer.from(data);
  },
  async writeFile(p, data, opt) {
    writeFileSync(p, data, opt);
  },
};

export default {
  existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, unlinkSync, renameSync,
  copyFileSync, utimesSync, rmSync, promises,
};
