// 휴대폰 화면: 아래 메뉴(오늘 · 달력 · 메모 · 설정), 큰 날짜, 한 날의 메모 여러 개.
// 메모 · 할 일은 데스크톱과 같은 화면(#main)을 쓰고, 달력 · 메모 목록 · 설정은 사이드바 대신 여기서 그린다.
// 모양은 mobile.css 의 휴대폰 부분. 아이패드처럼 넓은 화면에서는 아무것도 보이지 않는다
import { holidayName } from './holidays.js';
/* global api, el, WEEK, parseYmd, addDays, ymd, todayStr, dayOfId, popMenu, sanitize, mdToPlain, softKeys,
   settings:writable, current, dailyDates, pinned, todos, noteDate, subNotes, noteDays, todosFor, todoDate, viewDate, removeTodos, isMd,
   openDaily, openPinned, newPinned, renameNote, noteMenu, dayMenu, shiftDay, openRange, openRecur, openCloud, openSettings, openLink,
   cloudActive, applyTheme, effectiveTheme */

const $ = (s) => document.querySelector(s);
const body = document.body;
const ICONS = {
  today: '<rect x="4" y="4.500" width="16" height="16" rx="2.500"/><path d="M4 9.500h16M8.500 2.500v3.500M15.500 2.500v3.500"/>',
  cal: '<path d="M5.500 6h.01M12 6h.01M18.500 6h.01M5.500 12h.01M12 12h.01M18.500 12h.01M5.500 18h.01M12 18h.01M18.500 18h.01" stroke-width="3.600"/>',
  list: '<path d="M5 6h14M5 12h14M5 18h9"/>',
  more: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  dots: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  left: '<path d="m14.500 6-6 6 6 6"/>',
  right: '<path d="m9.500 6 6 6-6 6"/>',
  find: '<circle cx="11" cy="11" r="6.500"/><path d="m16 16 4.500 4.500"/>',
  x: '<path d="m7 7 10 10M17 7 7 17"/>',
  doc: '<path d="M6 3.500h8l4.500 4.500v12.500H6zM14 3.500V8h4.500M9 13h6M9 16.500h6"/>',
};
const svg = (name) => {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="pi" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  return t.content.firstChild;
};
const btn = (props, ...kids) => el('button', { type: 'button', ...props }, ...kids);

let PHONE;
let tab = 'today';
let cameFrom = ''; // 메모를 연 곳 (뒤로 가기 · "메모" 단추로 돌아갈 곳)

// 일요일 · 공휴일은 빨간 날, 토요일은 파란 날
const dayColor = (date) => {
  const d = parseYmd(date).getDay();
  return d === 0 || holidayName(date) ? 'sun' : d === 6 ? 'sat' : '';
};
const dayNo = (date) => String(Number(date.slice(8)));
const monthName = (m) => `${m.slice(0, 4)}년 ${Number(m.slice(5))}월`;
const fullDay = (date) => {
  const d = parseYmd(date);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEK[d.getDay()]}요일`;
};
const debounce = (fn, ms) => {
  let t;
  return () => {
    clearTimeout(t);
    t = setTimeout(fn, ms);
  };
};

// ---------------------------------------------------------------- 아래 메뉴
const TABS = [['today', '오늘'], ['cal', '달력'], ['list', '메모'], ['more', '설정']];
const scrolls = {}; // 메뉴를 오갈 때 보던 자리

function go(to, { top = false } = {}) {
  const page = tab !== 'today' && $(`#pg-${tab}`);
  if (page) scrolls[tab] = page.scrollTop;
  tab = to;
  if (document.activeElement && document.activeElement !== body) document.activeElement.blur();
  body.dataset.tab = to;
  markTab();
  if (to === 'today') return;
  cameFrom = '';
  const pg = $(`#pg-${to}`);
  if (top) pg.scrollTop = 0;
  else pg.scrollTop = scrolls[to] || 0;
  draw();
}

function markTab() {
  const undated = tab === 'today' && current.kind === 'pinned' && !noteDate(current);
  for (const b of $('#tabs').children) {
    const on = b.dataset.to === (undated ? 'list' : tab);
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
}

function pressTab(to) {
  if (to === 'today') {
    go('today');
    if (current.kind !== 'daily' || current.date !== todayStr()) return openDaily(todayStr());
    return $('#main').scrollTo({ top: 0, behavior: 'smooth' });
  }
  if (tab === to) { // 한 번 더 누르면 처음으로
    if (to === 'cal') cal = { ...cal, mode: 'month', anchor: todayStr() };
    if (to === 'list') {
      find.chip = 'all';
      setQuery('');
    }
    return go(to, { top: true });
  }
  if (to === 'cal') cal.anchor = viewDate();
  go(to);
}

// 목록에서 고른 메모를 연다
function open(run) {
  const from = tab;
  go('today');
  cameFrom = from === 'today' ? '' : from;
  return run();
}
const openDay = (date) => open(() => openDaily(date));
const openNoteId = (id) => open(() => openPinned(id));

// 안드로이드 뒤로 가기. 할 일이 없으면 false (앱을 내린다)
export function phoneBack() {
  if (!PHONE || !PHONE.matches) return false;
  if (tab !== 'today') {
    go('today');
    return true;
  }
  if (cameFrom) {
    go(cameFrom);
    return true;
  }
  if (current.kind === 'daily' && current.date === todayStr()) return false;
  openDaily(todayStr());
  return true;
}

// ---------------------------------------------------------------- 오늘: 큰 날짜, 한 날의 메모들
function drawHead() {
  if (!settings) return;
  const date = noteDate(current);
  const head = $('#day-head');
  head.classList.toggle('plain', !date);
  body.classList.toggle('in-sub', !!date && current.kind === 'pinned');
  markTab();
  const label = $('#dh-label');
  if (!date) {
    $('#dh-day').className = '';
    label.textContent = $('#pinned-title').value || '제목 없음';
    $('#note-tabs').hidden = true;
    return;
  }
  const color = dayColor(date);
  const d = parseYmd(date);
  const mid = $('#dh-day');
  mid.className = color;
  $('#dh-no').textContent = d.getDate();
  const year = date.slice(0, 4) === todayStr().slice(0, 4) ? '' : `${d.getFullYear()}년 `;
  const name = holidayName(date);
  label.replaceChildren(`${year}${d.getMonth() + 1}월 ${WEEK[d.getDay()]}요일`, ...(name ? [el('em', { text: name })] : []));
  mid.setAttribute('aria-label', `${year}${fullDay(date)}${name ? ', ' + name : ''}. 달력 보기`);
  for (const [id, n, what] of [['#dh-prev', -1, '이전 날'], ['#dh-next', 1, '다음 날']]) {
    const s = addDays(date, n);
    $(id).textContent = dayNo(s);
    $(id).className = `dh-side ${dayColor(s)}`;
    $(id).setAttribute('aria-label', `${what}, ${fullDay(s)}`);
  }
  drawNoteTabs(date);
}

function drawNoteTabs(date) {
  const box = $('#note-tabs');
  const subs = subNotes(date);
  box.hidden = !subs.length;
  body.classList.toggle('has-subs', !!subs.length);
  if (!subs.length) return box.firstChild.replaceChildren();
  const list = [
    btn({ class: current.kind === 'daily' ? 'on' : '', text: date === todayStr() ? '오늘 메모' : `${dayNo(date)}일 메모`, onclick: () => current.kind !== 'daily' && openDaily(date) }),
    ...subs.map((p) => {
      const on = current.kind === 'pinned' && current.id === p.id;
      return btn({ class: on ? 'on' : '', text: p.title || '제목 없음', onclick: () => (on ? renameNote(p.id) : openPinned(p.id)), oncontextmenu: (e) => noteMenu(e, p) });
    }),
  ];
  for (const b of list) b.setAttribute('aria-pressed', String(b.className === 'on'));
  const row = box.firstChild;
  const left = row.scrollLeft;
  row.replaceChildren(...list);
  row.scrollLeft = left;
  const on = row.querySelector('.on');
  if (on) {
    if (on.offsetLeft < row.scrollLeft) row.scrollLeft = on.offsetLeft - 20;
    else if (on.offsetLeft + on.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = on.offsetLeft + on.offsetWidth - row.clientWidth + 20;
  }
}

function openMenu(e) {
  const date = noteDate(current);
  const share = $('#btn-share');
  const click = (id) => () => $(id).click();
  popMenu(e, [
    ...(current.kind === 'pinned' && date ? [{ text: '이름 바꾸기', run: () => renameNote(current.id) }] : []),
    ...(date ? [{ text: '이 날에 메모 추가', run: () => newPinned(date) }] : []),
    ...(share.hidden ? [] : [{ text: share.classList.contains('is-on') ? '링크 공유 중' : '링크로 공유', run: click('#btn-share') }]),
    { text: '이전 버전 보기', run: click('#btn-history') },
    { text: isMd() ? '서식으로 쓰기' : '마크다운으로 쓰기', run: click('#btn-format') },
    ...(date ? [
      { text: '반복 할 일', run: openRecur },
      ...($('#todo-clear').hidden ? [] : [{ text: '끝낸 할 일 지우기', run: click('#todo-clear') }]),
      { text: '메모 이어서 읽기', run: () => openRange(null, date) },
    ] : []),
    ...(current.kind === 'pinned' ? [{ text: '메모 삭제', danger: true, run: click('#btn-delete-pinned') }] : []),
  ]);
}

// 할 일은 3개까지만 (눕히면 2개, mobile.css 와 같게). 나머지는 "n개 더" 를 누르면 그 자리에 펼친다
const FLAT = matchMedia('(min-width: 501px) and (max-device-width: 500px), (min-width: 501px) and (max-device-height: 500px)');
function drawTodoMore() {
  const bar = $('#todo-bar');
  const list = [...$('#todo-list').children];
  const rest = list.slice(FLAT.matches ? 2 : 3);
  const open = bar.classList.contains('open');
  const more = $('#todo-more');
  more.hidden = !rest.length;
  const left = rest.filter((li) => !li.classList.contains('done')).length;
  more.textContent = open ? '접기' : left ? `${rest.length}개 더` : `끝낸 일 ${rest.length}`;
  more.setAttribute('aria-expanded', String(open));
}

function buildToday() {
  const main = $('#main');
  const head = el('header', { id: 'day-head' },
    btn({ id: 'dh-back', onclick: () => go(cameFrom || 'list') }, svg('left'), '메모'),
    btn({ id: 'dh-prev', class: 'dh-side', onclick: () => slide(-1) }),
    btn({ id: 'dh-day', onclick: () => {
      if (body.classList.contains('kb')) return document.activeElement.blur();
      cal = { mode: 'month', anchor: viewDate() };
      go('cal', { top: true });
    } }, el('strong', { id: 'dh-no' }), el('span', { id: 'dh-label' })),
    btn({ id: 'dh-next', class: 'dh-side', onclick: () => slide(1) }),
    btn({ id: 'dh-menu', 'aria-label': '더 보기', onclick: openMenu }, svg('dots')),
    btn({ id: 'dh-done', text: '완료', onclick: () => document.activeElement && document.activeElement.blur() }));
  const tabsRow = el('div', { id: 'note-tabs', hidden: true }, el('div', { class: 'nt-row' }),
    btn({ class: 'nt-add', 'aria-label': '이 날에 메모 추가', onclick: () => newPinned(noteDate(current)) }, svg('plus')));
  main.prepend(head);
  $('#note-head').before(tabsRow);
  $('#pinned-title').addEventListener('input', drawHead);

  // 할 일: 적는 칸 앞의 +, 뒤의 "n개 더"
  $('#todo-form').before(el('span', { class: 'todo-plus', 'aria-hidden': 'true' }, svg('plus')));
  $('#todo-form').after(btn({ id: 'todo-more', hidden: true, onclick: () => {
    $('#todo-bar').classList.toggle('open');
    drawTodoMore();
  } }));
  const list = $('#todo-list');
  new MutationObserver(drawTodoMore).observe(list, { childList: true });
  FLAT.addEventListener('change', drawTodoMore);
  // 고치는 중에만 보이는 ✕: 누르는 순간 커서가 빠지면 줄이 새로 그려져 눌리지 않는다
  list.addEventListener('mousedown', (e) => e.target.closest('.x') && e.preventDefault());
  list.addEventListener('click', (e) => {
    if (e.target.closest('.x') && list.contains(document.activeElement)) document.activeElement.blur();
  });

  // 글 도구: 자주 쓰는 것만 두고 나머지는 Aa 를 누르면
  const bar = $('#toolbar');
  const aa = btn({ id: 'tb-more', title: '글꼴 · 크기 · 색', 'aria-label': '글꼴 · 크기 · 색', 'aria-pressed': 'false', text: 'Aa', onclick: () => {
    const on = bar.classList.toggle('more');
    aa.setAttribute('aria-pressed', String(on));
    bar.scrollLeft = 0;
  } });
  aa.addEventListener('mousedown', (e) => e.preventDefault()); // 쓰던 자리와 자판을 그대로
  bar.append(aa);

  // 저장하지 못했다는 말은 꼭 보여 준다 (평소에는 상태 줄이 없다)
  const save = $('#save-state');
  new MutationObserver(() => body.classList.toggle('save-bad', /못/.test(save.textContent))).observe(save, { childList: true, characterData: true, subtree: true });
  body.classList.toggle('hard-keys', !softKeys());

  swipe(main, slide, () => tab === 'today' && !!noteDate(current));
}

// 날짜를 옮기며 숫자가 그쪽으로 밀리게
async function slide(n) {
  await shiftDay(n);
  const mid = $('#dh-day');
  mid.classList.remove('from-left', 'from-right');
  void mid.offsetWidth;
  mid.classList.add(n > 0 ? 'from-right' : 'from-left');
}

// 옆으로 밀기. 글을 고르거나 쓰는 중, 옆으로 밀 수 있는 것(표 · 메모 이름 줄) 위에서는 하지 않는다
function swipe(root, run, allow) {
  let at = null;
  const sideways = (n) => {
    for (; n && n !== root; n = n.parentElement) {
      if (n.scrollWidth > n.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return true;
    }
    return false;
  };
  root.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    at = e.touches.length === 1 && PHONE.matches && !body.classList.contains('kb') && allow() && !sideways(e.target)
      ? { x: t.clientX, y: t.clientY, when: e.timeStamp } : null;
  }, { passive: true });
  root.addEventListener('touchend', (e) => {
    if (!at) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - at.x;
    const ok = Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(t.clientY - at.y) * 2 && e.timeStamp - at.when < 700 && getSelection().isCollapsed;
    at = null;
    if (ok) run(dx < 0 ? 1 : -1);
  }, { passive: true });
  root.addEventListener('touchcancel', () => (at = null), { passive: true });
}

// ---------------------------------------------------------------- 날짜 한 줄 (달력 · 메모 목록이 같이 쓴다)
// 그 날의 할 일이 어떻게 됐는지
function todoNote(date) {
  const list = date === todayStr() ? todosFor(date) : todosFor(date).filter((x) => !x.carried);
  if (!list.length) return '';
  const left = list.filter((x) => !x.done).length;
  return left ? `할 일 ${left}개 남음` : `할 일 ${list.length}개 모두 끝냄`;
}

// 찾은 낱말에 칠하기
function marked(text, q) {
  const glue = (s) => s.replace(/#(?=\S)/g, '#\u2060'); // "#" 만 줄 끝에 남지 않게
  if (!q) return [glue(text)];
  const out = [];
  const low = text.toLowerCase();
  const key = q.toLowerCase();
  let i = 0;
  for (let k = low.indexOf(key); k >= 0 && low.length === text.length; k = low.indexOf(key, i)) {
    out.push(glue(text.slice(i, k)), el('mark', { text: text.slice(k, k + key.length) }));
    i = k + key.length;
  }
  return [...out, glue(text.slice(i))];
}

function subRow(p, q, snippet) {
  return btn({ class: 'dr-sub', onclick: () => openNoteId(p.id), oncontextmenu: (e) => pinned.some((x) => x.id === p.id) && noteMenu(e, p) },
    svg('doc'), el('span', {}, ...marked(p.title || '제목 없음', q), snippet ? el('small', {}, ...marked(snippet, q)) : null));
}

// { date, text(없으면 그 날의 메모는 없음), small, subs: [{ id, title, snippet }] }
function dayRow({ date, text, small, subs = [] }, q = '') {
  const d = parseYmd(date);
  const has = text !== undefined;
  const act = { onclick: () => openDay(date), oncontextmenu: (e) => dayMenu(e, date) };
  const words = text || (has ? '사진' : small && !subs.length ? small : '');
  return el('div', { class: 'dr' + (date === todayStr() ? ' today' : '') },
    btn({ class: `dn ${dayColor(date)}`, 'aria-label': fullDay(date), ...act }, el('strong', { text: d.getDate() }), el('span', { text: WEEK[d.getDay()] })),
    words ? btn({ class: 'dr-text', ...act }, el('span', { class: has ? 'p' : 'p dim' }, ...marked(words, q)), small && words !== small ? el('small', { text: small }) : null) : null,
    subs.length ? el('div', { class: 'dr-subs' }, ...subs.map((p) => subRow(p, q, p.snippet))) : null);
}

async function dayRows(dates, withTodos) {
  const text = await api.daily.previews(dates.filter((d) => dailyDates.has(d)));
  return dates.map((d) => dayRow({ date: d, text: text[d], small: withTodos ? todoNote(d) : '', subs: subNotes(d) }));
}

// ---------------------------------------------------------------- 달력
let cal = { mode: 'month', anchor: '' }; // 처음 열 때 보던 날로
let calSeq = 0;
const level = (chars) => (chars >= 800 ? 4 : chars >= 300 ? 3 : chars >= 100 ? 2 : 1); // 한 해 기록(extras.js)과 같은 기준
const firstOf = (y, m) => ymd(new Date(y, m, 1));

function calShift(n) {
  const a = parseYmd(cal.anchor);
  if (cal.mode === 'week') cal.anchor = addDays(cal.anchor, 7 * n);
  else cal.anchor = cal.mode === 'year' ? firstOf(a.getFullYear() + n, a.getMonth()) : firstOf(a.getFullYear(), a.getMonth() + n);
  drawCal();
}

async function drawCal() {
  const seq = ++calSeq;
  const a = parseYmd(cal.anchor);
  const y = a.getFullYear();
  const m = a.getMonth();
  const today = todayStr();
  const stats = await api.index.year(String(y));
  const out = [];
  let big = `${m + 1}월`;
  let sub = String(y);
  if (cal.mode === 'month') {
    const first = firstOf(y, m);
    const sel = viewDate();
    const count = new Date(y, m + 1, 0).getDate();
    const ahead = new Set(todos.filter((t) => !t.done).map(todoDate));
    const grid = el('div', { class: 'cg' }, ...WEEK.map((w, i) => el('span', { class: 'cg-w' + (i === 0 ? ' sun' : i === 6 ? ' sat' : ''), text: w })));
    const days = [];
    for (let i = 0; i < count; i++) {
      const d = addDays(first, i);
      const s = stats[d];
      if (s || todosFor(d).some((x) => !x.carried)) days.push(d);
      const what = [fullDay(d), holidayName(d), s ? `메모 ${s.notes}개` : '', d >= today && ahead.has(d) ? '할 일 있음' : ''].filter(Boolean).join(', ');
      const b = btn({ class: `cg-d ${dayColor(d)}${d === sel ? ' sel' : ''}${d === today ? ' today' : ''}`, 'data-date': d, 'aria-label': what, 'aria-current': d === sel ? 'date' : null, onclick: () => openDay(d) },
        String(i + 1), el('i', { class: s ? `l${level(s.chars)}` : d >= today && ahead.has(d) ? 'due' : '' }));
      if (!i) b.style.gridColumnStart = String(parseYmd(d).getDay() + 1);
      grid.append(b);
    }
    out.push(grid);
    const names = [...Array(count)].map((_, i) => addDays(first, i)).filter((d) => holidayName(d));
    if (names.length) out.push(el('p', { class: 'cal-off', text: names.map((d) => `${dayNo(d)}일 ${holidayName(d)}`).join(', ') }));
    out.push(days.length
      ? el('div', { class: 'drs' }, ...(await dayRows(days.reverse(), true)))
      : el('p', { class: 'pg-empty', text: '이 달에는 아직 메모가 없어요. 날짜를 누르면 그날 메모를 쓸 수 있어요.' }));
  } else if (cal.mode === 'week') {
    const start = addDays(cal.anchor, -a.getDay());
    const days = [...Array(7)].map((_, i) => addDays(start, i));
    const e = parseYmd(days[6]);
    const s = parseYmd(start);
    big = `${s.getMonth() + 1}/${s.getDate()}`;
    sub = `~ ${e.getMonth() + 1}/${e.getDate()}`;
    const rows = await dayRows(days, true);
    days.forEach((d, i) => d <= today && rows[i].children.length === 1 && rows[i].append(el('span', { class: 'dr-text p dim', text: '메모 없음' })));
    out.push(el('div', { class: 'drs' }, ...rows));
  } else {
    big = `${y}년`;
    sub = '';
    const all = Object.keys(stats);
    const n = (k) => all.reduce((x, d) => x + stats[d][k], 0).toLocaleString();
    out.push(el('p', { class: 'cal-sum', text: all.length ? `${all.length}일 동안 메모 ${n('notes')}개, ${n('chars')}자를 썼어요.` : '이 해에는 아직 메모가 없어요. 메모를 쓴 날이 여기에 칠해져요.' }));
    out.push(el('div', { class: 'cal-year' }, ...[...Array(12)].map((_, k) => {
      const first = firstOf(y, k);
      const grid = el('span', { class: 'cy-g' });
      for (let i = 0; i < new Date(y, k + 1, 0).getDate(); i++) {
        const d = addDays(first, i);
        const c = el('i', { class: (stats[d] ? `l${level(stats[d].chars)}` : '') + (d === today ? ' today' : '') });
        if (!i) c.style.gridColumnStart = String(parseYmd(d).getDay() + 1);
        grid.append(c);
      }
      const notes = all.filter((d) => d.startsWith(first.slice(0, 7))).reduce((x, d) => x + stats[d].notes, 0);
      return btn({ class: 'cy', 'aria-label': `${k + 1}월, 메모 ${notes}개`, onclick: () => {
        cal = { mode: 'month', anchor: first };
        drawCal();
        $('#pg-cal').scrollTop = 0;
      } }, el('b', { text: `${k + 1}월` }), grid);
    })));
  }
  if (seq !== calSeq) return;
  $('#cal-big').replaceChildren(big, ...(sub ? [el('small', { text: sub })] : []));
  for (const b of $('#cal-mode').children) {
    b.classList.toggle('on', b.dataset.v === cal.mode);
    b.setAttribute('aria-pressed', String(b.dataset.v === cal.mode));
  }
  $('#cal-body').replaceChildren(...out);
}

function buildCal() {
  return el('section', { id: 'pg-cal', class: 'page', 'aria-label': '달력' },
    el('header', { class: 'pg-head' },
      el('h1', {}, btn({ id: 'cal-big', title: '다른 달 고르기', onclick: () => pickMonth(cal.anchor.slice(0, 7), false, (m) => {
        cal.anchor = `${m}-01`;
        if (cal.mode === 'week') cal.mode = 'month';
        drawCal();
      }) })),
      el('span', { class: 'pg-move' },
        btn({ id: 'cal-back', 'aria-label': '이전', onclick: () => calShift(-1) }, svg('left')),
        btn({ id: 'cal-fwd', 'aria-label': '다음', onclick: () => calShift(1) }, svg('right'))),
      el('div', { id: 'cal-mode', class: 'pg-seg' }, ...[['month', '달'], ['week', '주'], ['year', '해']].map(([v, t]) =>
        btn({ 'data-v': v, text: t, onclick: () => {
          if (cal.mode === 'month' && v === 'week' && cal.anchor.slice(0, 7) === viewDate().slice(0, 7)) cal.anchor = viewDate();
          cal.mode = v;
          $('#pg-cal').scrollTop = 0;
          drawCal();
        } })))),
    el('div', { id: 'cal-body' }));
}

// 다른 달 고르기. only: 메모가 있는 달만
function pickMonth(now, only, done) {
  const months = new Set([...noteDays()].map((d) => d.slice(0, 7)));
  let y = Number(now.slice(0, 4));
  const d = el('dialog', { id: 'month-dlg', 'aria-label': '다른 달 고르기' });
  const years = [...months].map((m) => Number(m.slice(0, 4)));
  const draw = () => {
    d.replaceChildren(el('div', { class: 'dlg-body' },
      el('div', { class: 'mp-head' },
        btn({ 'aria-label': '이전 해', disabled: only && !years.some((x) => x < y), onclick: () => { y--; draw(); } }, svg('left')),
        el('h2', { text: `${y}년` }),
        btn({ 'aria-label': '다음 해', disabled: only && !years.some((x) => x > y), onclick: () => { y++; draw(); } }, svg('right'))),
      el('div', { class: 'mp-grid' }, ...[...Array(12)].map((_, k) => {
        const m = `${y}-${String(k + 1).padStart(2, '0')}`;
        return btn({ class: (m === now ? 'on ' : '') + (months.has(m) ? 'has' : ''), disabled: only && !months.has(m), text: `${k + 1}월`, onclick: () => {
          d.close();
          done(m);
        } });
      })),
      el('div', { class: 'dialog-actions' }, btn({ class: 'ghost-btn', text: '닫기', onclick: () => d.close() }))));
  };
  draw();
  d.addEventListener('click', (e) => e.target === d && d.close());
  d.addEventListener('close', () => d.remove());
  body.append(d);
  d.showModal();
}

// ---------------------------------------------------------------- 메모: 전체 · 자주 보는 · 태그 · 찾기
const find = { chip: 'all', q: '' };
let listSeq = 0;
let lazy = null;

function setQuery(q) {
  find.q = q.trim();
  const box = $('#find-q');
  if (box.value.trim() !== find.q) box.value = q;
  $('#find-x').hidden = !box.value;
}
function showTag(tag) {
  setQuery('');
  find.chip = '#' + tag;
  go('list', { top: true });
}

// 달마다 묶어서. 많아도 느려지지 않게 화면에 가까워진 달만 채운다
function monthSections(groups, unit) {
  lazy = new IntersectionObserver((seen) => {
    for (const e of seen) {
      if (!e.isIntersecting) continue;
      lazy.unobserve(e.target);
      const { fill } = e.target;
      Promise.resolve(fill()).then((rows) => {
        e.target.style.minHeight = '';
        e.target.replaceChildren(...rows);
      });
    }
  }, { root: $('#pg-list'), rootMargin: '900px 0px' });
  return [...groups].flatMap(([m, g]) => {
    const box = el('div', { class: 'drs' });
    box.style.minHeight = `${g.days * 66}px`;
    box.fill = g.fill;
    lazy.observe(box);
    return [
      btn({ class: 'mon', 'data-m': m, title: '다른 달로 가기', onclick: () => pickMonth(m, true, (to) => $(`#list-body .mon[data-m="${to}"]`)?.scrollIntoView()) },
        el('b', { text: monthName(m) }), el('span', { text: `${g.count}${unit}` })),
      box];
  });
}

const plain = (n) => {
  if (n.format === 'md') return mdToPlain(n.content || '').replace(/\s+/g, ' ').trim();
  const d = new DOMParser().parseFromString((n.content || '').replace(/<\/(p|div|li|h\d)>|<br[^>]*>/gi, '$& '), 'text/html');
  return d.body.textContent.replace(/\s+/g, ' ').trim();
};

async function drawList() {
  const seq = ++listSeq;
  const tags = await api.index.tags();
  if (find.chip[0] === '#' && !tags.some((t) => '#' + t.tag.toLowerCase() === find.chip.toLowerCase())) find.chip = 'all';
  const { q, chip } = find;
  let count;
  let out;
  lazy?.disconnect();
  if (q || chip[0] === '#') {
    const tag = !q || /^#[^\s#]+$/.test(q);
    let hits = tag ? await api.index.tag((q || chip).slice(1)) : await api.daily.search(q);
    if (q && chip[0] === '#') {
      const on = new Set((await api.index.tag(chip.slice(1))).map((x) => x.id || x.date));
      hits = hits.filter((x) => on.has(x.id || x.date));
    }
    if (chip === 'pin') hits = hits.filter((x) => x.id && !x.date);
    if (seq !== listSeq) return;
    count = `${hits.length}개${q ? ' 찾음' : ''}`;
    const byDay = new Map();
    for (const x of hits.filter((h) => h.date)) {
      const r = byDay.get(x.date) || { date: x.date, subs: [] };
      if (x.id) r.subs.push(x);
      else r.text = x.snippet;
      byDay.set(x.date, r);
    }
    const groups = new Map();
    for (const r of [...byDay.values()].sort((a, b) => (a.date < b.date ? 1 : -1))) {
      const m = r.date.slice(0, 7);
      const g = groups.get(m) || { days: 0, count: 0, rows: [] };
      g.days++;
      g.count += r.subs.length + (r.text !== undefined);
      g.rows.push(r);
      g.fill = () => g.rows.map((x) => dayRow(x, q));
      groups.set(m, g);
    }
    const free = hits.filter((h) => !h.date);
    out = [
      ...(free.length ? [el('div', { class: 'mon' }, el('b', { text: '자주 보는 메모' }), el('span', { text: `${free.length}개` })), el('div', { class: 'drs' }, ...free.map((p) => subRow(p, q, p.snippet)))] : []),
      ...monthSections(groups, '개'),
    ];
    if (!hits.length) out = [el('p', { class: 'pg-empty', text: `"${q || chip}" 이(가) 들어 있는 메모가 없어요` })];
  } else if (chip === 'pin') {
    const list = pinned.filter((p) => !dayOfId(p.id));
    const notes = await Promise.all(list.map((p) => api.pinned.read(p.id)));
    count = `${list.length}개`;
    out = list.length
      ? [el('div', { class: 'pins' }, ...list.map((p, i) => btn({ class: 'pin', onclick: () => openNoteId(p.id), oncontextmenu: (e) => noteMenu(e, p) },
        el('b', { text: p.title || '제목 없음' }), el('span', { text: notes[i] ? plain(notes[i]).slice(0, 60) : '' }))))]
      : [el('p', { class: 'pg-empty', text: '날짜와 상관없이 두고 볼 메모예요. 장보기 목록, 회의실 안내처럼 자주 찾는 것을 오른쪽 위 + 를 눌러 만들어 보세요.' })];
  } else {
    const groups = new Map();
    let n = 0;
    for (const d of [...noteDays()].sort().reverse()) {
      const m = d.slice(0, 7);
      const g = groups.get(m) || { days: 0, count: 0, list: [] };
      const k = dailyDates.has(d) + subNotes(d).length;
      n += k;
      g.days++;
      g.count += k;
      g.list.push(d);
      g.fill = () => dayRows(g.list, false);
      groups.set(m, g);
    }
    count = n ? `${n.toLocaleString()}개` : '';
    out = n ? monthSections(groups, '개') : [el('p', { class: 'pg-empty', text: '아직 메모가 없어요. 오늘 메모를 적으면 날짜별로 여기에 모여요.' })];
  }
  if (seq !== listSeq) return;
  $('#list-count').textContent = count;
  const row = $('#list-chips');
  const at = row.scrollLeft;
  row.replaceChildren(...[['all', '전체'], ['pin', '자주 보는'], ...tags.map((t) => ['#' + t.tag, '#' + t.tag])].map(([v, t]) => {
    const on = v.toLowerCase() === find.chip.toLowerCase();
    return btn({ class: on ? 'on' : '', 'aria-pressed': String(on), text: t, onclick: () => {
      find.chip = on ? 'all' : v;
      $('#pg-list').scrollTop = 0;
      drawList();
    } });
  }));
  row.scrollLeft = at;
  const on = row.querySelector('.on');
  if (on && (on.offsetLeft < at || on.offsetLeft + on.offsetWidth > at + row.clientWidth)) row.scrollLeft = on.offsetLeft - 20;
  $('#list-body').replaceChildren(...out);
  if (scrolls.list && !$('#pg-list').scrollTop) $('#pg-list').scrollTop = scrolls.list; // 목록으로 돌아왔을 때 보던 자리
  scrolls.list = 0;
}

function buildList() {
  const q = el('input', { id: 'find-q', type: 'text', inputmode: 'search', enterkeyhint: 'search', autocomplete: 'off', placeholder: '낱말이나 #태그로 찾기', 'aria-label': '메모 찾기' });
  const soon = debounce(() => {
    setQuery(q.value);
    $('#pg-list').scrollTop = 0;
    drawList();
  }, 200);
  q.addEventListener('input', () => {
    $('#find-x').hidden = !q.value;
    soon();
  });
  q.addEventListener('keydown', (e) => e.key === 'Enter' && !e.isComposing && q.blur());
  const pg = el('section', { id: 'pg-list', class: 'page', 'aria-label': '메모' },
    el('header', { class: 'pg-head' },
      el('h1', {}, '메모', el('small', { id: 'list-count' })),
      btn({ class: 'pg-plus', 'aria-label': '자주 보는 메모 만들기', title: '자주 보는 메모 만들기', onclick: () => open(() => newPinned()) }, svg('plus'))),
    el('label', { class: 'find' }, svg('find'), q,
      btn({ id: 'find-x', hidden: true, 'aria-label': '지우기', onclick: () => {
        setQuery('');
        drawList();
      } }, svg('x'))),
    el('div', { id: 'list-chips', class: 'chips' }),
    el('div', { id: 'list-body' }));
  pg.addEventListener('touchmove', () => document.activeElement === q && q.blur(), { passive: true }); // 결과를 훑어보면 자판을 치운다
  return pg;
}

// ---------------------------------------------------------------- 설정
// 설정 창(#settings)의 구역 하나를 한 화면으로 연다. 저장 단추 없이 나갈 때 저장한다
const SET_ROWS = [['look', '글꼴과 쓰는 방식', '글꼴, 글자 크기, 새 메모 형식, 일일 양식'], ['todo', '할 일과 알림', '못 끝낸 일 넘기기, 시간 알림'],
  ['sync', '내 저장소로 동기화', 'NAS(WebDAV)에 맞추기'], ['store', '이미지 정리', '메모에서 뺀 이미지를 지워 공간 비우기'], ['app', '앱 잠금', '앱을 열 때 PIN 묻기']];

// 이 기기에서 쓸 것이 있는 구역. 설정 창을 처음 열기 전에 정해 둔다 (웹 표시 is-web 은 initPhone 뒤에 붙는다): 그 뒤로는 고르지 않은 구역이 모두 숨어 있고(off),
// 닫힌 창 안에서는 off 를 잠깐 떼고 재도 사파리가 예전 값(숨음)을 돌려주어 줄이 사라진다
const usable = new Set();
function findUsable() {
  if (usable.size) return;
  for (const f of document.querySelectorAll('#settings fieldset[data-tab]:not(#cloud-sec)')) {
    if (getComputedStyle(f).display !== 'none') usable.add(f.dataset.tab);
  }
}

function drawMore() {
  findUsable();
  const row = (title, sub, run) => btn({ class: 'set-row', onclick: run }, el('span', {}, el('b', { text: title }), sub ? el('small', { text: sub }) : null), svg('right'));
  const chip = $('#btn-sync');
  const nas = !cloudActive() && settings.sync.enabled;
  const theme = (v, t) => btn({ class: settings.theme === v ? 'on' : '', 'aria-pressed': String(settings.theme === v), text: t, onclick: async () => {
    settings = await api.settings.set({ theme: v });
    applyTheme();
    drawMore();
  } });
  const on = { app: settings.lock.enabled, sync: nas };
  $('#more-body').replaceChildren(
    btn({ class: 'set-row set-sync', 'data-state': chip.dataset.state, onclick: () => (nas ? chip.click() : openCloud()) },
      el('span', {}, el('b', {}, el('i', { class: 'dot' }), $('#sync-text').textContent),
        el('small', { text: cloudActive() ? settings.cloud.email : nas ? '누르면 지금 바로 맞춰요' : '로그인하면 컴퓨터와 다른 휴대폰에서도 같은 메모를 봐요' })), svg('right')),
    el('div', { class: 'set-row set-theme' }, el('span', {}, el('b', { text: '밝기' })), el('div', { class: 'pg-seg' }, theme('light', '밝게'), theme('dark', '어둡게'), theme('system', '시스템'))),
    ...SET_ROWS.filter(([v]) => usable.has(v)).map(([v, t, s]) => row(t, on[v] ? '켜져 있어요' : v === 'todo' && body.classList.contains('is-web') ? '못 끝낸 일 넘기기' : s, () => openSettings(v))),
    row('휴지통', '지운 메모를 30일 동안 보관해요', () => $('#btn-trash').click()),
    row('도움말', '', () => $('#btn-help').click()),
    el('p', { class: 'set-foot' }, el('span', { text: `Daily Memo ${settings.version || ''}` }),
      ...[['terms', '이용약관'], ['privacy', '개인정보 처리방침']].map(([p, t]) => el('a', { href: `https://dailymemo.org/${p}/`, target: '_blank', rel: 'noopener', text: t }))));
}

function buildSettings() {
  const dlg = $('#settings');
  const title = $('#set-title');
  title.before(btn({ id: 'set-back', onclick: () => leaveSettings() }, svg('left'), '설정'));
  // 고른 글꼴 · 크기 · 색이 어떻게 보이는지
  const sample = el('p', { id: 'set-sample', text: '오늘 회의에서 정한 것을 적어 둬요. 2027' });
  $('#set-color-auto').closest('fieldset').append(sample);
  const show = () => {
    if (!PHONE.matches) return;
    sample.style.fontFamily = $('#set-font').value;
    sample.style.fontSize = `${$('#set-size').value}px`;
    sample.style.color = $('#set-color-auto').checked ? '' : $('#set-color').value;
  };
  $('#settings-form').addEventListener('input', () => {
    show();
    if (PHONE.matches) $('#set-msg').textContent = ''; // 고치면 까닭을 지운다
  });
  $('#lock-pin-row').after(btn({ id: 'set-pin-go', class: 'primary-btn', text: '이 PIN 으로 잠그기', onclick: () => leaveSettings() }));
  after('renderSettingsForm', () => {
    findUsable();
    if (!PHONE.matches) return;
    for (const o of $('#set-size').options) o.textContent = o.value;
    show();
  });
  after('settingsTab', () => {
    title.textContent = PHONE.matches ? SET_ROWS.find(([v]) => v === window.settingsTab.now)?.[1] || '설정' : '설정';
  });
  // 안드로이드 뒤로 가기 · Esc 도 "‹ 설정" 과 같게
  dlg.addEventListener('cancel', (e) => {
    if (!PHONE.matches || e.target !== dlg) return;
    e.preventDefault();
    leaveSettings();
  });
  swipe(dlg, (n) => n < 0 && leaveSettings(), () => true);
  // 설정을 바꾸다가 앱을 내려도 잃지 않게
  document.addEventListener('visibilitychange', () => document.hidden && PHONE.matches && dlg.open && leaveSettings(true));
}

// 설정에서 여는 다른 창(휴지통 · 도움말 · 클라우드 계정)도 같은 모양의 한 화면으로
function buildPages() {
  for (const [id, close] of [['#trash-dlg', '[data-close]'], ['#help-dlg', '[data-close]'], ['#cloud-dlg', '#cl-x']]) {
    const dlg = $(id);
    const leave = () => dlg.querySelector(close).click();
    dlg.querySelector('.dlg-head').before(btn({ class: 'pg-back', onclick: leave }, svg('left'), '설정'));
    swipe(dlg, (n) => n < 0 && dlg.querySelector('.pg-back').offsetHeight && leave(), () => true);
  }
  // 복원하면 그 메모가 열리므로 오늘 화면으로 간다
  const restoreTrash = window.restoreTrash;
  window.restoreTrash = async (id) => {
    await restoreTrash(id);
    if (PHONE.matches && !$('#trash-dlg').open) go('today');
  };
  // 도움말: 컴퓨터 화면의 자리 대신 휴대폰의 자리로
  const tips = [...document.querySelectorAll('#help-dlg .help-tips dd')];
  const say = (i, pc, html) => {
    const keep = [...tips[i].childNodes];
    if (!tips[i].textContent.includes(pc)) throw new Error('도움말이 바뀌었어요: ' + pc);
    return () => (PHONE.matches ? (tips[i].innerHTML = html) : tips[i].replaceChildren(...keep));
  };
  const swap = [
    say(0, '기록', '저장 단추가 없어요. 이전 내용은 오늘 화면의 <b>⋯ → 이전 버전 보기</b>에서, 지운 메모는 설정의 <b>휴지통</b>에서 30일 동안 되찾을 수 있어요.'),
    say(1, '날짜 옆', '오늘 화면에서 <b>⋯ → 이 날에 메모 추가</b>를 누르세요. 이름을 붙인 메모가 그 날짜 아래에 나란히 생겨요.'),
    say(3, '왼쪽 태그', '메모 어디에든 <code>#업무</code>처럼 적으면 <b>메모</b> 메뉴 위에 생기고, 누르면 그 메모만 모아 보여 줘요.'),
  ];
  const fit = () => swap.forEach((f) => f());
  fit();
  PHONE.addEventListener('change', fit);
}

// 나가며 저장한다. 켜기만 하고 채우지 않은 것은 켜지 않는다. quiet: 앱을 내리는 중이라 물어볼 수 없다
async function leaveSettings(quiet) {
  const dlg = $('#settings');
  const typed = [$('#set-lock-pin').value, $('#set-lock-pin2').value].some(Boolean);
  if (quiet && typed) return; // 적다 만 PIN 은 그대로 두고, 돌아오면 이어서
  if ($('#set-msg').textContent) {
    // 저장하지 못한 까닭을 보고도 그대로 나가려 한다
    if (!quiet && (await ask({ title: '저장하지 않고 나갈까요?', text: $('#set-msg').textContent, ok: '나가기', cancel: '더 고치기' }))) dlg.close('cancel');
    return;
  }
  readSettingsInputs();
  let note = '';
  const y = draft.sync;
  if (y.enabled && !settings.sync.enabled && !y.webdav.url) {
    y.enabled = false;
    note = '저장소 주소를 적지 않아 동기화는 켜지 않았어요';
  }
  if (draft.lock.enabled && !typed) {
    lockEditing = false; // "PIN 바꾸기" 를 눌렀다가 그만둠
    if (!settings.lock.hasPin) {
      draft.lock.enabled = false;
      note = 'PIN 을 적지 않아 잠금은 켜지 않았어요';
    }
  }
  renderSettingsForm();
  if (JSON.stringify(draft) === JSON.stringify(settings) && !typed) dlg.close('cancel');
  else await saveSettingsForm();
  if (note && !dlg.open) toast(note);
}

// ---------------------------------------------------------------- 이어 붙이기
function draw() {
  if (!settings || !PHONE.matches) return;
  if (tab === 'cal') return drawCal();
  if (tab === 'list') return drawList();
  if (tab === 'more') return drawMore();
}

// 데스크톱 화면의 함수가 돌고 나면 휴대폰 화면도 새로 그린다
function after(name, fn) {
  const run = window[name];
  if (typeof run !== 'function') throw new Error(name + ' 을(를) 찾지 못했어요');
  window[name] = function (...a) {
    const r = run.apply(this, a);
    fn(...a);
    return r;
  };
}

export function initPhone(phone) {
  PHONE = phone;
  body.dataset.tab = 'today';
  buildToday();
  $('#app').append(buildCal(), buildList(),
    el('section', { id: 'pg-more', class: 'page', 'aria-label': '설정' }, el('header', { class: 'pg-head' }, el('h1', { text: '설정' })), el('div', { id: 'more-body' })),
    el('nav', { id: 'tabs', 'aria-label': '메뉴' }, ...TABS.map(([v, t]) => btn({ 'data-to': v, onclick: () => pressTab(v) }, svg(v), el('span', { text: t })))));
  markTab();
  swipe($('#pg-cal'), calShift, () => true);
  buildSettings();
  buildPages();

  const soon = debounce(draw, 60);
  after('renderTree', () => {
    drawHead();
    soon();
  });
  after('renderTodos', soon);
  after('renderTags', soon);
  after('renderSync', () => tab === 'more' && soon());
  after('applyTheme', () => tab === 'more' && soon());
  after('afterOpen', (content, keepScroll) => {
    drawHead();
    if (keepScroll) return;
    $('#main').scrollTop = 0;
    $('#todo-bar').classList.remove('open');
    drawTodoMore();
  });
  // 메모 속 #태그 → 메모 메뉴에서 그 태그만
  const tagSearch = window.tagSearch;
  window.tagSearch = (t) => (PHONE.matches ? showTag(t) : tagSearch(t));
  api.onOpenToday(() => go('today')); // 알림을 눌러 열었을 때
  document.addEventListener('keydown', (e) => {
    if (!PHONE.matches || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.code !== 'KeyF' || document.querySelector('dialog[open]')) return;
    go('list');
    $('#find-q').focus();
  });
  // 저장소가 아주 빨라 첫 메모가 벌써 열려 있으면 여기서 그린다
  if ($('#note-title').textContent) {
    drawHead();
    drawTodoMore();
  }
  phone.addEventListener('change', () => (phone.matches ? drawHead() : go('today')));
}
