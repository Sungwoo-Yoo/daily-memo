'use strict';
/* global compressImage, api, $, $$, ymd, parseYmd, addDays, todayStr, uid, dayId, dayOfId, popMenu, el, toast, sanitize, isImeKey, typing, escapeHtml, WEEK,
   relLabel, fmtTime, whyText, renderMd, htmlToMd, mdToRich, toggleMdTask */

// =====================================================================
// 상수
// =====================================================================
const FONTS = [
  { label: '기본 고딕', value: 'Pretendard, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif' },
  { label: '명조', value: '"Nanum Myeongjo", AppleMyungjo, Batang, "Noto Serif KR", serif' },
  { label: '맑은 고딕', value: '"Malgun Gothic", sans-serif' },
  { label: 'Apple SD 산돌고딕', value: '"Apple SD Gothic Neo", sans-serif' },
  { label: '나눔고딕', value: '"Nanum Gothic", "NanumGothic", sans-serif' },
  { label: '나눔손글씨 펜', value: '"Nanum Pen Script", "Nanum Pen", cursive' },
  { label: '고정폭 (코딩)', value: 'D2Coding, Consolas, Menlo, "Courier New", monospace' },
  { label: 'Arial', value: 'Arial, Helvetica, sans-serif' },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'Times New Roman', value: '"Times New Roman", Times, serif' },
];
const SIZES = [12, 13, 14, 15, 16, 18, 20, 24, 28, 32, 40];
const COLORS = ['auto', '#e5484d', '#f76b15', '#d29e00', '#30a46c', '#0090ff', '#8e4ec6', '#8b8d98'];
const HIGHLIGHT = 'rgba(255, 214, 0, 0.38)';
// execCommand 결과를 원하는 값으로 바꿔치기하기 위한 표시용 값
const SENTINEL_COLOR = 'rgb(1, 2, 3)';

// =====================================================================
// 상태
// =====================================================================
let settings;
let dailyDates = new Set();
let pinned = [];
let todos = [];
let current = { kind: 'daily', date: todayStr() };
// 열려 있는 메모: 형식과, 마지막으로 디스크에서 읽은/쓴 내용(병합 기준)
let note = { format: 'html', baseHash: null, base: '' };
let viewMonth = { y: new Date().getFullYear(), m: new Date().getMonth() };
let dirty = false;
let saveTimer = null;
let savedRange = null;
let pendingSize = null;
let composing = false;
let imeResume = null; // 한글 입력기 복구로 화면을 다시 불러왔을 때 이어갈 상태
let lastToday = todayStr();
const openTree = new Set();
// 추가 메모를 접어 둔 날짜 (이 기기에서만 기억한다)
let foldedDays = new Set();
try {
  foldedDays = new Set(JSON.parse(localStorage.getItem('foldedDays') || '[]'));
} catch {
  /* 못 읽으면 모두 펼친다 */
}
function foldDay(date, on) {
  if (foldedDays.has(date) === on) return;
  if (on) foldedDays.add(date);
  else foldedDays.delete(date);
  try {
    localStorage.setItem('foldedDays', JSON.stringify([...foldedDays]));
  } catch {
    /* 저장 못 해도 지금 화면에서는 접힌다 */
  }
}

// 날짜 아래에 더한 메모(sub)와 그냥 자주 보는 메모는 한 목록(pinned)에 있다
const noteDate = (c) => (c.kind === 'daily' ? c.date : dayOfId(c.id));
const subNotes = (date) => pinned.filter((p) => dayOfId(p.id) === date);
const noteDays = () => new Set([...dailyDates, ...pinned.map((p) => dayOfId(p.id)).filter(Boolean)]);
const dayLabel = (date) => {
  const d = parseYmd(date);
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()} (${WEEK[d.getDay()]})`;
};

const editor = $('#editor');
const navKey = { role: 'button', tabindex: 0 };
const mdSrc = $('#md-src');
const mdPreview = $('#md-preview');
const isMd = () => note.format === 'md';

// 할 일은 화면에서 통째로 저장하므로, 마지막으로 받은 목록(todosBase)을 함께 보내 저장 쪽에서
// 그 사이 다른 기기가 바꾼 것과 합치게 한다
let todosBase = [];
let todosRev = 0;
let todosPending = 0;
function setTodos(list) {
  todos = list;
  todosBase = structuredClone(list);
}
// 읽어 온 목록은 그 사이 내가 고치지 않았을 때만 쓴다 (고쳤으면 저장이 끝날 때 합쳐진 목록이 온다)
async function pullTodos(read) {
  const rev = todosRev;
  const list = await read;
  if (rev === todosRev && !todosPending) setTodos(list);
}

// =====================================================================
// 테마
// =====================================================================
const mql = window.matchMedia('(prefers-color-scheme: dark)');
function effectiveTheme() {
  return settings.theme === 'system' ? (mql.matches ? 'dark' : 'light') : settings.theme;
}
function applyTheme() {
  const t = effectiveTheme();
  document.documentElement.dataset.theme = t;
  localStorage.setItem('theme', settings.theme); // 다음에 켤 때 첫 화면부터 이 밝기로 (mobile/src/first-theme.js)
  if (api.win) api.win.theme(t); // 창 단추 색도 같이
  $('#btn-theme').replaceChildren(icon(t === 'dark' ? 'sun' : 'moon'));
  $('#btn-theme').title = t === 'dark' ? '밝은 화면으로' : '어두운 화면으로';
  $('#btn-theme').setAttribute('aria-label', $('#btn-theme').title);
}
mql.addEventListener('change', () => settings && applyTheme());

function applyEditorDefaults() {
  for (const n of [editor, mdSrc, mdPreview]) {
    n.style.fontFamily = settings.fontFamily;
    n.style.fontSize = settings.fontSize + 'px';
    n.style.color = settings.textColor || '';
  }
}

// =====================================================================
// 편집기 (서식 / 마크다운)
// =====================================================================
function getContent() {
  return isMd() ? mdSrc.value : fromView(editor.innerHTML);
}

function setContent(content, format) {
  note.format = format;
  const md = format === 'md';
  editor.hidden = md;
  $('#md-wrap').hidden = !md;
  document.body.classList.toggle('mode-md', md);
  if (md) {
    mdSrc.value = content || '';
    renderPreview();
    applyMdView();
  } else {
    editor.innerHTML = sanitize(content);
  }
  $('#btn-format').textContent = md ? '마크다운' : '서식';
  $('#btn-format').classList.toggle('md', md);
  updateCount();
}

function isEditorBlank() {
  if (isMd()) return mdSrc.value.trim() === '';
  return editor.textContent.trim() === '' && !editor.querySelector('hr,img,li');
}

function focusEditor() {
  if (softKeys() && !typing()) return; // 내려가 있는 자판을 올리지 않는다
  if (isMd()) {
    if (settings.mdView !== 'preview') mdSrc.focus();
  } else editor.focus();
}

// 켤 때 · 잠금을 풀 때: 바로 쓸 수 있게 커서를 둔다
function focusOnOpen() {
  if (!softKeys()) focusEditor();
}

let previewTimer;
function renderPreview() {
  mdPreview.innerHTML = renderMd(mdSrc.value);
  decorateRefs(mdPreview); // [[링크]] · #태그 를 누를 수 있게
}
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(renderPreview, 120);
}

function applyMdView() {
  const v = settings.mdView || 'split';
  $('#md-wrap').dataset.view = v;
  for (const b of $$('#md-view button')) b.classList.toggle('on', b.dataset.v === v);
}

async function setMdView(v) {
  settings = await api.settings.set({ mdView: v });
  applyMdView();
  if (v !== 'edit') renderPreview();
}

// 마크다운 편집 화면에는 사진이 글자로만 있다 → 어디서 보이는지 알려 준다
function hintPhoto() {
  if (mdPreview.getClientRects().length) return; // 나란히 보는 중
  toast('사진은 "보기"에서 보여요', { action: '보기', onAction: () => setMdView('preview') });
}

// =====================================================================
// 달력
// =====================================================================
async function renderCalendar() {
  const { y, m } = viewMonth;
  $('#cal-title').textContent = `${y}년 ${m + 1}월`;
  const first = new Date(y, m, 1);
  const start = new Date(y, m, 1 - first.getDay());
  const box = $('#cal-days');
  box.replaceChildren();
  const today = todayStr();
  const sel = noteDate(current);
  const days = noteDays();
  // 앞으로 할 일이 잡혀 있는 날 표시
  const todoDays = new Set(todos.filter((t) => !t.done && todoDate(t) > today).map(todoDate));
  const withNotes = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const s = ymd(d);
    const cls = ['day'];
    if (d.getMonth() !== m) cls.push('other');
    if (d.getDay() === 0) cls.push('sun');
    if (d.getDay() === 6) cls.push('sat');
    if (s === today) cls.push('today');
    if (s === sel) cls.push('selected');
    if (days.has(s)) {
      cls.push('has');
      withNotes.push(s);
    }
    if (todoDays.has(s)) cls.push('todo');
    box.append(el('button', { class: cls.join(' '), type: 'button', text: d.getDate(), 'data-date': s, title: s, 'aria-label': `${d.getMonth() + 1}월 ${d.getDate()}일${days.has(s) ? ', 메모 있음' : ''}`, 'aria-current': s === sel ? 'date' : null, onclick: () => openDaily(s), oncontextmenu: (e) => dayMenu(e, s) }));
  }
  // 마우스를 올리면 첫 줄 미리보기
  if (withNotes.length) {
    const prev = await api.daily.previews(withNotes);
    for (const [d, text] of Object.entries(prev)) {
      const b = box.querySelector(`[data-date="${d}"]`);
      if (b) b.title = [d, text, ...subNotes(d).map((p) => '· ' + p.title)].filter(Boolean).join('\n');
    }
  }
}

// =====================================================================
// 사이드바: 자주 보는 메모 / 날짜 트리 / 검색
// =====================================================================
function renderPinned() {
  const ul = $('#pinned-list');
  ul.replaceChildren();
  const list = pinned.filter((p) => !dayOfId(p.id));
  if (!list.length) {
    ul.append(el('li', { class: 'empty', text: '날짜와 상관없이 두고 볼 메모예요. + 를 눌러 만들어 보세요' }));
    return;
  }
  for (const p of list) {
    const active = current.kind === 'pinned' && current.id === p.id;
    ul.append(
      el('li', { class: 'nav-item' + (active ? ' active' : ''), ...navKey, 'aria-current': active ? 'page' : null, onclick: () => openPinned(p.id), oncontextmenu: (e) => noteMenu(e, p), title: p.title },
        icon('star', 'ico'),
        el('span', { class: 'label', text: p.title || '제목 없음' }),
        p.format === 'md' ? el('span', { class: 'sub', text: '마크다운' }) : null)
    );
  }
}

// 오른쪽 단추 메뉴 (휴대폰에서는 길게 누르기)
function dayMenu(e, date) {
  popMenu(e, [{ text: '이 날에 메모 추가', run: () => newPinned(date) }]);
}
function noteMenu(e, p) {
  const date = dayOfId(p.id);
  popMenu(e, [
    { text: '이름 바꾸기', run: () => renameNote(p.id) },
    ...(date ? [{ text: '이 날에 메모 추가', run: () => newPinned(date) }] : []),
    { text: '삭제', danger: true, run: () => deletePinned(p.id) },
  ]);
}

function renderTree() {
  const tree = $('#tree');
  if ($('#search').value.trim()) return; // 검색 중에는 검색 결과를 보여준다
  tree.replaceChildren();
  const dates = [...noteDays()].sort().reverse();
  const count = (list) => list.reduce((n, d) => n + dailyDates.has(d) + subNotes(d).length, 0);
  $('#daily-count').textContent = count(dates) || '';
  if (!dates.length) {
    tree.append(el('div', { class: 'empty', text: '메모를 적으면 날짜별로 여기에 모여요' }));
    return;
  }
  const groups = new Map();
  for (const d of dates) {
    const y = d.slice(0, 4);
    const m = d.slice(0, 7);
    if (!groups.has(y)) groups.set(y, new Map());
    const ym = groups.get(y);
    if (!ym.has(m)) ym.set(m, []);
    ym.get(m).push(d);
  }
  const sel = noteDate(current) || todayStr();
  for (const [y, months] of groups) {
    const total = count([...months.values()].flat());
    const yd = el('details', { open: openTree.has(y) || sel.startsWith(y) },
      el('summary', {}, `${y}년`, el('span', { class: 'n', text: total })));
    yd.addEventListener('toggle', () => (yd.open ? openTree.add(y) : openTree.delete(y)));
    for (const [m, days] of months) {
      const md = el('details', { class: 'month', open: openTree.has(m) || sel.startsWith(m) },
        el('summary', {}, `${Number(m.slice(5))}월`, el('span', { class: 'n', text: count(days) })));
      md.addEventListener('toggle', () => (md.open ? openTree.add(m) : openTree.delete(m)));
      for (const d of days) {
        const dt = parseYmd(d);
        const active = current.kind === 'daily' && current.date === d;
        const subs = subNotes(d);
        const folded = foldedDays.has(d);
        md.append(
          el('div', { class: 'nav-item' + (active ? ' active' : ''), ...navKey, 'aria-current': active ? 'date' : null, onclick: () => openDaily(d), oncontextmenu: (e) => dayMenu(e, d) },
            subs.length ? el('button', { type: 'button', class: 'fold', 'data-fold': d, 'aria-expanded': String(!folded), 'aria-label': '추가한 메모', title: folded ? '펼치기' : '접기', onclick: (e) => {
              e.stopPropagation(); // 날짜 메모는 열지 않는다
              foldDay(d, !folded);
              renderTree();
              $(`#tree [data-fold="${d}"]`).focus({ preventScroll: true });
            } }) : null,
            el('span', { class: 'label', text: `${dt.getDate()}일 (${WEEK[dt.getDay()]})` }),
            el('span', { class: 'sub', text: [folded && subs.length ? `+${subs.length}` : '', d === todayStr() ? '오늘' : ''].filter(Boolean).join(' ') }))
        );
        for (const p of folded ? [] : subs) {
          const on = current.kind === 'pinned' && current.id === p.id;
          md.append(
            el('div', { class: 'nav-item sub-note' + (on ? ' active' : ''), ...navKey, 'aria-current': on ? 'page' : null, title: p.title, onclick: () => openPinned(p.id), oncontextmenu: (e) => noteMenu(e, p) },
              el('span', { class: 'label', text: p.title || '제목 없음' }))
          );
        }
      }
      yd.append(md);
    }
    tree.append(yd);
  }
}

let searchTimer;
async function runSearch() {
  const q = $('#search').value.trim();
  if (!q) return renderTree();
  const tree = $('#tree');
  if (/^#[^\s#]+$/.test(q)) {
    // #태그 검색: 태그가 붙은 메모 모아보기
    const list = await api.index.tag(q.slice(1));
    if ($('#search').value.trim() !== q) return;
    tree.replaceChildren();
    for (const x of list) {
      if (x.kind === 'pinned') {
        tree.append(el('div', { class: 'nav-item result', ...navKey, onclick: () => openPinned(x.id) },
          el('span', { class: 'label', text: (x.date ? dayLabel(x.date) + ' ' : '★ ') + (x.title || '제목 없음') }), el('span', { class: 'snippet', text: x.snippet })));
      } else {
        const dt = parseYmd(x.date);
        tree.append(el('div', { class: 'nav-item result', ...navKey, onclick: () => openDaily(x.date) },
          el('span', { class: 'label', text: `${dt.getFullYear()}. ${dt.getMonth() + 1}. ${dt.getDate()} (${WEEK[dt.getDay()]})` }),
          el('span', { class: 'snippet', text: x.snippet })));
      }
    }
    if (!tree.children.length) tree.append(el('div', { class: 'empty', text: `${q} 태그가 붙은 메모가 없어요` }));
    return;
  }
  const results = await api.daily.search(q);
  if ($('#search').value.trim() !== q) return; // 그 사이 검색어가 바뀜
  tree.replaceChildren();
  for (const r of results) {
    const name = r.id ? r.title || '제목 없음' : '';
    tree.append(
      el('div', { class: 'nav-item result', ...navKey, onclick: () => (r.id ? openPinned(r.id) : openDaily(r.date)) },
        el('span', { class: 'label', text: r.date ? `${dayLabel(r.date)} ${name}`.trim() : '★ ' + name }),
        el('span', { class: 'snippet', text: r.snippet }))
    );
  }
  if (!tree.children.length) tree.append(el('div', { class: 'empty', text: `"${q}" 이(가) 들어 있는 메모가 없어요` }));
}

function renderSide() {
  renderCalendar();
  renderPinned();
  renderTree();
  renderTags();
}

// =====================================================================
// 메모 열기 / 저장
// =====================================================================
// 다른 메모로 옮기기 전에 지금 것을 저장한다. 저장이 안 되면 말없이 버리지 않고 물어본다
async function leaveNote() {
  await flush({ force: true });
  if (!dirty) return true;
  return ask({
    title: '방금 쓴 내용을 저장하지 못했어요',
    text: '디스크가 가득 찼거나 저장 폴더를 쓸 수 없을 때 생겨요. 이대로 옮기면 저장 안 된 내용이 사라져요.',
    ok: '버리고 옮기기',
    cancel: '여기 머물기',
    danger: true,
  });
}
// 메모 열기: 저장 → 읽기 → 화면 바꾸기. 빠르게 여러 번 누르면 마지막에 고른 것만 연다
let openSeq = 0;
let opening = null; // 여는 중인 메모 (화면은 아직 이전 메모)
async function openNote(target, read, show) {
  const seq = ++openSeq;
  opening = target;
  try {
    let r;
    let drop = false;
    do {
      if (!drop) {
        const wasSaved = await leaveNote();
        if (!wasSaved || seq !== openSeq) return;
        drop = dirty; // 저장이 안 돼도 옮기기로 했다
      }
      r = await read();
      if (seq !== openSeq) return;
    } while (dirty && !drop); // 읽는 동안 더 쳤으면 저장부터 다시
    if (!r) return;
    current = target;
    show(r);
  } finally {
    if (seq === openSeq) opening = null;
  }
}
const navDate = () => noteDate(opening || current);
const shiftDay = (n) => navDate() && openDaily(addDays(navDate(), n));

const dayKicker = (date) => `${date.slice(0, 4)}년, ${relLabel(date)}`;
function openDaily(date, { keepScroll = false } = {}) {
  const read = async () => {
    const todosRead = pullTodos(api.todos.ensure(date)); // 그 날의 반복 할 일이 들어간 목록
    const r = await api.daily.read(date);
    await todosRead;
    return r;
  };
  return openNote({ kind: 'daily', date }, read, (r) => {
    const d = parseYmd(date);
    viewMonth = { y: d.getFullYear(), m: d.getMonth() };
    $('#note-kicker').textContent = dayKicker(date);
    $('#note-title').textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEK[d.getDay()]}요일`;
    $('#note-title').hidden = false;
    $('#pinned-title').hidden = true;
    $('#btn-delete-pinned').hidden = true;
    $('.day-nav').hidden = false;
    editor.dataset.placeholder = date === todayStr() ? '오늘 있었던 일, 떠오른 생각을 적어보세요. 쓰는 대로 저장돼요.' : '이 날의 메모를 적어보세요…';
    note = { format: r.format || settings.defaultFormat, baseHash: r.hash, base: r.content };
    // 비어 있는 오늘(이후) 메모에는 양식을 보여준다. 손대지 않으면 저장되지 않는다
    afterOpen(r.content || templateFor(date, note.format), keepScroll);
  });
}

function openPinned(id, { keepScroll = false } = {}) {
  const date = dayOfId(id);
  const read = async () => {
    if (date) await pullTodos(api.todos.ensure(date));
    return api.pinned.read(id);
  };
  return openNote({ kind: 'pinned', id }, read, (n) => {
    if (date) {
      if (!keepScroll) foldDay(date, false); // 고른 메모가 목록에 보이게
      const d = parseYmd(date);
      viewMonth = { y: d.getFullYear(), m: d.getMonth() };
      $('#note-kicker').replaceChildren(el('button', { type: 'button', class: 'kicker-day', title: '이 날 메모로 가기', onclick: () => openDaily(date) },
        icon('left'), `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEK[d.getDay()]}요일`));
    } else $('#note-kicker').textContent = '자주 보는 메모';
    $('#note-title').hidden = true;
    const ti = $('#pinned-title');
    ti.hidden = false;
    ti.value = n.title || '';
    $('#btn-delete-pinned').hidden = false;
    $('.day-nav').hidden = true;
    editor.dataset.placeholder = '자유롭게 적어보세요…';
    note = { format: n.format, baseHash: n.hash, base: n.content, title: n.title || '' };
    afterOpen(n.content, keepScroll);
  });
}

function afterOpen(content, keepScroll) {
  const wrap = $('#editor-wrap');
  const top = wrap.scrollTop;
  setContent(content, note.format);
  dirty = false;
  savedRange = null;
  setSaveState('');
  renderSide();
  renderTodos();
  renderBacklinks();
  shareRender();
  wrap.scrollTop = keepScroll ? top : 0;
}

function reopenCurrent(opts) {
  return current.kind === 'daily' ? openDaily(current.date, opts) : openPinned(current.id, opts);
}

function setSaveState(s) {
  $('#save-state').textContent = s;
}

function updateCount() {
  const text = isMd() ? mdSrc.value : editor.innerText;
  const n = text.replace(/\s/g, '').length;
  $('#char-count').textContent = n ? `${n.toLocaleString()}자` : '';
}

// 웹 버전에서 구독이 끝났을 때: 웹은 서버에서 받은 것을 보여 주기만 하므로 고쳐도 남길 곳이 없다.
// 적게 두었다가 탭을 닫을 때 잃지 않게 보기만 할 수 있게 한다 (cloud-ui.js 가 상태에 맞춰 부른다)
let readOnly = false;
function setReadOnly(on) {
  if (readOnly === on) return;
  readOnly = on;
  document.body.classList.toggle('read-only', on);
  editor.contentEditable = String(!on);
  mdSrc.readOnly = on;
  $('#pinned-title').readOnly = on;
}
function readOnlyStop() {
  if (readOnly) toast('구독이 끝나 웹에서는 보기만 할 수 있어요');
  return readOnly;
}

function markDirty() {
  dirty = true;
  setSaveState('저장 중…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => flush(), 500);
}

const sameNote = (a, b) => a.kind === b.kind && (a.kind === 'daily' ? a.date === b.date : a.id === b.id);

// 저장. 한글 조합 중이면 확정될 때까지 미룬다 (force 면 바로 저장)
let flushing = null;
async function flush({ force = false, forceSnapshot = false } = {}) {
  clearTimeout(saveTimer);
  while (flushing) await flushing;
  if (!dirty) return;
  if (composing && !force) {
    saveTimer = setTimeout(() => flush(), 400);
    return;
  }
  dirty = false;
  const target = current;
  const content = isEditorBlank() ? '' : getContent();
  const format = note.format;
  const opts = { baseHash: note.baseHash, base: note.base, forceSnapshot };
  flushing = (async () => {
    try {
      let r;
      if (target.kind === 'daily') {
        r = await api.daily.write(target.date, content, format, opts);
        const has = r.content !== '';
        if (has !== dailyDates.has(target.date)) {
          if (has) dailyDates.add(target.date);
          else dailyDates.delete(target.date);
          renderCalendar();
          renderTree();
        }
      } else {
        const title = $('#pinned-title').value.trim() || '제목 없음';
        r = await api.pinned.write({ id: target.id, title, format, content }, { ...opts, baseTitle: note.title });
        if (sameNote(target, current)) {
          // 그 사이 다른 기기에서 제목을 바꿨다 (여기서는 글만 고침)
          const ti = $('#pinned-title');
          if (r.title !== title && (ti.value.trim() || '제목 없음') === title) ti.value = r.title;
          note.title = r.title;
        }
        const p = pinned.find((x) => x.id === target.id);
        if (p && (p.title !== r.title || p.format !== format)) {
          p.title = r.title;
          p.format = format;
          renderPinned();
          renderTree();
        }
      }
      // 같은 메모가 아직 열려 있을 때만 기준 갱신
      if (sameNote(target, current)) {
        if (r.merged && (dirty || composing)) {
          // 저장하는 사이 또 입력했다: 화면은 아직 합친 내용이 아니므로, 다음 저장 때
          // "이번에 보낸 내용"을 기준으로 다시 합치게 한다 (다른 기기의 변경을 지우지 않게)
          note.base = content;
          note.baseHash = 'merge-pending';
        } else {
          note.baseHash = r.hash;
          note.base = r.content;
          if (r.merged) {
            // 그 사이 다른 곳(동기화 등)에서 바뀐 내용과 합쳐졌다 → 커서를 지키며 화면에 반영
            liveApply(r.content);
            if (!cloudActive()) toast('다른 곳에서 바뀐 내용과 합쳤어요');
          }
        }
      }
      setSaveState(`저장됨 ${fmtTime(new Date())}`);
      scheduleRefs();
      shareSaved(target); // 링크로 공유 중이면 공유 페이지도 갱신
    } catch (e) {
      dirty = true;
      setSaveState('저장하지 못했어요. 다시 시도하는 중… (' + whyText(e) + ')');
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => flush(), 5000);
    }
  })();
  await flushing;
  flushing = null;
}

// date 를 주면 그 날짜 아래에, 없으면 자주 보는 메모에 만든다
async function newPinned(date) {
  if (readOnlyStop()) return;
  await flush({ force: true });
  const n = await api.pinned.write({ id: date ? dayId(date) : uid('p'), title: '새 메모', format: settings.defaultFormat, content: '' });
  pinned = await api.pinned.list();
  await renameNote(n.id);
}

// 메모를 열고 제목 칸에 커서를 둔다
async function renameNote(id) {
  if (readOnlyStop()) return;
  if (current.kind !== 'pinned' || current.id !== id) await openPinned(id);
  if (current.id !== id) return;
  const ti = $('#pinned-title');
  ti.focus();
  ti.select();
}

async function deletePinned(id) {
  if (readOnlyStop()) return;
  const p = pinned.find((x) => x.id === id);
  if (!(await ask({ title: `"${p ? p.title : '메모'}" 메모를 휴지통으로 옮길까요?`, text: '30일 동안 휴지통에서 복원할 수 있어요.' + (shareIsOn(id) ? ' 공유한 링크는 바로 닫혀요.' : ''), ok: '휴지통으로', danger: true }))) return;
  await flush({ force: true });
  await api.pinned.remove(id);
  shareDeleted(id);
  pinned = await api.pinned.list();
  toast('휴지통으로 옮겼어요');
  if (current.kind !== 'pinned' || current.id !== id) return renderSide();
  dirty = false;
  openDaily(dayOfId(id) || todayStr());
}

// 형식 바꾸기 (서식 ↔ 마크다운)
async function toggleFormat() {
  if (readOnlyStop()) return;
  const toMd = !isMd();
  const target = current;
  const msg = toMd
    ? { title: '마크다운 메모로 바꿀까요?', text: '# 제목, **굵게** 같은 기호로 꾸미는 방식이에요. 글꼴·색·크기는 태그로 남겨 둬요. 언제든 다시 바꿀 수 있어요.', ok: '마크다운으로' }
    : { title: '서식 메모로 바꿀까요?', text: '문서 프로그램처럼 단추로 꾸미는 방식이에요. 마크다운 기호는 서식으로 바뀌어요. 언제든 다시 바꿀 수 있어요.', ok: '서식으로' };
  if (!isEditorBlank() && !(await ask(msg))) return;
  if (!sameNote(target, current) || isMd() === toMd) return;
  await flush({ force: true });
  const blank = isEditorBlank();
  const converted = blank ? '' : toMd ? htmlToMd(fromView(editor.innerHTML)) : mdToRich(mdSrc.value);
  setContent(converted, toMd ? 'md' : 'html');
  if (!blank) {
    dirty = true;
    await flush({ force: true, forceSnapshot: true });
  }
  focusEditor();
}

// =====================================================================
// 서식 도구 (서식 메모 = execCommand / 마크다운 = 텍스트 삽입)
// =====================================================================
function buildToolbar() {
  const fontSel = $('#tb-font');
  fontSel.append(el('option', { value: '', text: '글꼴' }));
  for (const f of FONTS) fontSel.append(el('option', { value: f.value, text: f.label }));
  const sizeSel = $('#tb-size');
  sizeSel.append(el('option', { value: '', text: '크기' }));
  for (const s of SIZES) sizeSel.append(el('option', { value: s, text: s + 'px' }));

  fontSel.addEventListener('change', () => {
    if (!fontSel.value) return;
    if (isMd()) mdWrap(`<span style="font-family: ${fontSel.value.replace(/"/g, "'")}">`, '</span>');
    else exec('fontName', fontSel.value);
    fontSel.value = '';
  });
  sizeSel.addEventListener('change', () => {
    if (!sizeSel.value) return;
    const px = Number(sizeSel.value);
    if (isMd()) mdWrap(`<span style="font-size: ${px}px">`, '</span>');
    else {
      pendingSize = px;
      exec('fontSize', '7'); // fontSize 는 1~7 단계만 있어서 7 로 적용한 뒤 px 로 바꿔치기
    }
    sizeSel.value = '';
  });

  const sw = $('#tb-colors');
  for (const c of COLORS) {
    const b = el('button', { class: 'swatch' + (c === 'auto' ? ' auto' : ''), title: c === 'auto' ? '기본 글씨색' : c, type: 'button' });
    if (c !== 'auto') b.style.background = c;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => setColor(c));
    sw.append(b);
  }
  $('#tb-color').addEventListener('change', (e) => setColor(e.target.value));
  $('#tb-color').addEventListener('mousedown', saveSelection);

  for (const b of $$('#toolbar button[data-cmd]')) {
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => runCmd(b.dataset.cmd));
  }
  for (const b of $$('#md-view button')) {
    b.addEventListener('click', () => setMdView(b.dataset.v));
  }
  $('#img-file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) await insertImageFile(f);
  });
}

function runCmd(cmd) {
  if (readOnlyStop()) return;
  if (cmd === 'image') {
    saveSelection();
    return $('#img-file').click();
  }
  if (isMd()) return mdCmd(cmd);
  if (cmd === 'checklist') return toggleChecklist();
  if (cmd === 'hiliteColor') {
    const cur = document.queryCommandValue('backColor');
    return exec('hiliteColor', /255, 214, 0/.test(cur) ? 'transparent' : HIGHLIGHT);
  }
  exec(cmd);
}

function setColor(c) {
  if (isMd()) {
    if (c === 'auto') return mdStrip(/<span style="color: [^"]*">|<\/span>/g);
    return mdWrap(`<span style="color: ${c}">`, '</span>');
  }
  // '기본색'은 색 지정을 없애야 하므로 표시용 색을 칠한 뒤 color 속성을 지운다
  exec('foreColor', c === 'auto' ? SENTINEL_COLOR : c);
}

function saveSelection() {
  const sel = window.getSelection();
  if (sel.rangeCount && editor.contains(sel.anchorNode)) savedRange = sel.getRangeAt(0).cloneRange();
}

function restoreSelection() {
  editor.focus();
  // 그 사이 화면이 새로 그려졌으면(다른 기기에서 바뀜) 지금 커서 자리에 그대로 둔다
  if (savedRange && editor.contains(savedRange.startContainer)) {
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(savedRange);
  }
}

// 조합 중인 글자가 있으면 먼저 확정시킨다 (안 그러면 서식이 조합 중 글자를 깨뜨린다)
function commitComposition() {
  if (composing) {
    editor.blur();
    composing = false;
  }
}

// 크롬의 목록 명령은 줄을 감싸면서 커서를 줄 맨 앞으로 보내버리는 경우가 있다.
// 커서가 글자 안에 있었다면 "편집기 처음부터 몇 번째 글자"였는지 기억했다가 되돌린다.
// (빈 줄에 있을 때는 크롬이 알아서 제자리에 두므로 건드리지 않는다)
function textOffset(node, off) {
  const r = document.createRange();
  r.setStart(editor, 0);
  r.setEnd(node, off);
  return r.toString().length;
}
function pointAt(n) {
  const w = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let last = null;
  while (w.nextNode()) {
    const t = w.currentNode;
    if (n <= t.length) return [t, n];
    n -= t.length;
    last = t;
  }
  return last ? [last, last.length] : [editor, editor.childNodes.length];
}
function execKeepCaret(cmd) {
  const sel = window.getSelection();
  const r = sel.rangeCount ? sel.getRangeAt(0) : null;
  const inText = r && r.startContainer.nodeType === 3 && r.endContainer.nodeType === 3 && editor.contains(r.startContainer);
  const keep = inText ? [textOffset(r.startContainer, r.startOffset), textOffset(r.endContainer, r.endOffset)] : null;
  document.execCommand(cmd);
  if (keep) {
    const nr = document.createRange();
    nr.setStart(...pointAt(keep[0]));
    nr.setEnd(...pointAt(keep[1]));
    sel.removeAllRanges();
    sel.addRange(nr);
  }
}

function exec(cmd, value = null) {
  commitComposition();
  restoreSelection();
  document.execCommand('styleWithCSS', false, true);
  if (cmd === 'insertUnorderedList') makeList(false);
  else if (cmd === 'insertOrderedList') execKeepCaret(cmd);
  else document.execCommand(cmd, false, value);
  normalizeStyles();
  saveSelection();
  updateToolbarState();
  markDirty();
}

function normalizeStyles() {
  editor.querySelectorAll('[style]').forEach((n) => {
    if (n.style.fontSize === 'xxx-large' || n.style.fontSize === '-webkit-xxx-large') {
      n.style.fontSize = (pendingSize || settings.fontSize) + 'px';
    }
    if (n.style.color === SENTINEL_COLOR) n.style.removeProperty('color');
    if (n.tagName === 'SPAN' && !n.getAttribute('style')) n.removeAttribute('style');
  });
  editor.querySelectorAll('font[size="7"]').forEach((n) => {
    n.removeAttribute('size');
    n.style.fontSize = (pendingSize || settings.fontSize) + 'px';
  });
  // 체크된 항목에서 Enter 로 새 줄을 만들면 체크 상태가 복사되므로 빈 항목은 해제
  editor.querySelectorAll('ul.checklist > li[data-done="1"]').forEach((li) => {
    if (!li.textContent.trim() && !li.querySelector('img')) li.dataset.done = '0';
  });
  editor.querySelectorAll('ul.checklist > li:not([data-done])').forEach((li) => (li.dataset.done = '0'));
}

function selNode() {
  const sel = window.getSelection();
  const n = sel.anchorNode;
  return n && (n.nodeType === 1 ? n : n.parentElement);
}

function inChecklist() {
  const n = selNode();
  return !!(n && editor.contains(n) && n.closest('ul.checklist'));
}

function updateToolbarState() {
  if (isMd()) return;
  const chk = inChecklist();
  for (const cmd of ['bold', 'italic', 'underline', 'strikeThrough', 'insertUnorderedList', 'insertOrderedList']) {
    let on = false;
    try {
      on = document.queryCommandState(cmd);
    } catch {}
    $(`#toolbar button[data-cmd="${cmd}"]`).classList.toggle('on', on && !(cmd === 'insertUnorderedList' && chk));
  }
  $('#toolbar button[data-cmd="checklist"]').classList.toggle('on', chk);
}

// 서식 메모 안 체크리스트: <ul class="checklist"><li data-done="0|1">
// 글머리 목록(check: 체크 목록)으로. 크롬은 바로 위아래의 목록과 하나로 합치면서 체크 표시를 지워 버린다
// → 만드는 동안 체크 목록(체크 목록을 만들 때는 모든 목록) 앞뒤를 막아 둔다
function makeList(check) {
  const sel = window.getSelection();
  const had = new Set(editor.querySelectorAll('ul'));
  const bars = [];
  for (const ul of editor.querySelectorAll(check ? 'ul' : 'ul.checklist')) {
    if (sel.rangeCount && sel.getRangeAt(0).intersectsNode(ul)) continue;
    for (const where of ['before', 'after']) {
      const hr = document.createElement('hr');
      ul[where](hr);
      bars.push(hr);
    }
  }
  execKeepCaret('insertUnorderedList');
  for (const hr of bars) hr.remove();
  const n = selNode();
  // 빈 메모에서는 커서가 목록 바깥으로 잡힌다 → 새로 생긴 목록을 찾는다
  const ul = (n && n.closest('ul')) || [...editor.querySelectorAll('ul')].find((x) => !had.has(x));
  if (!check || !ul || !editor.contains(ul)) return;
  ul.classList.add('checklist');
  for (const li of ul.children) li.dataset.done = li.dataset.done || '0';
  const up = ul.previousSibling;
  if (up && up.nodeType === 1 && up.matches('ul.checklist')) {
    const r = sel.getRangeAt(0);
    const at = [r.startContainer, r.startOffset, r.endContainer, r.endOffset];
    up.append(...ul.children);
    ul.remove();
    sel.setBaseAndExtent(...at);
  }
}

function toggleChecklist() {
  commitComposition();
  restoreSelection();
  const n = selNode();
  const ul = n && editor.contains(n) ? n.closest('ul') : null;
  if (ul && ul.classList.contains('checklist')) {
    execKeepCaret('insertUnorderedList'); // 목록 해제
  } else if (ul) {
    ul.classList.add('checklist');
    for (const li of ul.children) li.dataset.done = li.dataset.done || '0';
  } else {
    makeList(true);
  }
  saveSelection();
  updateToolbarState();
  markDirty();
}

// ---------------------------------------------------------------- 마크다운 편집 도우미
// execCommand('insertText') 를 써야 실행 취소(Ctrl+Z)가 유지된다
function mdReplace(start, end, text, selStart, selEnd) {
  mdSrc.focus();
  mdSrc.setSelectionRange(start, end);
  document.execCommand('insertText', false, text);
  if (selStart != null) mdSrc.setSelectionRange(selStart, selEnd ?? selStart);
  onMdInput();
}

function mdWrap(before, after) {
  const { selectionStart: s, selectionEnd: e, value } = mdSrc;
  const inner = value.slice(s, e);
  // 이미 감싸져 있으면 벗긴다
  if (s >= before.length && value.slice(s - before.length, s) === before && value.slice(e, e + after.length) === after) {
    return mdReplace(s - before.length, e + after.length, inner, s - before.length, e - before.length);
  }
  mdReplace(s, e, before + inner + after, s + before.length, s + before.length + inner.length);
}

function mdStrip(re) {
  const { selectionStart: s, selectionEnd: e, value } = mdSrc;
  if (s === e) return;
  const out = value.slice(s, e).replace(re, '');
  mdReplace(s, e, out, s, s + out.length);
}

function mdLines(fn) {
  const { selectionStart: s, selectionEnd: e, value } = mdSrc;
  const ls = value.lastIndexOf('\n', s - 1) + 1;
  let le = value.indexOf('\n', e === s ? e : e - 1);
  if (le < 0) le = value.length;
  const out = fn(value.slice(ls, le).split('\n')).join('\n');
  mdReplace(ls, le, out, ls + out.length);
}

const LIST_RE = /^(\s*)([-*+] \[[ xX]\] |[-*+] |\d+[.)] )/;
function mdCmd(cmd) {
  switch (cmd) {
    case 'bold': return mdWrap('**', '**');
    case 'italic': return mdWrap('*', '*');
    case 'underline': return mdWrap('<u>', '</u>');
    case 'strikeThrough': return mdWrap('~~', '~~');
    case 'hiliteColor': return mdWrap('<mark>', '</mark>');
    case 'code': return mdWrap('`', '`');
    case 'link': {
      const { selectionStart: s, selectionEnd: e, value } = mdSrc;
      const t = value.slice(s, e) || '링크';
      return mdReplace(s, e, `[${t}](https://)`, s + t.length + 3, s + t.length + 11);
    }
    case 'heading':
      return mdLines((ls) => ls.map((l) => {
        const m = l.match(/^(#{1,3}) /);
        if (!m) return '# ' + l;
        return m[1].length >= 3 ? l.slice(4) : '#' + l;
      }));
    case 'checklist':
      return mdLines((ls) => ls.map((l) => (/^\s*[-*+] \[[ xX]\] /.test(l) ? l.replace(/^(\s*)[-*+] \[[ xX]\] /, '$1') : l.replace(LIST_RE, '$1').replace(/^(\s*)/, '$1- [ ] '))));
    case 'insertUnorderedList':
      return mdLines((ls) => ls.map((l) => (/^\s*[-*+] (?!\[)/.test(l) ? l.replace(/^(\s*)[-*+] /, '$1') : l.replace(LIST_RE, '$1').replace(/^(\s*)/, '$1- '))));
    case 'insertOrderedList':
      return mdLines((ls) => ls.map((l, i) => (/^\s*\d+[.)] /.test(l) ? l.replace(/^(\s*)\d+[.)] /, '$1') : l.replace(LIST_RE, '$1').replace(/^(\s*)/, `$1${i + 1}. `))));
    case 'insertHorizontalRule': {
      const { selectionStart: s } = mdSrc;
      return mdReplace(s, s, '\n\n---\n\n', s + 7);
    }
    case 'removeFormat':
      return mdStrip(/\*\*|~~|<\/?(u|mark)>|<span[^>]*>|<\/span>|`/g);
  }
}

function onMdInput() {
  updateCount();
  schedulePreview();
  markDirty();
}

// 마크다운 편집기 키 처리: 목록 자동 이어쓰기, Tab 들여쓰기
function onMdKeydown(e) {
  if (isImeKey(e)) return; // 한글 조합 중 Enter/Tab 은 건드리지 않는다
  if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const { selectionStart: s, selectionEnd: end, value } = mdSrc;
    if (s !== end) return;
    const ls = value.lastIndexOf('\n', s - 1) + 1;
    const line = value.slice(ls, s);
    const m = line.match(/^(\s*)([-*+] \[[ xX]\] |[-*+] |(\d+)([.)]) )(.*)$/);
    if (!m) return;
    e.preventDefault();
    const nl = value.indexOf('\n', s);
    const restOfLine = value.slice(s, nl < 0 ? value.length : nl);
    if (!m[5].trim() && !restOfLine.trim()) {
      // 빈 항목에서 Enter → 목록 끝내기
      return mdReplace(ls, s, m[1], ls + m[1].length);
    }
    let marker = m[2];
    if (m[3]) marker = `${Number(m[3]) + 1}${m[4]} `;
    else if (/\[[ xX]\]/.test(marker)) marker = marker.replace(/\[[ xX]\]/, '[ ]');
    const ins = '\n' + m[1] + marker;
    return mdReplace(s, s, ins, s + ins.length);
  }
  if (e.key === 'Tab') {
    e.preventDefault();
    const { selectionStart: s, selectionEnd: end } = mdSrc;
    if (s === end && !e.shiftKey) return mdReplace(s, s, '  ', s + 2);
    mdLines((ls) => ls.map((l) => (e.shiftKey ? l.replace(/^ {1,2}/, '') : '  ' + l)));
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
    if (e.code === 'KeyB') { e.preventDefault(); mdCmd('bold'); }
    if (e.code === 'KeyI') { e.preventDefault(); mdCmd('italic'); }
    if (e.code === 'KeyU') { e.preventDefault(); mdCmd('underline'); }
  }
}

// ---------------------------------------------------------------- 이미지
async function insertImageFile(file) {
  if (readOnlyStop()) return;
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return toast('PNG/JPG/GIF/WEBP 이미지만 넣을 수 있어요');
  if (file.size > 60 * 1024 * 1024) return toast('60MB 이하 이미지만 넣을 수 있어요');
  const target = current;
  let name;
  try {
    const { bytes, ext } = await compressImage(file);
    if (bytes.length > 20 * 1024 * 1024) return toast('줄여도 20MB가 넘는 이미지는 넣을 수 없어요');
    name = await api.saveAsset(bytes, ext);
  } catch (e) {
    console.error(e);
    return toast('이미지를 넣지 못했어요. 저장 공간이 남아 있는지 확인하고 다시 해 주세요.');
  }
  // 큰 사진을 줄이는 사이 다른 메모를 열었다 → 엉뚱한 메모에 넣지 않는다
  if (opening || !sameNote(target, current)) return toast('이미지를 넣는 사이 다른 메모를 열어서 넣지 않았어요. 그 메모에서 다시 넣어 주세요.');
  const url = 'memo://asset/' + name;
  if (isMd()) {
    const { selectionStart: s, selectionEnd: e } = mdSrc;
    const ins = `![](${url})\n`;
    mdReplace(s, e, ins, s + ins.length);
    hintPhoto();
  } else {
    restoreSelection();
    document.execCommand('insertImage', false, toView(url));
    saveSelection();
    updateCount();
    markDirty();
  }
}

function imageFromTransfer(dt) {
  if (!dt) return null;
  for (const it of dt.items || []) if (it.kind === 'file' && it.type.startsWith('image/')) return it.getAsFile();
  for (const f of dt.files || []) if (f.type.startsWith('image/')) return f;
  return null;
}

// =====================================================================
// 할 일 (날짜와 연결, 안 끝낸 일은 다음 날로)
// =====================================================================
const todoDate = (t) => t.date || ymd(new Date(t.created || Date.now()));
const viewDate = () => noteDate(current) || todayStr();
const doneDateOf = (t) => t.doneDate || (t.doneAt ? ymd(new Date(t.doneAt)) : todoDate(t));

// D 날짜에 보이는 할 일과 그날 기준 완료 여부
//  - 그 날 만든 할 일
//  - (넘기기 켜짐) 이전에 만들었는데 D 까지 안 끝낸 할 일 → "↪ 12/16" 표시
function todosFor(D) {
  const today = todayStr();
  const carry = settings.carryTodos;
  const out = [];
  for (const t of todos) {
    const td = todoDate(t);
    if (td === D) {
      out.push({ t, done: t.done && (!carry || doneDateOf(t) <= D || D > today), carried: false });
    } else if (carry && !t.ruleId && td < D && D <= today && (!t.done || doneDateOf(t) >= D)) {
      out.push({ t, done: t.done && doneDateOf(t) === D, carried: true, from: td });
    }
  }
  return out;
}

let todoEditing = false;
function renderTodos() {
  const D = viewDate();
  if (todoEditing) return; // 고치는 중에 다시 그리면 입력하던 글자가 사라진다 (끝나면 그린다)
  const ul = $('#todo-list');
  ul.replaceChildren();
  const list = todosFor(D).sort((a, b) => a.done - b.done || (a.t.time || '99').localeCompare(b.t.time || '99') || (a.t.created || 0) - (b.t.created || 0));
  for (const { t, done, carried, from } of list) {
    const txt = el('span', { class: 'txt', text: t.text, title: '눌러서 고치기', role: 'button', tabindex: 0 });
    if (t.time) txt.prepend(el('span', { class: 'time', text: t.time }));
    if (t.ruleId) txt.append(el('span', { class: 'rep', title: '반복 할 일' }, icon('repeat')));
    txt.addEventListener('click', () => editTodo(t, txt));
    txt.addEventListener('keydown', (e) => {
      if (e.target === txt && txt.contentEditable !== 'true' && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        editTodo(t, txt);
      }
    });
    const f = from ? parseYmd(from) : null;
    ul.append(
      el('li', { class: 'todo' + (done ? ' done' : '') + (carried ? ' carried' : '') },
        el('button', { class: 'box', type: 'button', title: done ? '완료 취소' : '완료', role: 'checkbox', 'aria-checked': String(done), 'aria-label': `${t.text} 완료`, onclick: () => toggleTodo(t.id, D, done) }, done ? icon('check') : null),
        txt,
        carried ? el('span', { class: 'from', text: `${f.getMonth() + 1}/${f.getDate()}부터`, title: `${from}에 만든 할 일이 넘어왔어요` }) : null,
        el('button', { class: 'x', type: 'button', title: '삭제', 'aria-label': `${t.text} 삭제`, onclick: () => removeTodo(t.id) }, icon('x')))
    );
  }
  const doneN = list.filter((x) => x.done).length;
  $('#todo-count').textContent = list.length ? `${doneN}/${list.length}` : '';
  const d = parseYmd(D);
  $('#todo-day').textContent = D === todayStr() ? '오늘' : `${d.getMonth() + 1}/${d.getDate()}`;
  $('#todo-clear').hidden = doneN === 0;
}

let todoChain = Promise.resolve();
let todoRetry = null;
function saveTodos() {
  renderTodos();
  renderCalendar();
  clearTimeout(todoRetry);
  const rev = ++todosRev;
  const mine = structuredClone(todos);
  todosPending++;
  todoChain = todoChain.then(async () => {
    try {
      const saved = await api.todos.set(mine, todosBase);
      todosPending--;
      if (rev !== todosRev) todosBase = mine; // 저장하는 사이 또 고쳤다 → 다음 저장이 이어서 합친다
      else {
        setTodos(saved || mine);
        renderTodos();
        renderCalendar();
      }
    } catch (e) {
      todosPending--;
      if (rev !== todosRev) return;
      toast('할 일을 저장하지 못했어요. 잠시 뒤 다시 시도할게요 (' + whyText(e) + ')');
      todoRetry = setTimeout(saveTodos, 5000);
    }
  });
  return todoChain;
}
function addTodo(input) {
  if (readOnlyStop()) return;
  const { time, text } = Recur.splitTime(input);
  if (!text) return;
  todos.push({ id: uid('t'), text, done: false, date: viewDate(), created: Date.now(), ...(time ? { time } : {}) });
  saveTodos();
}
function toggleTodo(id, D, wasDone) {
  if (readOnlyStop()) return;
  const t = todos.find((x) => x.id === id);
  if (!t) return;
  t.done = !wasDone;
  t.doneAt = t.done ? Date.now() : null;
  // 보고 있는 날짜에 끝낸 것으로 기록 (지난 날짜를 보며 체크하면 그 날 완료)
  t.doneDate = t.done ? (D > todayStr() ? todayStr() : D) : null;
  saveTodos();
}
// 할 일 지우기 (하나 또는 완료한 것 모두). 바로 지우고 "실행 취소"를 준다
function removeTodos(ids) {
  if (readOnlyStop()) return;
  const gone = todos.filter((x) => ids.includes(x.id)).map((t) => ({ ...t }));
  if (!gone.length) return;
  const rep = gone.filter((t) => t.ruleId);
  if (rep.length) skipRecur(rep, true); // 반복으로 생긴 것은 그 날 다시 생기지 않게
  todos = todos.filter((x) => !ids.includes(x.id));
  saveTodos();
  toast(gone.length > 1 ? `할 일 ${gone.length}개를 지웠어요` : '할 일을 지웠어요', {
    action: '실행 취소',
    onAction: () => {
      if (rep.length) skipRecur(rep, false);
      const have = new Set(todos.map((t) => t.id));
      todos.push(...gone.filter((t) => !have.has(t.id)));
      saveTodos();
    },
  });
}
const removeTodo = (id) => removeTodos([id]);

function editTodo(t, span) {
  if (todoEditing || readOnlyStop()) return;
  todoEditing = true;
  span.textContent = (t.time ? t.time + ' ' : '') + t.text; // 시간도 글자로 고칠 수 있게
  span.contentEditable = 'true';
  span.focus();
  const range = document.createRange();
  range.selectNodeContents(span);
  range.collapse(false); // 커서는 끝에 (전체 선택이면 첫 글자에 다 지워진다)
  document.getSelection().removeAllRanges();
  document.getSelection().addRange(range);
  const finish = (commit) => {
    if (!todoEditing) return;
    todoEditing = false;
    span.removeEventListener('keydown', onKey);
    span.removeEventListener('blur', onBlur);
    span.contentEditable = 'false';
    const raw = span.textContent.replace(/\s+/g, ' ').trim();
    const { time, text } = Recur.splitTime(raw);
    const v = text.slice(0, 120);
    const cur = todos.find((x) => x.id === t.id); // 고치는 사이 목록이 새로 왔을 수 있다
    if (commit && cur && v && (v !== cur.text || (time || null) !== (cur.time || null))) {
      cur.text = v;
      if (time) cur.time = time;
      else delete cur.time;
      saveTodos();
    } else renderTodos();
  };
  const onKey = (e) => {
    if (isImeKey(e)) return;
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  };
  const onBlur = () => finish(true);
  span.addEventListener('paste', (e) => {
    e.preventDefault();
    document.execCommand('insertText', false, e.clipboardData.getData('text/plain').replace(/\s+/g, ' '));
  });
  span.addEventListener('keydown', onKey);
  span.addEventListener('blur', onBlur);
}

// =====================================================================
// 빠른 메모 (전역 단축키 창에서 들어옴)
// =====================================================================
async function onQuickAdd({ date, html, md }) {
  if (current.kind === 'daily' && current.date === date) {
    // 열려 있는 메모에 직접 넣는다 → 편집 중인 내용과 충돌하지 않음
    if (isMd()) {
      const v = mdSrc.value;
      mdSrc.value = v + (v && !v.endsWith('\n') ? '\n' : '') + md;
      renderPreview();
    } else {
      editor.insertAdjacentHTML('beforeend', html);
    }
    updateCount();
    markDirty();
  } else {
    const r = await api.daily.append(date, { html, md });
    shareSaved({ kind: 'daily', date });
    if (r.content && !dailyDates.has(date)) {
      dailyDates.add(date);
      renderCalendar();
      renderTree();
    }
  }
  toast(date === todayStr() ? '빠른 메모를 오늘 메모에 추가했어요' : `빠른 메모를 ${date} 메모에 추가했어요`);
}

// =====================================================================
// 버전 기록 / 휴지통
// =====================================================================
let historySel = null;
function agoText(ts) {
  const d = Date.now() - ts;
  if (d < 3600e3) return `${Math.max(1, Math.round(d / 60e3))}분 전`;
  if (d < 86400e3) return `${Math.round(d / 3600e3)}시간 전`;
  return `${Math.round(d / 86400e3)}일 전`;
}

async function openHistory() {
  await flush({ force: true });
  const kind = current.kind;
  const key = kind === 'daily' ? current.date : current.id;
  const list = await api.history.list(kind, key);
  const ul = $('#history-list');
  ul.replaceChildren();
  historySel = null;
  $('#history-restore').disabled = true;
  $('#history-preview').innerHTML = '';
  $('#history-sub').textContent = kind === 'daily' ? current.date : $('#pinned-title').value;
  if (!list.length) ul.append(el('li', { class: 'empty', text: '아직 이전 버전이 없어요. 메모를 고치면 10분 간격으로 남겨 둬요' }));
  for (const h of list) {
    const d = new Date(h.ts);
    const li = el('li', { class: 'nav-item hist', ...navKey },
      el('span', { class: 'label', text: `${d.getMonth() + 1}/${d.getDate()} ${fmtTime(d)}` }),
      el('span', { class: 'sub', text: `${agoText(h.ts)}, ${h.length}자${h.format === 'md' ? ', 마크다운' : ''}` }));
    li.addEventListener('click', async () => {
      $$('#history-list .nav-item').forEach((x) => x.classList.remove('active'));
      li.classList.add('active');
      const v = await api.history.read(h.id);
      historySel = v;
      $('#history-preview').innerHTML = v.format === 'md' ? renderMd(v.content) : sanitize(v.content);
      $('#history-restore').disabled = false;
    });
    ul.append(li);
  }
  $('#history-dlg').showModal();
}

async function restoreHistory() {
  if (!historySel || readOnlyStop()) return;
  const v = historySel;
  if (!(await ask({ title: '이 버전으로 되돌릴까요?', text: '지금 내용도 버전 기록에 남아서 다시 돌아올 수 있어요.', ok: '되돌리기' }))) return;
  $('#history-dlg').close();
  let content = v.content;
  if (v.format !== note.format) content = note.format === 'md' ? htmlToMd(v.content) : mdToRich(v.content);
  setContent(content, note.format);
  dirty = true;
  await flush({ force: true, forceSnapshot: true });
  toast('이전 버전으로 복원했어요');
}

async function openTrash() {
  const list = await api.trash.list();
  const ul = $('#trash-list');
  ul.replaceChildren();
  if (!list.length) ul.append(el('li', { class: 'empty', text: '휴지통이 비어 있어요' }));
  for (const t of list) {
    const d = new Date(t.deletedAt);
    const left = Math.max(0, 30 - Math.floor((Date.now() - t.deletedAt) / 86400e3));
    ul.append(
      el('li', { class: 'trash-item' },
        el('div', { class: 'trash-main' },
          el('div', { class: 'trash-title', text: t.title }),
          el('div', { class: 'snippet', text: t.preview || '(내용 없음)' }),
          el('div', { class: 'muted small', text: `${d.getMonth() + 1}/${d.getDate()} ${fmtTime(d)}에 지움, ${left}일 뒤 자동 삭제` })),
        el('button', { class: 'ghost-btn', type: 'button', text: '복원', onclick: () => restoreTrash(t.id) }),
        el('button', {
          class: 'ghost-btn danger', type: 'button', text: '영구 삭제',
          onclick: async () => {
            if (readOnlyStop()) return;
            if (!(await ask({ title: `"${t.title}"을(를) 영구 삭제할까요?`, text: '되돌릴 수 없어요.', ok: '영구 삭제', danger: true }))) return;
            await api.trash.purge(t.id);
            openTrash();
          },
        }))
    );
  }
  $('#trash-empty').hidden = !list.length;
  if (!$('#trash-dlg').open) $('#trash-dlg').showModal();
}

async function restoreTrash(id) {
  if (readOnlyStop()) return;
  await flush({ force: true });
  const r = await api.trash.restore(id);
  $('#trash-dlg').close();
  dailyDates = new Set(await api.daily.list());
  pinned = await api.pinned.list();
  toast('복원했어요');
  if (r.kind === 'daily') openDaily(r.key);
  else openPinned(r.key);
}

// =====================================================================
// 내보내기
// =====================================================================
function noteTitle() {
  if (current.kind === 'pinned') return $('#pinned-title').value.trim() || '메모';
  const d = parseYmd(current.date);
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEK[d.getDay()]})`;
}

function exportFailed(e) {
  console.error(e);
  toast('내보내지 못했어요. 같은 파일이 다른 프로그램에서 열려 있으면 닫고, 저장 공간을 확인한 뒤 다시 해 주세요.');
  return { ok: false };
}

async function exportCurrent(kind) {
  await flush({ force: true });
  const html = fromView(isMd() ? renderMd(mdSrc.value) : editor.innerHTML);
  const markdown = isMd() ? mdSrc.value : htmlToMd(fromView(editor.innerHTML));
  const r = await api.exportNote({ title: noteTitle(), html, markdown, kind }).catch(exportFailed);
  if (r.ok) toast('내보냈어요');
}

async function exportAllNotes() {
  await flush({ force: true });
  const items = [];
  for (const date of await api.daily.list()) {
    const r = await api.daily.read(date);
    const d = parseYmd(date);
    const head = `# ${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEK[d.getDay()]})\n\n`;
    items.push({ kind: 'daily', title: date, markdown: head + (r.format === 'md' ? r.content : htmlToMd(r.content)) });
  }
  for (const p of await api.pinned.list()) {
    const n = await api.pinned.read(p.id);
    const day = dayOfId(p.id);
    items.push({ kind: day ? 'daily' : 'pinned', title: `${day ? day + ' ' : ''}${n.title || '메모'}`, markdown: `# ${n.title}\n\n` + (n.format === 'md' ? n.content : htmlToMd(n.content)) });
  }
  const r = await api.exportAll(items).catch(exportFailed);
  if (r.ok) toast(`${r.count}개 메모를 내보냈어요`);
}

// =====================================================================
// 동기화 상태
// =====================================================================
let syncState = { state: 'off' };
function renderSync() {
  const chip = $('#btn-sync');
  if (cloudActive()) {
    const c = cloudChip();
    chip.dataset.state = c.state;
    $('#sync-text').textContent = c.text;
    chip.title = c.title;
    return;
  }
  const s = settings.sync.enabled ? syncState : { state: 'off' };
  chip.dataset.state = s.state;
  const name = (settings.sync.type === 'webdav' ? 'WebDAV' : '클라우드 폴더') + (settings.sync.encryption.enabled ? ' (암호화)' : '');
  let text = '이 기기에 저장';
  let title = '이 기기에만 저장하고 있어요. 눌러서 다른 기기와 맞추기를 켤 수 있어요';
  if (s.state === 'syncing') {
    text = '동기화 중…';
    title = name + ' 동기화 중';
  } else if (s.state === 'ok') {
    text = `동기화됨 ${fmtTime(new Date(s.at))}`;
    title = `${name} · 올림 ${s.pushed} · 받음 ${s.pulled} · 삭제 ${s.deleted}${s.conflicts ? ' · 충돌 ' + s.conflicts : ''}\n클릭해서 지금 동기화`;
  } else if (s.state === 'error') {
    text = '동기화 오류';
    title = s.error ? whyText(s.error) : '알 수 없는 오류';
  } else if (settings.sync.enabled) {
    text = name;
    title = '클릭해서 지금 동기화';
  }
  $('#sync-text').textContent = text;
  chip.title = title;
}

// =====================================================================
// 설정 창
// =====================================================================
let draft;

// 구역 단추: 고른 구역만 보여 준다. 이 기기에서 쓸 게 하나도 없는 구역(휴대폰·웹)은 단추도 감춘다
function settingsTab(tab) {
  const sets = $$('#settings fieldset[data-tab]');
  for (const f of sets) f.classList.remove('off');
  const usable = new Set(sets.filter((f) => getComputedStyle(f).display !== 'none').map((f) => f.dataset.tab));
  if (!usable.has(tab)) tab = [...usable][0];
  settingsTab.now = tab;
  for (const f of sets) f.classList.toggle('off', f.dataset.tab !== tab);
  for (const b of $$('#set-tabs button')) {
    b.hidden = !usable.has(b.dataset.tab);
    b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    if (b.dataset.tab === tab) b.scrollIntoView({ inline: 'center', block: 'nearest' }); // 휴대폰: 옆으로 미는 줄의 끝에 잘려 있지 않게
  }
  $('#set-body').scrollTop = 0;
}
// 저장하지 못한 이유를 창 안에 보여 주고 그 칸으로 데려간다
function settingsFail(text, tab, focus) {
  const m = $('#set-msg');
  m.textContent = text;
  if (!text) return false;
  settingsTab(tab);
  if (focus && $(focus)) $(focus).focus();
  return false;
}
function fillFontSelect(sel, value) {
  sel.replaceChildren();
  for (const f of FONTS) sel.append(el('option', { value: f.value, text: f.label }));
  // 목록에 없는 값(기기마다 예비 글꼴 순서가 다른 때 등)은 긴 글꼴 목록 대신 이름으로 보여 준다
  if (!FONTS.some((f) => f.value === value)) {
    const first = String(value).split(',')[0].replace(/["']/g, '').trim();
    const same = FONTS.findIndex((f) => f.value.split(',')[0].replace(/["']/g, '').trim() === first);
    if (same >= 0) sel.options[same].value = value;
    else sel.append(el('option', { value, text: first || '사용자 글꼴' }));
  }
  sel.value = value;
}

function segSet(id, v) {
  for (const b of $$(`#${id} button`)) b.classList.toggle('on', b.dataset.v === v);
}

const prettyAcc = (a) => (a || '').replace('CommandOrControl', api.platform === 'darwin' ? '⌘' : 'Ctrl').replace(/\+/g, ' + ');

function renderSettingsForm() {
  segSet('set-theme', draft.theme);
  segSet('set-format', draft.defaultFormat);
  fillFontSelect($('#set-font'), draft.fontFamily);
  const ss = $('#set-size');
  ss.replaceChildren(...SIZES.map((s) => el('option', { value: s, text: s + 'px' })));
  ss.value = draft.fontSize;
  $('#set-color-auto').checked = !draft.textColor;
  $('#set-color').value = draft.textColor || (effectiveTheme() === 'dark' ? '#e8e6e1' : '#23211e');
  $('#set-color').disabled = !draft.textColor;
  $('#set-carry').checked = draft.carryTodos;
  $('#set-tray').checked = draft.closeToTray;
  $('#set-shortcut').value = prettyAcc(draft.quickShortcut);
  $('#set-shortcut').placeholder = '꺼짐 — 눌러서 단축키 입력';
  $('#set-datadir').textContent = draft.dataDir;
  $('#set-datadir').title = draft.dataDir;
  $('#set-sync-on').checked = draft.sync.enabled;
  $('#sync-opts').classList.toggle('disabled', !draft.sync.enabled);
  segSet('set-sync-type', draft.sync.type);
  $('#sync-folder-opts').hidden = draft.sync.type !== 'folder';
  $('#sync-webdav-opts').hidden = draft.sync.type !== 'webdav';
  $('#set-sync-folder').textContent = draft.sync.folder || '선택 안 됨';
  $('#set-sync-folder').title = draft.sync.folder || '';
  $('#set-dav-url').value = draft.sync.webdav.url;
  $('#set-dav-user').value = draft.sync.webdav.username;
  $('#set-dav-pass').value = draft.sync.webdav.password;
  $('#set-enc-on').checked = draft.sync.encryption.enabled;
  $('#enc-opts').hidden = !draft.sync.encryption.enabled;
  $('#set-enc-pass').value = draft.sync.encryption.passphrase;
  $('#set-sync-interval').value = String(draft.sync.intervalMin);
  renderExtraSettings(draft);
  renderCloudSummary();
}

async function openSettings(tab) {
  draft = JSON.parse(JSON.stringify(settings));
  resetExtraSettings();
  $('#sync-test-result').textContent = '';
  renderSettingsForm();
  const det = $('#detected');
  det.replaceChildren();
  settingsFail('');
  $('#settings').showModal();
  settingsTab(typeof tab === 'string' ? tab : settingsTab.now || 'look');
  const found = await api.sync.detect();
  if (found.length) {
    det.append(el('span', { class: 'hint', text: '찾은 폴더:' }));
    for (const f of found) {
      det.append(el('button', {
        type: 'button', class: 'ghost-btn', text: f.label, title: f.path,
        onclick: () => {
          readSettingsInputs();
          draft.sync.folder = f.path;
          renderSettingsForm();
        },
      }));
    }
  }
}

function readSettingsInputs() {
  draft.fontFamily = $('#set-font').value;
  draft.fontSize = Number($('#set-size').value);
  draft.textColor = $('#set-color-auto').checked ? '' : $('#set-color').value;
  draft.carryTodos = $('#set-carry').checked;
  draft.closeToTray = $('#set-tray').checked;
  draft.sync.webdav.url = $('#set-dav-url').value.trim();
  draft.sync.webdav.username = $('#set-dav-user').value.trim();
  draft.sync.webdav.password = $('#set-dav-pass').value;
  draft.sync.encryption.enabled = $('#set-enc-on').checked;
  draft.sync.encryption.passphrase = $('#set-enc-pass').value;
  draft.sync.intervalMin = Number($('#set-sync-interval').value);
  readExtraSettings(draft);
}

// 단축키 입력: 물리 키(e.code)로 읽어서 한글 자판이어도 제대로 기록된다
function shortcutFromEvent(e) {
  const mods = [];
  if (e.ctrlKey || e.metaKey) mods.push('CommandOrControl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  let key = null;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (/^F\d{1,2}$/.test(e.code)) key = e.code;
  else if (e.code === 'Space') key = 'Space';
  else if (e.code === 'Period') key = '.';
  else if (e.code === 'Comma') key = ',';
  else if (e.code === 'Slash') key = '/';
  if (!key) return null;
  if (!mods.length && !/^F\d/.test(key)) return null; // 수식키 없는 단축키는 막는다
  return [...mods, key].join('+');
}

function bindSettings() {
  bindExtraSettings(() => draft, renderSettingsForm);
  const seg = (id, fn) => $(id).addEventListener('click', (e) => {
    const v = e.target.dataset.v;
    if (!v) return;
    readSettingsInputs();
    fn(v);
    renderSettingsForm();
  });
  seg('#set-theme', (v) => (draft.theme = v));
  seg('#set-format', (v) => (draft.defaultFormat = v));
  seg('#set-sync-type', (v) => (draft.sync.type = v));
  $('#set-color-auto').addEventListener('change', (e) => ($('#set-color').disabled = e.target.checked));
  $('#set-sync-on').addEventListener('change', (e) => {
    draft.sync.enabled = e.target.checked;
    $('#sync-opts').classList.toggle('disabled', !draft.sync.enabled);
  });
  $('#set-enc-on').addEventListener('change', (e) => ($('#enc-opts').hidden = !e.target.checked));
  $('#set-shortcut').addEventListener('keydown', (e) => {
    if (e.key === 'Tab') return;
    e.preventDefault();
    if (e.key === 'Escape') return e.target.blur();
    if (e.key === 'Backspace' || e.key === 'Delete') {
      draft.quickShortcut = '';
      e.target.value = '';
      return;
    }
    const acc = shortcutFromEvent(e);
    if (acc) {
      draft.quickShortcut = acc;
      e.target.value = prettyAcc(acc);
    }
  });
  $('#set-shortcut-clear').addEventListener('click', () => {
    draft.quickShortcut = '';
    $('#set-shortcut').value = '';
  });
  $('#set-datadir-change').addEventListener('click', async () => {
    const p = await api.pickFolder('메모를 저장할 로컬 폴더 선택');
    if (p) {
      readSettingsInputs();
      draft.dataDir = p;
      renderSettingsForm();
    }
  });
  $('#set-datadir-open').addEventListener('click', () => api.openDataDir());
  $('#set-export-all').addEventListener('click', exportAllNotes);
  $('#set-sync-folder-pick').addEventListener('click', async () => {
    const p = await api.pickFolder('동기화할 클라우드 폴더 선택 (iCloud / Google Drive / Synology Drive 등)');
    if (p) {
      readSettingsInputs();
      draft.sync.folder = p;
      renderSettingsForm();
    }
  });
  $('#set-sync-test').addEventListener('click', async () => {
    readSettingsInputs();
    const out = $('#sync-test-result');
    out.textContent = '확인 중…';
    const r = await api.sync.test(draft.sync);
    out.textContent = r.ok ? `✓ 연결 성공 (원격 파일 ${r.files}개)` : `✕ ${r.error}`;
  });
  // 입력칸에서 Enter 를 눌러도 설정 창이 "취소"로 닫히지 않게 (한글 조합 확정 Enter 포함)
  $('#settings-form').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.preventDefault();
  });
  $('#set-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (b) settingsTab(b.dataset.tab);
  });
  $('#settings-form').addEventListener('submit', (e) => {
    if (!e.submitter || e.submitter.value !== 'save') return; // 취소는 그냥 닫힌다
    e.preventDefault();
    saveSettingsForm();
  });
}

let settingsSaving = false;
async function saveSettingsForm() {
  if (settingsSaving) return;
  settingsSaving = true;
  $('#settings-save').disabled = true;
  try {
    await trySaveSettings();
  } catch (e) {
    settingsFail('저장하지 못했어요: ' + whyText(e), settingsTab.now);
  } finally {
    settingsSaving = false;
    $('#settings-save').disabled = false;
  }
}

async function trySaveSettings() {
  settingsFail('');
  readSettingsInputs();
  const y = draft.sync;
  if (y.enabled && y.type === 'folder' && !y.folder) return settingsFail('동기화할 폴더를 골라 주세요.', 'sync', '#set-sync-folder-pick');
  if (y.enabled && y.type === 'webdav' && !y.webdav.url) return settingsFail('WebDAV 주소를 입력해 주세요.', 'sync', '#set-dav-url');
  if (y.enabled && y.encryption.enabled && !y.encryption.passphrase) return settingsFail('암호화 비밀번호를 입력해 주세요.', 'sync', '#set-enc-pass');
  if (!y.encryption.passphrase) y.encryption.enabled = false;
  if (draft.backup.enabled && !draft.backup.dir) return settingsFail('백업을 저장할 폴더를 골라 주세요.', 'store', '#set-bk-pick');
  const lockErr = checkLockSettings(draft);
  if (lockErr) return settingsFail(lockErr, 'app', '#set-lock-pin');

  const patch = { ...draft };
  const dirChanged = draft.dataDir !== settings.dataDir;
  if (dirChanged) {
    await flush({ force: true });
    patch.copyData = await ask({
      title: '지금 메모를 새 폴더로 복사할까요?',
      text: '복사하지 않으면 새 폴더에 있는 메모만 보여요. 지금 폴더의 메모는 어느 쪽을 골라도 지워지지 않아요.',
      ok: '복사하기',
      cancel: '복사 안 함',
    });
  }
  const r = await api.settings.set(patch);
  if (r.error) return settingsFail(r.error, 'store', '#set-datadir-change');
  const lockFail = await applyLockSettings(draft);
  if (lockFail) return settingsFail(lockFail, 'app', '#set-lock-pin');
  const { shortcutError } = r;
  settings = await api.settings.get();
  $('#settings').close('saved');
  applyTheme();
  applyEditorDefaults();
  applyMdView();
  renderSync();
  renderTodos();
  renderCalendar();
  if (dirChanged) await reloadAll();
  toast(shortcutError || '설정을 저장했어요');
}

// =====================================================================
// 데이터 새로고침 (동기화 후)
// =====================================================================
// 메모보다 늦게 도착한 이미지: 이미 깨진 그림으로 그려졌으므로 다시 읽게 한다
function refreshImages(names) {
  for (const img of document.images) {
    const src = img.getAttribute('src') || '';
    if (names.has(src.slice(src.lastIndexOf('/') + 1)) && !(img.complete && img.naturalWidth)) img.src = src;
  }
}

async function reloadAll(changedFiles) {
  if (changedFiles) {
    const pre = 'attachments/';
    const imgs = changedFiles.filter((f) => f.startsWith(pre)).map((f) => f.slice(pre.length));
    if (imgs.length) refreshImages(new Set(imgs));
    if (imgs.length === changedFiles.length) return;
  }
  dailyDates = new Set(await api.daily.list());
  pinned = await api.pinned.list();
  await pullTodos(api.todos.get());
  if (current.kind === 'pinned' && !pinned.some((p) => p.id === current.id)) {
    dirty = false;
    current = { kind: 'daily', date: noteDate(current) || todayStr() };
    return openDaily(current.date);
  }
  const mine = current.kind === 'daily' ? `daily/${current.date}.` : `pinned/${current.id}.json`;
  const affected = !changedFiles || changedFiles.some((f) => f.startsWith(mine));
  renderSide();
  renderTodos();
  if (!affected) return;
  if (composing) remotePending = true; // 한글 조합이 끝난 뒤 반영
  else if (dirty) flush(); // 저장하면서 합쳐지고 화면에 반영된다
  else await refreshCurrent();
}

// 다른 곳(클라우드·동기화)에서 바뀐 지금 메모를 커서를 지키며 다시 보여 준다
let remotePending = false;
async function refreshCurrent() {
  const target = current;
  const r = target.kind === 'daily' ? await api.daily.read(target.date) : await api.pinned.read(target.id);
  if (!r || !sameNote(target, current)) return;
  if (dirty || composing) {
    if (composing) remotePending = true;
    else flush();
    return;
  }
  const fmt = r.format || note.format;
  if (fmt !== note.format) return reopenCurrent({ keepScroll: true });
  if (target.kind === 'pinned') {
    const ti = $('#pinned-title');
    if (document.activeElement !== ti && ti.value !== (r.title || '')) ti.value = r.title || '';
    if (ti.value === (r.title || '')) note.title = r.title || '';
  }
  note.base = r.content;
  note.baseHash = r.hash;
  // 비어 있는 날(양식만 보이는 중)에 아무것도 안 왔으면 그대로 둔다
  if (!r.content && !dirty && isEditorBlank()) return;
  liveApply(r.content);
}
function afterCompose() {
  if (!remotePending) return;
  remotePending = false;
  setTimeout(() => {
    // 바로 다음 글자 조합이 시작됐으면(macOS) 그 조합이 끝난 뒤로 미룬다
    if (composing) return void (remotePending = true);
    if (dirty) flush();
    else refreshCurrent();
  }, 0);
}

// 바뀐 위치 앞뒤로 같은 부분을 보고 커서 위치를 옮긴다
function mapOffset(oldS, newS, p) {
  let a = 0;
  const max = Math.min(oldS.length, newS.length);
  while (a < max && oldS.charCodeAt(a) === newS.charCodeAt(a)) a++;
  let b = 0;
  while (b < max - a && oldS.charCodeAt(oldS.length - 1 - b) === newS.charCodeAt(newS.length - 1 - b)) b++;
  if (p <= a) return p;
  if (p >= oldS.length - b) return p + (newS.length - oldS.length);
  return newS.length - b;
}
function caretOffsets() {
  const sel = getSelection();
  if (!sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!editor.contains(r.startContainer) || !editor.contains(r.endContainer)) return null;
  const off = (node, o) => {
    const pre = document.createRange();
    pre.selectNodeContents(editor);
    pre.setEnd(node, o);
    return pre.toString().length;
  };
  return { start: off(r.startContainer, r.startOffset), end: off(r.endContainer, r.endOffset) };
}
function setCaretOffsets(start, end) {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  const find = (target) => {
    let n = 0;
    let node;
    while ((node = walker.nextNode())) {
      if (n + node.length >= target) return [node, target - n];
      n += node.length;
    }
    return null;
  };
  const s = find(start);
  walker.currentNode = editor;
  const e = find(end);
  const range = document.createRange();
  if (s) range.setStart(s[0], s[1]);
  else {
    range.selectNodeContents(editor);
    range.collapse(false);
  }
  if (e) range.setEnd(e[0], e[1]);
  else range.collapse(true);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}
function liveApply(content) {
  if (getContent() === content) return;
  const wrap = $('#editor-wrap');
  const top = wrap.scrollTop;
  if (isMd()) {
    const old = mdSrc.value;
    const focused = document.activeElement === mdSrc;
    const s = mdSrc.selectionStart;
    const e = mdSrc.selectionEnd;
    mdSrc.value = content || '';
    if (focused) mdSrc.setSelectionRange(mapOffset(old, mdSrc.value, s), mapOffset(old, mdSrc.value, e));
    renderPreview();
  } else {
    const focused = editor.contains(document.activeElement) || document.activeElement === editor;
    const caret = focused ? caretOffsets() : null;
    const oldText = editor.textContent;
    editor.innerHTML = sanitize(content);
    savedRange = null;
    if (caret) {
      const nt = editor.textContent;
      setCaretOffsets(mapOffset(oldText, nt, caret.start), mapOffset(oldText, nt, caret.end));
    }
  }
  wrap.scrollTop = top;
  updateCount();
}

// =====================================================================
// 이벤트 연결
// =====================================================================

// 한글을 치다가(마지막 글자가 아직 조합 중) 다른 곳을 클릭해 커서를 옮기면, 화면에서는 글자가 확정되지만
// macOS 입력기는 아직 조합 중인 줄로 알고 있어서 새 위치의 첫 글자가 겹치거나("오키" → "오오키")
// 자모가 흩어진다("안녕" → "아ㅕㅇ"). 클릭이 커서를 옮기기 직전에 입력칸에서 포커스를 잠깐 빼서
// 조합을 확실히 끝낸다 (포커스는 클릭이 새 위치에 다시 준다). 다른 운영체제에서도 해가 없어 똑같이 한다.
function bindImeClickReset() {
  let imeUsed = false;
  const editable = (n) => n && (n.isContentEditable || n.tagName === 'TEXTAREA' || (n.tagName === 'INPUT' && /^(text|search|)$/.test(n.type)));
  document.addEventListener('compositionstart', () => (imeUsed = true), true);
  document.addEventListener('compositionupdate', () => (imeUsed = true), true);
  document.addEventListener(
    'mousedown',
    (e) => {
      if (!imeUsed || e.button !== 0) return;
      const a = document.activeElement;
      if (!editable(a)) return;
      // 서식 단추처럼 커서를 옮기지 않는 곳은 그대로 (선택 영역을 유지해야 함)
      const t = e.target.closest && e.target.closest('[contenteditable="true"], textarea, input');
      if (!t || !editable(t)) return;
      imeUsed = false;
      a.blur();
    },
    true
  );
}

// macOS: 컴퓨터를 켠 뒤 처음으로 한글을 받은 프로그램은, 입력기와 화면 사이의 조합 상태가 어긋난 채로
// 굳어 버리는 경우가 있다 (크롬·VS Code 처럼 늘 켜 둔 앱에는 잘 안 보이고, 그 뒤에 켠 앱은 멀쩡하다).
// 이때는 첫 자모가 조합 없이 그냥 글자로 들어온다 ("ㅇ" → insertText). 그 뒤로는 커서를 옮길 때마다
// "안녕" → "아ㅕㅇ", "오키오키" → "오오키" 처럼 깨지고, 화면을 새로 불러오는 것 말고는 돌아오지 않는다
// (맥 실제 입력기로 시험: 포커스 빼기, 한/영 전환, 편집기 교체 모두 안 됨).
// 그래서 그 신호를 보면 저장하고 화면을 한 번 새로 불러온다. 메모·커서·스크롤은 그대로 이어간다.
const IME_RELOAD = 'dm-ime-reload';
const IME_RELOAD_N = 'dm-ime-reload-n';
const HANGUL_ONE = /^[\u3131-\u318E\uAC00-\uD7A3]$/;
function bindImeRecover() {
  if (api.platform !== 'darwin') return;
  let lastKey = -1e9;
  let recovering = false;
  const block = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  document.addEventListener('keydown', (e) => {
    lastKey = performance.now();
    if (recovering) block(e);
  }, true);
  document.addEventListener('beforeinput', (e) => {
    if (recovering) return block(e);
    if (e.inputType !== 'insertText' || e.isComposing || composing) return;
    if (!HANGUL_ONE.test(e.data || '')) return; // 한글 자모·글자 하나가 조합 없이 바로 들어옴
    if (performance.now() - lastKey > 300) return; // 키보드로 친 것만 (받아쓰기 등 제외)
    const n = Number(sessionStorage.getItem(IME_RELOAD_N) || 0);
    if (n >= 2) return; // 혹시 다른 입력기가 원래 이렇게 동작해도 계속 새로 고치지는 않는다
    block(e); // 이 글자는 깨진 채로 들어가므로 넣지 않는다
    recovering = true;
    sessionStorage.setItem(IME_RELOAD_N, String(n + 1));
    imeReload().then((ok) => ok === false && (recovering = false));
  }, true);
}

async function imeReload() {
  const st = { at: Date.now(), note: current, scroll: $('#editor-wrap').scrollTop, focus: null, caret: null };
  const a = document.activeElement;
  const sel = window.getSelection();
  if (a === editor && sel.rangeCount && editor.contains(sel.anchorNode)) {
    st.focus = 'editor';
    st.caret = textOffset(sel.anchorNode, sel.anchorOffset);
  } else if (a === mdSrc) {
    st.focus = 'md';
    st.caret = mdSrc.selectionStart;
  } else if (a && a.id && a !== document.body) st.focus = '#' + a.id;
  await flush({ force: true });
  // 저장하지 못했으면 (디스크가 가득 참 등) 새로 고치지 않는다. 화면에 있는 글이 사라진다
  if (dirty) {
    sessionStorage.setItem(IME_RELOAD_N, '0');
    return false;
  }
  sessionStorage.setItem(IME_RELOAD, JSON.stringify(st));
  location.reload();
}

// 새로 고침 직후: 직전 상태가 있으면 꺼내 둔다 (잠금 화면을 다시 띄우지 않기 위해 init 앞부분에서 읽는다)
function takeImeResume() {
  try {
    const st = JSON.parse(sessionStorage.getItem(IME_RELOAD) || 'null');
    sessionStorage.removeItem(IME_RELOAD);
    if (st && Date.now() - st.at < 20000) imeResume = st;
  } catch {
    imeResume = null;
  }
}

function restoreImeResume() {
  const st = imeResume;
  imeResume = null;
  $('#editor-wrap').scrollTop = st.scroll || 0;
  if (st.focus === 'editor' && !isMd()) {
    editor.focus();
    const r = document.createRange();
    r.setStart(...pointAt(st.caret || 0));
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  } else if (st.focus === 'md' && isMd()) {
    mdSrc.focus();
    mdSrc.setSelectionRange(st.caret || 0, st.caret || 0);
  } else if (st.focus && st.focus.startsWith('#') && $(st.focus)) $(st.focus).focus();
  else focusEditor();
  toast('한글 입력이 어긋나서 화면을 다시 불러왔어요. 방금 친 글자만 다시 입력해 주세요');
}

function bindEvents() {
  bindImeClickReset();
  bindImeRecover();

  // ----- 서식 편집기
  editor.addEventListener('compositionstart', () => (composing = true));
  editor.addEventListener('compositionend', () => {
    composing = false;
    afterCompose();
    // macOS 는 '오' 확정과 '키' 조합 시작이 한 번의 키 입력 안에서 이어진다.
    // 그 사이에 DOM 이나 선택 영역을 건드리면 확정된 글자가 한 번 더 들어가므로 다음 틈으로 미룬다.
    setTimeout(() => {
      if (composing) return;
      normalizeStyles();
      saveSelection();
    }, 0);
  });
  editor.addEventListener('input', (e) => {
    // 조합 중에 DOM 을 건드리면 자모가 분리되거나 글자가 사라질 수 있어 확정 후에 정리한다
    if (!e.isComposing && !composing && e.inputType !== 'insertCompositionText' && e.inputType !== 'insertFromComposition') normalizeStyles();
    updateCount();
    markDirty();
  });
  editor.addEventListener('blur', () => flush());
  editor.addEventListener('keyup', updateToolbarState);
  editor.addEventListener('mouseup', updateToolbarState);
  document.addEventListener('selectionchange', saveSelection);

  // 체크리스트: 왼쪽 네모를 누르면 체크
  editor.addEventListener('mousedown', (e) => {
    const li = e.target.closest && e.target.closest('ul.checklist > li');
    if (!li || !editor.contains(li)) return;
    const rect = li.getBoundingClientRect();
    if (e.clientX - rect.left > 0) return; // 네모는 li 왼쪽 바깥(패딩 영역)에 있다
    e.preventDefault();
    if (readOnlyStop()) return;
    li.dataset.done = li.dataset.done === '1' ? '0' : '1';
    markDirty();
  });

  // 붙여넣기: 이미지는 첨부로, 글자는 서식 없이 (다른 프로그램의 이상한 스타일이 섞이지 않게)
  editor.addEventListener('paste', (e) => {
    const img = imageFromTransfer(e.clipboardData);
    if (img) {
      e.preventDefault();
      saveSelection();
      return insertImageFile(img);
    }
    const text = e.clipboardData.getData('text/plain');
    if (!text) return;
    e.preventDefault();
    document.execCommand('insertText', false, text);
  });
  editor.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (a && (e.ctrlKey || e.metaKey)) window.open(a.href);
  });

  // ----- 마크다운 편집기
  mdSrc.addEventListener('compositionstart', () => (composing = true));
  mdSrc.addEventListener('compositionend', () => {
    composing = false;
    afterCompose();
  });
  mdSrc.addEventListener('input', onMdInput);
  mdSrc.addEventListener('keydown', onMdKeydown);
  mdSrc.addEventListener('blur', () => flush());
  mdSrc.addEventListener('paste', (e) => {
    const img = imageFromTransfer(e.clipboardData);
    if (img) {
      e.preventDefault();
      insertImageFile(img);
    }
  });
  // 미리보기의 체크박스 → 원문 반영
  mdPreview.addEventListener('click', (e) => {
    const c = e.target.closest('input[type=checkbox][data-task]');
    if (c) {
      if (readOnlyStop()) return e.preventDefault();
      mdSrc.value = toggleMdTask(mdSrc.value, Number(c.dataset.task), c.checked);
      onMdInput();
      renderPreview();
      return;
    }
    const a = e.target.closest('a');
    if (a) {
      e.preventDefault();
      if (/^https?:/.test(a.href)) window.open(a.href);
    }
  });
  // 나란히 보기: 스크롤 맞추기
  mdSrc.addEventListener('scroll', () => {
    if (settings.mdView !== 'split') return;
    const r = mdSrc.scrollTop / Math.max(1, mdSrc.scrollHeight - mdSrc.clientHeight);
    mdPreview.scrollTop = r * (mdPreview.scrollHeight - mdPreview.clientHeight);
  });

  // ----- 이미지 끌어놓기
  for (const target of [editor, mdSrc]) {
    target.addEventListener('dragover', (e) => {
      if ([...(e.dataTransfer.types || [])].includes('Files')) e.preventDefault();
    });
    target.addEventListener('drop', (e) => {
      const img = imageFromTransfer(e.dataTransfer);
      if (!img) return;
      e.preventDefault();
      if (target === editor) {
        const r = document.caretRangeFromPoint(e.clientX, e.clientY);
        if (r) savedRange = r;
      }
      insertImageFile(img);
    });
  }

  // ----- 제목/버튼
  $('#pinned-title').addEventListener('input', markDirty);
  $('#pinned-title').addEventListener('keydown', (e) => {
    if (isImeKey(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      focusEditor();
    }
  });
  $('#btn-today').addEventListener('click', () => openDaily(todayStr()));
  $('#cal-prev').addEventListener('click', () => shiftMonth(-1));
  $('#cal-next').addEventListener('click', () => shiftMonth(1));
  $('#cal-title').addEventListener('click', () => {
    const d = new Date();
    viewMonth = { y: d.getFullYear(), m: d.getMonth() };
    renderCalendar();
  });
  $('#btn-prev-day').addEventListener('click', () => shiftDay(-1));
  $('#btn-next-day').addEventListener('click', () => shiftDay(1));
  $('#btn-new-pinned').addEventListener('click', () => newPinned());
  $('#btn-add-note').addEventListener('click', () => newPinned(noteDate(current)));
  $('#btn-delete-pinned').addEventListener('click', () => current.kind === 'pinned' && deletePinned(current.id));
  $('#btn-format').addEventListener('click', toggleFormat);
  $('#btn-history').addEventListener('click', openHistory);
  $('#history-restore').addEventListener('click', restoreHistory);
  $('#btn-trash').addEventListener('click', openTrash);
  $('#trash-empty').addEventListener('click', async () => {
    if (readOnlyStop()) return;
    if (!(await ask({ title: '휴지통을 비울까요?', text: '안에 있는 메모가 모두 지워지고 되돌릴 수 없어요.', ok: '모두 지우기', danger: true }))) return;
    await api.trash.purge('*');
    openTrash();
  });
  for (const b of $$('dialog [data-close]')) b.addEventListener('click', () => b.closest('dialog').close());
  $('#btn-export').addEventListener('click', (e) => {
    e.stopPropagation();
    $('#export-menu').hidden = !$('#export-menu').hidden;
  });
  for (const b of $$('#export-menu button')) {
    b.addEventListener('click', () => {
      $('#export-menu').hidden = true;
      exportCurrent(b.dataset.kind);
    });
  }
  document.addEventListener('click', () => ($('#export-menu').hidden = true));

  $('#search').addEventListener('compositionend', () => $('#search').dispatchEvent(new Event('input')));
  $('#search').addEventListener('input', (e) => {
    if (e.isComposing) return;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 200);
  });

  // ----- 할 일: form submit 대신 keydown (조합 중 Enter 로 "장보기" + "기" 처럼 두 번 들어가는 문제 방지)
  $('#todo-form').addEventListener('submit', (e) => e.preventDefault());
  $('#todo-input').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || isImeKey(e)) return;
    e.preventDefault();
    addTodo(e.target.value);
    e.target.value = '';
  });
  $('#todo-clear').addEventListener('click', () => {
    removeTodos(todosFor(viewDate()).filter((x) => x.done).map((x) => x.t.id));
  });
  $('#todo-toggle').addEventListener('click', () => $('#todo-bar').classList.toggle('collapsed'));

  // ----- 테마/설정/동기화
  $('#btn-theme').addEventListener('click', async () => {
    settings = await api.settings.set({ theme: effectiveTheme() === 'dark' ? 'light' : 'dark' });
    applyTheme();
  });
  $('#btn-settings').addEventListener('click', () => openSettings());
  $('#btn-help').addEventListener('click', openHelp);
  // 목록 항목도 키보드로 (Tab 으로 옮기고 Enter · Space 로 열기)
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.nav-item[tabindex]')) {
      e.preventDefault();
      e.target.click();
    }
  });
  $('#btn-sync').addEventListener('click', async () => {
    if (cloudActive()) {
      if (['offline', 'connecting', 'error'].includes(cloudState.state)) api.cloud.reconnect();
      else openCloud();
      return;
    }
    if (!settings.sync.enabled) return openSettings('sync');
    await flush({ force: true });
    api.sync.now();
  });

  // ----- 단축키: e.key 는 한글 자판일 때 'ㅇ','ㄴ' 등이 될 수 있어 물리 키(e.code)로 판별
  document.addEventListener('keydown', (e) => {
    if (isImeKey(e)) return;
    const mod = e.ctrlKey || e.metaKey;
    // 화면 확대/축소 단축키는 쓰지 않는다
    if (mod && !e.altKey && ['Equal', 'Minus', 'Digit0', 'NumpadAdd', 'NumpadSubtract', 'Numpad0'].includes(e.code)) {
      e.preventDefault();
      return;
    }
    if (document.querySelector('dialog[open]')) return;
    if (mod && !e.shiftKey && e.code === 'KeyD') {
      e.preventDefault();
      openDaily(todayStr());
    }
    if (mod && e.code === 'KeyS') {
      e.preventDefault();
      flush({ force: true });
    }
    if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyF') {
      e.preventDefault();
      document.body.classList.add('drawer-open'); // 휴대폰에서만 효과가 있다
      $('#search').focus();
      $('#search').select();
    }
    if (e.key === 'F1') {
      e.preventDefault();
      openHelp();
    }
    if (mod && e.code === 'Comma') {
      e.preventDefault();
      openSettings();
    }
    // 하루씩 넘기기: Alt ← →. 맥과 아이패드에서는 글을 쓰는 동안 ⌥ ← → 가 낱말 단위로 움직이는 키라서 ⌘ [ ] 를 쓴다
    let day = e.altKey && !(MAC_KEYS && typing()) ? { ArrowLeft: -1, ArrowRight: 1 }[e.code] : 0;
    if (MAC_KEYS && e.metaKey && !e.altKey && !e.shiftKey) day = { BracketLeft: -1, BracketRight: 1 }[e.code];
    if (day && noteDate(current)) {
      e.preventDefault();
      shiftDay(day);
    }
  });

  // ----- 메인 프로세스와 연결
  api.onFlushRequest(() => flush({ force: true }));
  api.sync.onStatus((s) => {
    syncState = s;
    renderSync();
  });
  api.onDataChanged((files) => reloadAll(files));
  api.quick.onAdd(onQuickAdd);
  api.onOpenToday(() => openDaily(todayStr()));
  api.onToast(toast);

}

// 날이 바뀌면 새 날의 메모를 연다 (comeBack 이 부른다). 자정을 넘겨 쓰고 있으면 쓰던 메모를 그대로 두고 알려만 준다.
// 손을 뗀 지 10분이 지나면 넘어간다
let dayTold = '';
async function newDay() {
  const t = todayStr();
  if (t === lastToday || composing || opening) return;
  const onToday = current.kind === 'daily' && current.date === lastToday;
  if (onToday && !locked && Date.now() - lastActive < 10 * 60 * 1000) {
    if (dayTold === t) return;
    dayTold = t;
    $('#note-kicker').textContent = dayKicker(current.date);
    renderSide();
    renderTodos();
    return toast('날짜가 바뀌었어요. 쓰던 메모는 그대로 두었어요.', { action: '오늘 메모 열기', onAction: () => openDaily(todayStr()) });
  }
  if (onToday) {
    await openDaily(t);
    // 여는 사이 다른 기기의 변경을 읽느라 어제 메모로 돌아왔으면 다음에 다시
    if (current.kind === 'daily' && current.date === lastToday && !dirty) return;
  } else {
    renderSide();
    renderTodos();
  }
  lastToday = t;
}

// 맥 · 아이패드 자판이면 도움말과 단추 설명의 단축키를 거기에 맞춘다
const MAC_KEYS = api.platform === 'darwin' || /Mac|iPhone|iPad/.test(navigator.platform);
if (MAC_KEYS) {
  for (const k of $$('#help-dlg [data-mod]')) k.textContent = '⌘';
  for (const k of $$('#help-dlg [data-mac]')) k.textContent = k.dataset.mac;
  $('#btn-prev-day').title = '이전 날 (⌘ + [)';
  $('#btn-next-day').title = '다음 날 (⌘ + ])';
}
function openHelp() {
  $('#help-quick-row').hidden = !settings.quickShortcut;
  $('#help-quick').textContent = prettyAcc(settings.quickShortcut);
  $('#help-dlg').showModal();
}

function shiftMonth(n) {
  let { y, m } = viewMonth;
  m += n;
  if (m < 0) {
    m = 11;
    y--;
  }
  if (m > 11) {
    m = 0;
    y++;
  }
  viewMonth = { y, m };
  renderCalendar();
}

// =====================================================================
// 시작
// =====================================================================
(async function init() {
  settings = await api.settings.get();
  document.body.classList.add('platform-' + api.platform);
  // 윈도우 · 리눅스: 제목 줄과 메뉴 줄이 없는 대신 로고가 메뉴 단추
  document.body.classList.toggle('title-overlay', !!settings.titleOverlay);
  if (api.win && api.platform !== 'darwin') {
    const logo = $('.brand-mark');
    Object.assign(logo, { title: '메뉴', tabIndex: 0 });
    logo.setAttribute('role', 'button');
    logo.setAttribute('aria-label', '메뉴');
    logo.classList.add('is-menu');
    logo.onclick = () => api.win.menu();
    logo.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); api.win.menu(); } };
  }
  takeImeResume();
  applyTheme();
  applyEditorDefaults();
  applyMdView();
  buildToolbar();
  bindSettings();
  bindEvents();
  initExtras(); // 잠금이 켜져 있으면 여기서 바로 잠근다
  initCloud();
  initShare();
  dailyDates = new Set(await api.daily.list());
  pinned = await api.pinned.list();
  setTodos(await api.todos.get());
  renderSync();
  const back = imeResume && imeResume.note;
  if (back && back.kind === 'pinned' && pinned.some((p) => p.id === back.id)) await openPinned(back.id);
  else await openDaily(back && back.kind === 'daily' ? back.date : todayStr());
  if (imeResume) restoreImeResume();
  else if (!document.body.classList.contains('locked')) focusOnOpen();
})();
