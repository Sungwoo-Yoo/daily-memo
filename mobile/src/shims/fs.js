// 휴대폰용 fs: 데스크톱 코드(lib/store.js 등)는 동기 fs 를 쓰므로,
// 메모(글자 파일)는 메모리에 올려 두고 바뀐 내용을 뒤에서 기기 저장소에 쓴다.
// 이미지(attachments/)는 크기 목록만 메모리에 두고 내용은 필요할 때 읽는다 (메모리 절약).
//
// 경로는 모두 '/data/...' 형태의 가상 경로 → 기기 저장소의 앱 전용 폴더(Directory.Data) 아래로 저장.
import { Buffer } from 'buffer';
import { Filesystem, Directory } from '@capacitor/filesystem';

const ROOT = '/data';
const files = new Map(); // path -> { data: Buffer|null, size, mtimeMs }
const dirs = new Set([ROOT]);
const pending = new Map(); // path -> 'write' | 'delete' (아직 기기 저장소에 안 쓴 것)
let flushTimer = null;
let flushing = null;
let inflight = []; // 지금 쓰는 중인 것 [path, op]
let onError = (e) => console.warn('[fs]', e);
// 수정 시각: 동기화가 "바뀐 파일"을 수정 시각으로 판단하므로, 앱을 다시 켜도 같은 값이 나오게 따로 저장한다
const META = '.fsmeta.json';
let metaDirty = false;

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

function schedule(p, op) {
  if (isVolatile(p)) return;
  pending.set(p, op);
  metaDirty = true;
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => flush().catch(onError), 300);
}

// ---------------------------------------------------------------- 기기 저장소와 주고받기
export async function flush() {
  while (flushing) await flushing;
  if (!pending.size && !metaDirty) return;
  // 쓰기를 먼저, 지우기는 나중에: 이름 바꾸기 · 휴지통으로 옮기기 도중에 앱이 꺼져도 어느 한쪽에는 남는다
  const batch = [...pending].sort((a, b) => (a[1] === 'delete') - (b[1] === 'delete'));
  pending.clear();
  inflight = batch;
  const writeMeta = metaDirty;
  metaDirty = false;
  flushing = (async () => {
    for (const [p, op] of batch) {
      try {
        if (op === 'delete') {
          await Filesystem.deleteFile({ path: rel(p), directory: Directory.Data }).catch(() => {});
        } else {
          const f = files.get(p);
          if (!f || !f.data) continue;
          await Filesystem.writeFile({ path: rel(p), directory: Directory.Data, data: f.data.toString('base64'), recursive: true });
          // 이미지는 저장한 뒤 메모리에서 내린다
          if (isLazy(p) && !pending.has(p)) f.data = null;
        }
      } catch (e) {
        onError(e);
        if (!pending.has(p)) pending.set(p, op); // 다음에 다시
      }
    }
    if (writeMeta) {
      const meta = {};
      for (const [p, f] of files) if (!isVolatile(p)) meta[rel(p)] = [Math.floor(f.mtimeMs), f.size]; // 크기도: 기기마다 readdir 의 크기 표기가 달라서
      try {
        await Filesystem.writeFile({ path: META, directory: Directory.Data, data: Buffer.from(JSON.stringify(meta)).toString('base64') });
      } catch (e) {
        metaDirty = true;
        onError(e);
      }
    }
    inflight = [];
    if (!pending.size) dropStash();
    if (pending.size || metaDirty) {
      clearTimeout(flushTimer);
      flushTimer = setTimeout(() => flush().catch(onError), 1000);
    }
  })();
  try {
    await flushing;
  } finally {
    flushing = null;
  }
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
    if (data === null) files.delete(p);
    else {
      const buf = Buffer.from(data, 'base64');
      files.set(p, { data: buf, size: buf.length, mtimeMs: t });
      addDirs(p);
    }
    schedule(p, data === null ? 'delete' : 'write');
  }
  if (!pending.size) dropStash();
}

// 시작할 때 한 번: 기기 저장소의 파일을 메모리로 올린다
export async function load(subdirs, { eagerAll = false, errorHandler } = {}) {
  if (errorHandler) onError = errorHandler;
  let meta = {};
  try {
    meta = JSON.parse(Buffer.from((await Filesystem.readFile({ path: META, directory: Directory.Data })).data, 'base64').toString('utf8'));
  } catch {}
  async function walk(r) {
    let list;
    try {
      list = (await Filesystem.readdir({ path: r, directory: Directory.Data })).files;
    } catch {
      return;
    }
    dirs.add(norm(ROOT + '/' + r));
    for (const ent of list) {
      const childRel = r ? r + '/' + ent.name : ent.name;
      const p = norm(ROOT + '/' + childRel);
      if (ent.type === 'directory') {
        await walk(childRel);
        continue;
      }
      if (!r && ent.name === META) continue;
      const m = meta[childRel];
      const mtimeMs = (Array.isArray(m) ? Number(m[0]) : Number(m)) || Number(ent.mtime) || Date.now();
      if (isLazy(p) && !eagerAll) {
        files.set(p, { data: null, size: Array.isArray(m) && m[1] >= 0 ? m[1] : Number(ent.size) || 0, mtimeMs });
      } else {
        const r2 = await Filesystem.readFile({ path: childRel, directory: Directory.Data });
        const data = Buffer.from(r2.data, 'base64');
        files.set(p, { data, size: data.length, mtimeMs });
      }
      addDirs(p);
    }
  }
  for (const s of subdirs) await walk(s);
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

// 아직 기기에 쓰지 못한 것이 있는지 (저장 공간이 없을 때 등)
export const unsaved = () => pending.size > 0;

export const has = (p) => files.has(norm(p));
export const memoryData = (p) => files.get(norm(p))?.data || null;
export const pendingCount = () => pending.size;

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
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => flush().catch(onError), 300);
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
