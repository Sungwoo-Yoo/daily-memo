// 로컬 저장소: 모든 메모는 dataDir 아래의 평범한 파일로 저장된다.
//   daily/YYYY-MM-DD.html | .md   날짜별 메모 (서식 메모 / 마크다운 메모)
//   pinned/<id>.json              자주 보는 메모, 날짜 아래에 더한 메모 { id, title, format, content, created, updated }
//   todos.json                    할 일 [{ id, text, done, date, created, doneAt, doneDate, time, ruleId }]
//   recurring.json                반복 할 일 규칙 (src/js/recur.js)
//   attachments/<name>            붙여넣은 이미지
//   .history/<key>/<ts>.<ext>     버전 기록 (이 기기에만, 동기화 안 함)
//   .trash/                       휴지통 (이 기기에만, 30일 후 자동 비움)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { merge3 } = require('./merge');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[a-zA-Z0-9_-]+$/;
// 날짜 아래에 더한 메모는 pinned/ 에 있고 id 에 날짜가 들어 있다: d2026-12-26-xxxx (src/js/util.js 와 같다)
const dayOfId = (id) => (/^d(\d{4}-\d{2}-\d{2})-/.exec(id || '') || [])[1] || undefined;
const dayTitle = (n) => [dayOfId(n.id), n.title || '메모'].filter(Boolean).join(' ');
const ASSET_RE = /^[a-zA-Z0-9_-]+\.(png|jpe?g|gif|webp)$/i;
const HISTORY_GAP = 10 * 60 * 1000; // 버전은 최소 10분 간격으로 남김
const HISTORY_MAX = 100;
const TRASH_DAYS = 30;

const sha = (s) => crypto.createHash('sha1').update(s == null ? '' : s).digest('hex');

const TOMBSTONE_KEEP = 180 * 24 * 3600 * 1000; // 지운 할 일 표시는 180일 보관
const stableJson = (v) =>
  JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

class Store {
  constructor(dataDir) {
    // 클라우드 동기화용 훅 (lib/cloud.js)
    //  onChange(rel): 동기화 대상 파일(daily/, pinned/, attachments/, todos.json, recurring.json)이 바뀐 뒤
    //  mergeHook(rel, base, mine, cur, format): 편집 중 다른 곳에서 바뀐 내용과 합치기 → { content } 또는 null(기본 병합)
    this.onChange = null;
    this.mergeHook = null;
    //  extraRefs(): 메모 파일 밖에서 이미지를 쓰는 글 (메모 양식). 안 쓰는 이미지를 가릴 때 같이 본다
    this.extraRefs = null;
    this.setDir(dataDir);
  }

  _changed(file) {
    if (!this.onChange) return;
    const rel = path.relative(this.dir, file).split(path.sep).join('/');
    if (/^(daily|pinned|attachments)\/[^/]+$/.test(rel) || rel === 'todos.json' || rel === 'recurring.json') {
      try {
        this.onChange(rel);
      } catch (e) {
        console.error('onChange', e);
      }
    }
  }

  _unlink(file) {
    fs.unlinkSync(file);
    this._changed(file);
  }

  _merge(rel, base, mine, cur, format) {
    const r = this.mergeHook && this.mergeHook(rel, base, mine, cur, format);
    return r || merge3(base, mine, cur, format);
  }

  setDir(dataDir) {
    this.dir = dataDir;
    for (const d of ['daily', 'pinned', 'attachments', '.history', '.trash']) {
      fs.mkdirSync(path.join(dataDir, d), { recursive: true });
    }
    this.purgeTrash({ olderThanDays: TRASH_DAYS });
  }

  _p(...parts) {
    return path.join(this.dir, ...parts);
  }
  _abs(rel) {
    return this._p(...rel.split('/'));
  }

  _writeAtomic(file, data, opts) {
    writeAtomic(file, data, opts);
    this._changed(file);
  }

  // ================================================================ 날짜별 메모
  _dailyFile(date) {
    if (!DATE_RE.test(date)) throw new Error('잘못된 날짜');
    for (const ext of ['md', 'html']) {
      const rel = `daily/${date}.${ext}`;
      if (fs.existsSync(this._abs(rel))) return { rel, format: ext };
    }
    return null;
  }

  listDaily() {
    const set = new Set();
    for (const f of fs.readdirSync(this._p('daily'))) {
      const m = f.match(/^(\d{4}-\d{2}-\d{2})\.(html|md)$/);
      if (m) set.add(m[1]);
    }
    return [...set].sort().reverse();
  }

  readDaily(date) {
    const f = this._dailyFile(date);
    if (!f) return { content: '', format: null, hash: sha('') };
    const content = fs.readFileSync(this._abs(f.rel), 'utf8');
    return { content, format: f.format, hash: sha(content) };
  }

  // baseHash/base: 편집기가 마지막으로 읽은 내용. 그 사이 파일이 바뀌었으면(동기화 등) 병합한다.
  writeDaily(date, content, format = 'html', { baseHash, base, forceSnapshot = false, flush } = {}) {
    const cur = this.readDaily(date);
    let merged = false;
    let clash = false; // 다른 곳에서 바뀐 내용을 합치지 못하고 덮어쓴다 → 꼭 기록에 남긴다
    if (baseHash && cur.hash !== baseHash) {
      const curFormat = cur.format || format;
      // 형식이 다르면 병합할 수 없으니 내 것을 우선하고 기존 것은 버전 기록에 남긴다
      if (curFormat === format) {
        const r = this._merge(`daily/${date}.${format}`, base, content, cur.content, format);
        merged = r.content !== content;
        content = r.content;
      } else clash = true;
    }
    const blank = isBlank(content, format);
    if (cur.format) this._snapshot(`daily/${date}.${cur.format}`, cur.content, merged || clash || blank || forceSnapshot);

    const rel = `daily/${date}.${format}`;
    if (blank) {
      if (cur.format) {
        this._toTrash(`daily/${date}.${cur.format}`, cur.content, `${date} 메모`);
        this._unlink(this._abs(`daily/${date}.${cur.format}`));
      }
      return { hash: sha(''), content: '', merged };
    }
    this._writeAtomic(this._abs(rel), content, { flush });
    // 형식을 바꾼 경우 이전 형식 파일 제거
    const other = `daily/${date}.${format === 'md' ? 'html' : 'md'}`;
    if (fs.existsSync(this._abs(other))) this._unlink(this._abs(other));
    return { hash: sha(content), content, merged };
  }

  // 빠른 메모 등: 오늘 메모 끝에 덧붙이기
  appendDaily(date, piece, defaultFormat) {
    const cur = this.readDaily(date);
    const format = cur.format || defaultFormat;
    const text = piece[format];
    const content = cur.content ? (format === 'md' ? cur.content.replace(/\n*$/, '\n') + text : cur.content + text) : text;
    return this.writeDaily(date, content, format, { baseHash: cur.hash, base: cur.content });
  }

  searchDaily(q) {
    q = (q || '').trim().toLowerCase();
    if (!q) return [];
    const out = [];
    for (const date of this.listDaily()) {
      const r = this.readDaily(date);
      const text = r.format === 'md' ? mdToText(r.content) : htmlToText(r.content);
      const i = text.toLowerCase().indexOf(q);
      if (i >= 0 || date.includes(q)) {
        const s = Math.max(0, i - 20);
        out.push({ date, snippet: i >= 0 ? (s > 0 ? '…' : '') + text.slice(s, i + q.length + 40) : text.slice(0, 60) });
      }
    }
    // 제목이 있는 메모(자주 보는 메모, 날짜 아래에 더한 메모)는 제목과 내용에서 찾는다
    for (const { id } of this.listPinned()) {
      let n = null;
      try {
        n = this.readPinned(id);
      } catch {}
      if (!n) continue;
      const text = n.format === 'md' ? mdToText(n.content) : htmlToText(n.content);
      const i = text.toLowerCase().indexOf(q);
      const date = dayOfId(id);
      if (i < 0 && !(n.title || '').toLowerCase().includes(q) && !(date || '').includes(q)) continue;
      const s = Math.max(0, i - 20);
      out.push({ id, title: n.title, date, snippet: i >= 0 ? (s > 0 ? '…' : '') + text.slice(s, i + q.length + 40) : text.slice(0, 60) });
    }
    // 자주 보는 메모 → 날짜 최신순 (같은 날은 그날 메모 먼저)
    return out.sort((a, b) => (b.date || '9').localeCompare(a.date || '9') || !!a.id - !!b.id);
  }

  // 날짜별 첫 줄 미리보기 (달력 툴팁/트리용)
  dailyPreview(date) {
    const r = this.readDaily(date);
    const t = r.format === 'md' ? mdToText(r.content) : htmlToText(r.content);
    return t.slice(0, 80);
  }

  // ================================================================ 자주 보는 메모
  listPinned() {
    return fs
      .readdirSync(this._p('pinned'))
      .filter((f) => /^[a-zA-Z0-9_-]+\.json$/.test(f))
      .map((f) => {
        try {
          const n = JSON.parse(fs.readFileSync(this._p('pinned', f), 'utf8'));
          // 파일 이름이 곧 id (다른 프로그램이 만든 사본은 안에 적힌 id 가 원본의 것이다)
          return { id: f.slice(0, -5), title: n.title, updated: n.updated, created: n.created, format: n.format || 'html' };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => (a.created || 0) - (b.created || 0));
  }

  readPinned(id) {
    if (!ID_RE.test(id)) throw new Error('잘못된 id');
    const f = this._p('pinned', id + '.json');
    if (!fs.existsSync(f)) return null;
    const n = JSON.parse(fs.readFileSync(f, 'utf8'));
    const content = n.content ?? n.html ?? '';
    return { id, title: n.title, format: n.format || 'html', content, created: n.created, updated: n.updated, hash: sha(content) };
  }

  // baseTitle: 화면이 마지막으로 읽은 제목. 제목은 그대로 두고 글만 고쳤으면, 그 사이 바뀐 제목을 되돌리지 않는다
  writePinned(note, { baseHash, base, baseTitle, forceSnapshot = false, flush } = {}) {
    if (!ID_RE.test(note.id)) throw new Error('잘못된 id');
    const prev = this.readPinned(note.id);
    let content = note.content ?? prev?.content ?? '';
    const format = note.format || prev?.format || 'html';
    let merged = false;
    let clash = false;
    if (prev && baseHash && prev.hash !== baseHash && note.content != null) {
      if (prev.format === format) {
        const r = this._merge(`pinned/${note.id}.json`, base, content, prev.content, format);
        merged = r.content !== content;
        content = r.content;
      } else clash = true;
    }
    if (prev && prev.content !== content) {
      this._snapshot(`pinned/${note.id}.json`, prev.content, merged || clash || forceSnapshot || isBlank(content, format), prev.format);
    }
    const out = {
      id: note.id,
      title: (baseTitle != null && note.title === baseTitle ? prev?.title : null) ?? note.title ?? prev?.title ?? '새 메모',
      format,
      content,
      created: prev?.created || note.created || Date.now(),
      updated: Date.now(),
    };
    this._writeAtomic(this._p('pinned', note.id + '.json'), JSON.stringify(out, null, 2), { flush });
    return { ...out, hash: sha(content), merged };
  }

  deletePinned(id) {
    const n = this.readPinned(id);
    if (!n) return;
    this._toTrash(`pinned/${id}.json`, fs.readFileSync(this._p('pinned', id + '.json'), 'utf8'), dayTitle(n));
    this._unlink(this._p('pinned', id + '.json'));
  }

  // ================================================================ 할 일
  // 할 일·반복 규칙은 항목마다 updated(마지막으로 바뀐 시각)를 붙이고, 지운 항목은
  // 표시(tombstone)로 남겨 둔다 → 두 기기에서 동시에 고쳐도 항목별로 최신 것이 이기고,
  // 지운 할 일이 다른 기기의 목록 때문에 되살아나지 않는다 (lib/sync.js mergeLists).
  // 표시는 예전 버전 앱에서 보이지 않도록 지난 날짜·완료 상태로 저장한다.
  _readList(name) {
    const f = this._p(name);
    try {
      const v = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : [];
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  // 파일이 깨져서 읽지 못하면 빈 목록처럼 보인다 → 덮어쓰기 전에 원본을 옆에 남겨 둔다
  _keepBroken(name) {
    const f = this._p(name);
    if (!fs.existsSync(f)) return;
    try {
      if (Array.isArray(JSON.parse(fs.readFileSync(f, 'utf8')))) return;
    } catch {}
    try {
      if (fs.readFileSync(f, 'utf8').trim()) fs.writeFileSync(this._p(`${name}.broken-${Date.now()}`), fs.readFileSync(f));
    } catch {}
  }

  setAside(rel) {
    fs.renameSync(this._abs(rel), this._abs(`${rel}.broken-${Date.now()}`));
  }

  // keepUpdated: 동기화로 받은 목록 — 항목의 updated 를 그대로 둔다 (기기 사이 핑퐁 방지)
  _writeList(name, list, tombstone, keepUpdated = false) {
    const now = Date.now();
    this._keepBroken(name);
    const old = new Map(this._readList(name).filter((x) => x && x.id != null).map((x) => [x.id, x]));
    const ids = new Set();
    const out = [];
    for (const x of list) {
      if (!x || x.id == null || ids.has(x.id)) continue;
      ids.add(x.id);
      const o = old.get(x.id);
      const { updated: _u, ...item } = x;
      let updated = now;
      if (keepUpdated && x.updated) updated = x.updated;
      else if (o && !o.deleted) {
        const { updated: ou, ...prev } = o;
        if (stableJson(prev) === stableJson(item)) updated = ou;
      }
      out.push(updated ? { ...item, updated } : item);
    }
    for (const [id, o] of old) {
      if (ids.has(id)) continue;
      if (o.deleted) {
        if (now - Number(o.updated || 0) < TOMBSTONE_KEEP) out.push(o);
      } else out.push({ ...tombstone, id, deleted: true, updated: now });
    }
    this._writeAtomic(this._p(name), JSON.stringify(out, null, 2));
  }

  // 지운 항목 [id, 지운 시각] (name: todos | recurring)
  deletedItems(name) {
    return this._readList(name + '.json').filter((x) => x && x.deleted).map((x) => [String(x.id), Number(x.updated) || 0]);
  }

  readTodos() {
    return this._readList('todos.json').filter((t) => t && !t.deleted);
  }

  // base: 화면이 마지막으로 받아 간 목록. 주면 그 사이 저장소에서 바뀐 것(다른 기기의 할 일, 알림 쪽에서 만든
  // 반복 할 일)을 지우지 않고 항목별로 합친다. 합친 목록을 돌려준다.
  writeTodos(todos, { keepUpdated = false, base } = {}) {
    if (Array.isArray(base)) todos = mergeById(base, todos, this.readTodos());
    this._writeList('todos.json', todos, { text: '', done: true, date: '1970-01-01', doneDate: '1970-01-01' }, keepUpdated);
    return this.readTodos();
  }

  readRecurring() {
    return this._readList('recurring.json').filter((r) => r && !r.deleted);
  }

  writeRecurring(rules, { keepUpdated = false } = {}) {
    this._writeList('recurring.json', rules, { text: '', freq: 'daily', start: '9999-12-31', end: '1970-01-01', days: [], skip: [] }, keepUpdated);
  }

  // ================================================================ 태그 · 링크 색인
  // 메모마다 #태그 와 [[링크]] 를 뽑아 둔다 (파일 수정 시각이 같으면 다시 읽지 않음)
  _indexAll() {
    if (!this._idx || this._idx.dir !== this.dir) this._idx = { dir: this.dir, files: new Map() };
    const cache = this._idx.files;
    const seen = new Set();
    const entries = [];
    const visit = (rel, make) => {
      seen.add(rel);
      let st;
      try {
        st = fs.statSync(this._abs(rel));
      } catch {
        return;
      }
      let e = cache.get(rel);
      if (!e || e.mtime !== st.mtimeMs || e.size !== st.size) {
        try {
          e = { mtime: st.mtimeMs, size: st.size, ...make() };
        } catch {
          return;
        }
        cache.set(rel, e);
      }
      entries.push(e);
    };
    for (const f of fs.readdirSync(this._p('daily'))) {
      const m = /^(\d{4}-\d{2}-\d{2})\.(md|html)$/.exec(f);
      if (!m) continue;
      visit(`daily/${f}`, () => {
        const content = fs.readFileSync(this._p('daily', f), 'utf8');
        return { kind: 'daily', date: m[1], chars: charCount(content, m[2]), ...extractRefs(content, m[2]) };
      });
    }
    for (const f of fs.readdirSync(this._p('pinned'))) {
      if (!/^[a-zA-Z0-9_-]+\.json$/.test(f)) continue;
      visit(`pinned/${f}`, () => {
        const n = JSON.parse(fs.readFileSync(this._p('pinned', f), 'utf8'));
        const content = n.content ?? n.html ?? '';
        const format = n.format || 'html';
        const id = f.slice(0, -5);
        return { kind: 'pinned', id, date: dayOfId(id), title: n.title || '', chars: charCount(content, format), ...extractRefs(content, format) };
      });
    }
    for (const k of cache.keys()) if (!seen.has(k)) cache.delete(k);
    return entries;
  }

  // 한 해 기록: { 'YYYY-MM-DD': { notes, chars } } (메모가 있는 날만. 날짜 아래에 더한 메모도 함께 센다)
  yearStats(year) {
    const out = {};
    for (const e of this._indexAll()) {
      if (!e.date || !e.date.startsWith(`${year}-`)) continue;
      const d = (out[e.date] ||= { notes: 0, chars: 0 });
      d.notes++;
      d.chars += e.chars;
    }
    return out;
  }

  // [{ tag, count }] 많이 쓴 순
  listTags() {
    const count = new Map();
    for (const e of this._indexAll()) for (const t of e.tags) count.set(t, (count.get(t) || 0) + 1);
    return [...count].map(([tag, n]) => ({ tag, count: n })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  // 태그가 붙은 메모들 (날짜 메모는 최신순, 자주 보는 메모는 뒤에)
  notesWithTag(tag) {
    const t = String(tag || '').replace(/^#/, '').toLowerCase();
    return this._indexAll()
      .filter((e) => e.tags.some((x) => x.toLowerCase() === t))
      .map((e) => ({ kind: e.kind, date: e.date, id: e.id, title: e.title, snippet: e.snippets[t] || '' }))
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (a.kind === b.kind ? 0 : a.kind === 'daily' ? -1 : 1));
  }

  // 이 메모를 [[...]] 로 가리키는 다른 메모들
  backlinks(target) {
    const keys = new Set();
    if (target.kind === 'daily') keys.add(target.date);
    else {
      if (target.title) keys.add(target.title.trim().toLowerCase());
      if (target.id) keys.add(target.id.toLowerCase());
    }
    return this._indexAll()
      .filter((e) => !(e.kind === target.kind && (e.kind === 'daily' ? e.date === target.date : e.id === target.id)))
      .filter((e) => e.links.some((l) => keys.has(l.toLowerCase())))
      .map((e) => ({ kind: e.kind, date: e.date, id: e.id, title: e.title }))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }

  // ================================================================ 첨부 이미지
  saveAttachment(buf, ext) {
    ext = String(ext || 'png').toLowerCase().replace('jpeg', 'jpg');
    if (!/^(png|jpg|gif|webp)$/.test(ext)) throw new Error('지원하지 않는 이미지 형식');
    const name = 'img' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex') + '.' + ext;
    this._writeAtomic(this._p('attachments', name), buf);
    return name;
  }

  attachmentPath(name) {
    if (!ASSET_RE.test(name)) return null;
    return this._p('attachments', name);
  }

  listAttachments() {
    const out = [];
    for (const name of fs.readdirSync(this._p('attachments'))) {
      if (!ASSET_RE.test(name)) continue;
      try {
        out.push({ name, size: fs.statSync(this._p('attachments', name)).size });
      } catch {}
    }
    return out;
  }

  removeAttachment(name) {
    const f = this.attachmentPath(name);
    if (f && fs.existsSync(f)) this._unlink(f);
  }

  // 이미지가 어디에 쓰이는지: { note, trash, history } (이름 모음).
  // 글 안에 이름이 보이기만 하면 쓰는 것으로 친다. 읽지 못한 파일이 있으면 오류를 낸다 (모르는 채로 지우지 않게)
  imageRefs() {
    const refs = { note: new Set(imageNames(this.extraRefs && this.extraRefs())), trash: new Set(), history: new Set() };
    const add = (set, dir, skip) => {
      for (const f of fs.readdirSync(dir)) {
        if (skip && skip(f)) continue;
        const p = path.join(dir, f);
        let text;
        try {
          if (!fs.statSync(p).isFile()) continue;
          text = fs.readFileSync(p, 'utf8');
        } catch (e) {
          if (e.code === 'ENOENT') continue; // 그 사이 지워짐
          throw e;
        }
        for (const n of imageNames(text)) set.add(n);
      }
    };
    add(refs.note, this._p('daily'));
    add(refs.note, this._p('pinned'));
    add(refs.note, this.dir, (f) => !/\.json/.test(f)); // todos.json, recurring.json, *.broken-*
    add(refs.trash, this._p('.trash'));
    for (const d of fs.readdirSync(this._p('.history'))) {
      if (fs.statSync(this._p('.history', d)).isDirectory()) add(refs.history, this._p('.history', d));
    }
    return refs;
  }

  // ================================================================ 버전 기록
  _histKey(rel) {
    return rel.replace(/[/.]/g, '_');
  }

  // 덮어쓰기 전에 이전 내용을 보관. force 면 간격과 상관없이 저장
  _snapshot(rel, content, force = false, format) {
    if (!content || isBlank(content, format || (rel.endsWith('.md') ? 'md' : 'html'))) return;
    const dir = this._p('.history', this._histKey(rel));
    fs.mkdirSync(dir, { recursive: true });
    const files = fs.readdirSync(dir).filter((f) => /^\d+\./.test(f)).sort();
    const last = files[files.length - 1];
    if (!force && last && Date.now() - parseInt(last, 10) < HISTORY_GAP) return;
    if (last && fs.readFileSync(path.join(dir, last), 'utf8') === content) return;
    const ext = format || (rel.endsWith('.md') ? 'md' : 'html');
    fs.writeFileSync(path.join(dir, `${Date.now()}.${ext}`), content);
    for (const old of files.slice(0, Math.max(0, files.length + 1 - HISTORY_MAX))) fs.unlinkSync(path.join(dir, old));
  }

  // 동기화가 파일을 덮어쓰기 직전에 부르는 훅
  snapshotFile(rel) {
    const f = this._abs(rel);
    if (!fs.existsSync(f)) return;
    if (rel.startsWith('pinned/')) {
      const n = this.readPinned(path.basename(rel, '.json'));
      if (n) this._snapshot(rel, n.content, true, n.format);
    } else if (rel.startsWith('daily/')) {
      this._snapshot(rel, fs.readFileSync(f, 'utf8'), true);
    }
  }

  // 동기화 충돌에서 밀려난 다른 기기의 내용을 기록에 남긴다 (파일 내용 그대로 받음)
  keepVersion(rel, text) {
    try {
      if (rel.startsWith('pinned/')) {
        const n = JSON.parse(text);
        if (n && typeof n.content === 'string') this._snapshot(rel, n.content, true, n.format);
      } else if (rel.startsWith('daily/')) {
        this._snapshot(rel, text, true);
      }
    } catch {}
  }

  // 날짜 메모는 형식(.md/.html)이 바뀌어도 같은 기록으로 묶는다
  _histRels(kind, key) {
    if (kind === 'daily') return [`daily/${key}.html`, `daily/${key}.md`];
    return [`pinned/${key}.json`];
  }

  listHistory(kind, key) {
    const out = [];
    for (const rel of this._histRels(kind, key)) {
      const dir = this._p('.history', this._histKey(rel));
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) {
        const m = f.match(/^(\d+)\.(md|html)$/);
        if (!m) continue;
        const content = fs.readFileSync(path.join(dir, f), 'utf8');
        const text = m[2] === 'md' ? mdToText(content) : htmlToText(content);
        out.push({ id: `${this._histKey(rel)}/${f}`, ts: Number(m[1]), format: m[2], preview: text.slice(0, 120), length: text.length });
      }
    }
    return out.sort((a, b) => b.ts - a.ts);
  }

  readHistory(id) {
    if (!/^[a-zA-Z0-9_-]+\/\d+\.(md|html)$/.test(id)) throw new Error('잘못된 기록');
    const f = this._p('.history', ...id.split('/'));
    return { content: fs.readFileSync(f, 'utf8'), format: id.endsWith('.md') ? 'md' : 'html' };
  }

  // ================================================================ 휴지통
  _trashIndex() {
    try {
      return JSON.parse(fs.readFileSync(this._p('.trash', 'index.json'), 'utf8'));
    } catch {
      return [];
    }
  }
  _saveTrashIndex(list) {
    this._writeAtomic(this._p('.trash', 'index.json'), JSON.stringify(list, null, 2));
  }

  _toTrash(rel, raw, title) {
    if (!raw) return;
    const list = this._trashIndex();
    // 같은 메모를 10분 안에 또 지우면(지웠다 썼다 반복) 하나만 남긴다
    const recent = list.find((t) => t.rel === rel && Date.now() - t.deletedAt < HISTORY_GAP);
    const id = recent ? recent.id : 't' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
    fs.writeFileSync(this._p('.trash', id), raw);
    const preview = rel.startsWith('pinned/') ? safePinnedText(raw) : rel.endsWith('.md') ? mdToText(raw) : htmlToText(raw);
    const entry = { id, rel, title, deletedAt: Date.now(), preview: preview.slice(0, 100) };
    this._saveTrashIndex([entry, ...list.filter((t) => t.id !== id)]);
  }

  // 동기화가 "다른 기기에서 삭제됨"으로 판단해 지우기 직전에 부르는 훅
  trashFile(rel) {
    const f = this._abs(rel);
    if (!fs.existsSync(f)) return;
    if (rel.startsWith('daily/') || rel.startsWith('pinned/')) {
      const raw = fs.readFileSync(f, 'utf8');
      let title = rel.slice(6, 16) + ' 메모';
      if (rel.startsWith('pinned/')) {
        try {
          title = dayTitle(JSON.parse(raw));
        } catch {}
      }
      this._toTrash(rel, raw, title + ' (다른 기기에서 삭제)');
    }
  }

  listTrash() {
    return this._trashIndex();
  }

  restoreTrash(id) {
    const list = this._trashIndex();
    const t = list.find((x) => x.id === id);
    if (!t) throw new Error('휴지통에 없는 항목');
    const raw = fs.readFileSync(this._p('.trash', id), 'utf8');
    let result;
    if (t.rel.startsWith('daily/')) {
      const date = t.rel.slice(6, 16);
      const format = t.rel.endsWith('.md') ? 'md' : 'html';
      const cur = this.readDaily(date);
      if (!cur.format) {
        this.writeDaily(date, raw, format);
      } else {
        // 그 날짜에 이미 새 메모가 있으면 뒤에 붙인다
        const sep = cur.format === 'md' ? '\n\n---\n*— 휴지통에서 복원 —*\n\n' : '<hr><div><i>— 휴지통에서 복원 —</i></div>';
        const add = cur.format === format ? raw : format === 'md' ? escapeHtml(raw).replace(/\n/g, '<br>') : htmlToText(raw);
        this.writeDaily(date, cur.content + sep + add, cur.format, { baseHash: cur.hash, base: cur.content, forceSnapshot: true });
      }
      result = { kind: 'daily', key: date };
    } else {
      const n = JSON.parse(raw);
      if (fs.existsSync(this._p('pinned', n.id + '.json'))) n.id = (dayOfId(n.id) ? `d${dayOfId(n.id)}-` : 'p') + Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
      this._writeAtomic(this._p('pinned', n.id + '.json'), JSON.stringify({ ...n, updated: Date.now() }, null, 2));
      result = { kind: 'pinned', key: n.id };
    }
    fs.unlinkSync(this._p('.trash', id));
    this._saveTrashIndex(list.filter((x) => x.id !== id));
    return result;
  }

  purgeTrash({ id, olderThanDays } = {}) {
    const list = this._trashIndex();
    const keep = [];
    for (const t of list) {
      const drop = id === '*' || t.id === id || (olderThanDays && Date.now() - t.deletedAt > olderThanDays * 86400000);
      if (drop) {
        try {
          fs.unlinkSync(this._p('.trash', t.id));
        } catch {}
      } else keep.push(t);
    }
    if (keep.length !== list.length) this._saveTrashIndex(keep);
  }
}

// 임시 파일에 다 쓴 다음 이름을 바꾼다 → 쓰는 도중 꺼져도 원래 파일이 남는다.
// 윈도우에서 백신·동기화 프로그램이 파일을 잡고 있으면 이름 바꾸기가 막힐 수 있어 그때는 바로 쓴다.
// flush: 디스크에 닿을 때까지 기다린다 (전원이 나가도 남는다). 잃어도 다시 만들 수 있는 것은 false 로 빠르게
function writeAtomic(file, data, { flush = true } = {}) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, data, { flush });
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    try {
      fs.writeFileSync(file, data, { flush });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}

// id 가 있는 목록 3-way 합치기: base(화면이 받아 간 것) → mine(화면에서 고친 것) / cur(지금 저장된 것)
function mergeById(base, mine, cur) {
  const has = (x) => x && x.id != null;
  const strip = ({ updated: _u, ...x }) => stableJson(x);
  const B = new Map(base.filter(has).map((x) => [x.id, x]));
  const C = new Map(cur.filter(has).map((x) => [x.id, x]));
  const M = new Set();
  const out = [];
  for (const m of mine) {
    if (!has(m) || M.has(m.id)) continue;
    M.add(m.id);
    const b = B.get(m.id);
    const c = C.get(m.id);
    const touched = !b || strip(b) !== strip(m);
    if (touched) out.push(m);
    else if (c) out.push(c); // 나는 안 고쳤다 → 저장소의 최신 것
    // 나는 안 고쳤고 저장소에는 없다 → 다른 곳에서 지운 것
  }
  // 저장소에만 있는 것: 받아 간 적이 없으면 새로 생긴 것(남김), 받아 갔으면 화면에서 지운 것
  for (const c of cur) if (has(c) && !M.has(c.id) && !B.has(c.id)) out.push(c);
  return out;
}

function safePinnedText(raw) {
  try {
    const n = JSON.parse(raw);
    const c = n.content ?? n.html ?? '';
    return n.format === 'md' ? mdToText(c) : htmlToText(c);
  } catch {
    return '';
  }
}

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function htmlToText(html) {
  return (html || '')
    .replace(/<(br|\/div|\/p|\/li|hr)[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function mdToText(md) {
  return (md || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[이미지]')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]\s+\[[ xX]\]|[-*+]|\d+\.)\s*/gm, '')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// 빈칸을 뺀 글자 수 (편집기 아래에 보이는 것과 같게)
const charCount = (content, format) => (format === 'md' ? mdToText(content) : htmlToText(content)).replace(/\[이미지\]|\s/g, '').length;

// 색인용 글자: 코드는 빼고, 링크 주소(#앵커 등)는 지운다
function indexText(content, format) {
  if (format === 'md') {
    return (content || '')
      .replace(/(```|~~~)[\s\S]*?\1/g, ' ')
      .replace(/`[^`\n]*`/g, ' ')
      .replace(/\]\([^)]*\)/g, '] ')
      .replace(/<[^>]+>/g, ' ');
  }
  return (content || '')
    .replace(/<(pre|code)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    // 줄 나눔: 여는 태그도 (편집기는 첫 줄을 그냥 글자로, 다음 줄부터 <div> 로 저장한다 — '#생활<div>우유' 가 한 태그가 되지 않게)
    .replace(/<\/?(div|p|li|h\d|blockquote|ul|ol)\b[^>]*>|<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

const TAG_RE = /(^|[^\p{L}\p{N}_&#/=?-])#([\p{L}_][\p{L}\p{N}_-]{0,40})/gu;
const LINK_RE = /\[\[([^\[\]\n|]{1,80})\]\]/g;

function extractRefs(content, format) {
  const text = indexText(content, format);
  const tags = new Map();
  const snippets = {};
  for (const m of text.matchAll(TAG_RE)) {
    const tag = m[2].replace(/[-_]+$/, '');
    const key = tag.toLowerCase();
    if (!tag || tags.has(key)) continue;
    tags.set(key, tag);
    const i = m.index + m[1].length;
    const line = text.slice(text.lastIndexOf('\n', i) + 1, (text.indexOf('\n', i) + 1 || text.length + 1) - 1);
    snippets[key] = line.replace(/\s+/g, ' ').trim().slice(0, 100);
  }
  const links = [...new Set([...text.matchAll(LINK_RE)].map((m) => m[1].trim()).filter(Boolean))];
  return { tags: [...tags.values()], links, snippets };
}

const imageNames = (text) => String(text || '').match(/[a-zA-Z0-9_-]+\.(?:png|jpe?g|gif|webp)/gi) || [];

function isBlank(content, format = 'html') {
  if (!content) return true;
  if (format === 'md') return content.trim().length === 0;
  if (/<(img|hr|li)\b/i.test(content)) return false;
  return htmlToText(content).length === 0;
}

module.exports = { Store, imageNames, writeAtomic, isBlank, htmlToText, mdToText, sha, extractRefs };
