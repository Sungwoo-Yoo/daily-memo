'use strict';
/* global readOnlyStop, api, Recur, settings, current, todos, saveTodos, renderTodos, viewDate, dailyDates, noteDate, subNotes, dayLabel, pinned, flush,
   openDaily, openPinned, renderPinned, mdToRich, renderMd, sanitize, el, $, $$, toast, isImeKey, uid, parseYmd,
   addDays, todayStr, WEEK, noteTitle, editor, mdSrc, focusOnOpen, todosFor, imeResume, softKeys, newDay, whyText */
/* exported openRecur, skipRecur, templateFor, renderTags, scheduleRefs, tagSearch, decorateRefs,
   bindRefs, renderBacklinks, openRange, renderExtraSettings, readExtraSettings, bindExtraSettings,
   applyLockSettings, initLock, lockNow, comeBack, initUpdate */
// v1.1 기능: 반복 할 일 · 일일 양식 · 태그 · [[링크]] · 모아보기 · 백업 · 잠금 · 업데이트

// =====================================================================
// 반복 할 일
// =====================================================================
let rules = [];

// 반복 규칙은 언제나 지금 저장된 목록에 대고 고친다 (창을 열어 둔 사이 다른 기기에서 바뀌었을 수 있다). 차례대로 처리한다
let rulesChain = Promise.resolve();
function changeRules(fn) {
  const job = rulesChain.then(async () => {
    const next = fn(await api.recurring.get());
    if (next) await api.recurring.set((rules = next));
    return true;
  }).catch((e) => toast('반복 할 일을 저장하지 못했어요: ' + whyText(e)));
  rulesChain = job;
  return job;
}

async function openRecur() {
  rules = await api.recurring.get();
  renderRecur();
  $('#recur-text').value = '';
  $('#recur-time').value = '';
  $('#recur-dom').value = parseYmd(viewDate()).getDate();
  setRecurDays([parseYmd(viewDate()).getDay()]);
  recurFreqChanged();
  $('#recur-dlg').showModal();
  if (!softKeys()) $('#recur-text').focus();
}

function setRecurDays(days) {
  for (const b of $$('#recur-days button')) b.classList.toggle('on', days.includes(Number(b.dataset.v)));
}

function recurFreqChanged() {
  const f = $('#recur-freq').value;
  $('#recur-days').hidden = f !== 'weekly';
  $('#recur-dom-wrap').hidden = f !== 'monthly';
}

function renderRecur() {
  const ul = $('#recur-list');
  ul.replaceChildren();
  if (!rules.length) {
    ul.append(el('li', { class: 'empty', text: '아직 반복 할 일이 없어요. 아래에 적고 추가해 보세요' }));
    return;
  }
  for (const r of rules) {
    ul.append(
      el('li', { class: 'recur-item' },
        el('span', { class: 'recur-when', text: Recur.describe(r) }),
        el('span', { class: 'recur-text', text: r.text }),
        el('button', { class: 'ghost-btn danger', type: 'button', text: '삭제', onclick: () => deleteRule(r.id) }))
    );
  }
}

async function addRule() {
  if (readOnlyStop()) return;
  const { time: t1, text } = Recur.splitTime($('#recur-text').value);
  if (!text) {
    $('#recur-text').focus();
    return;
  }
  const freq = $('#recur-freq').value;
  const days = $$('#recur-days button.on').map((b) => Number(b.dataset.v));
  if (freq === 'weekly' && !days.length) {
    toast('요일을 하나 이상 골라주세요');
    return;
  }
  const time = Recur.normTime($('#recur-time').value) || t1;
  const rule = {
    id: uid('r'),
    text: text.slice(0, 120),
    freq,
    ...(freq === 'weekly' ? { days } : {}),
    ...(freq === 'monthly' ? { dom: Math.min(31, Math.max(1, Number($('#recur-dom').value) || 1)) } : {}),
    ...(time ? { time } : {}),
    start: viewDate() < todayStr() ? todayStr() : viewDate(),
    skip: [],
    created: Date.now(),
  };
  if (!(await changeRules((list) => [...list, rule]))) return;
  await pullTodos(api.todos.ensure(viewDate()));
  renderTodos();
  renderRecur();
  $('#recur-text').value = '';
  $('#recur-time').value = '';
  $('#recur-text').focus();
  toast(`${Recur.describe(rule)} 반복 할 일을 추가했어요`);
}

async function deleteRule(id) {
  if (readOnlyStop()) return;
  if (!(await changeRules((list) => list.filter((r) => r.id !== id)))) return;
  // 앞으로 남은 (안 끝낸) 것만 지우고 지난 기록은 둔다
  const today = todayStr();
  // eslint-disable-next-line no-global-assign
  todos = todos.filter((t) => !(t.ruleId === id && !t.done && t.date >= today));
  saveTodos();
  renderRecur();
}

// 반복으로 생긴 하루치를 지우면 그 날은 다시 생기지 않게 (on=false: 실행 취소)
function skipRecur(items, on) {
  return changeRules((list) => {
    let changed = false;
    for (const t of items) {
      const r = list.find((x) => x.id === t.ruleId);
      if (!r) continue;
      const skip = new Set(r.skip || []);
      if (on) skip.add(t.date);
      else skip.delete(t.date);
      r.skip = [...skip].sort().slice(-400);
      changed = true;
    }
    return changed && list;
  });
}

function bindRecur() {
  $('#todo-repeat').addEventListener('click', openRecur);
  $('#recur-freq').addEventListener('change', recurFreqChanged);
  $('#recur-days').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (b) b.classList.toggle('on');
  });
  $('#recur-add').addEventListener('click', addRule);
  $('#recur-text').addEventListener('keydown', (e) => {
    if (isImeKey(e)) return; // 한글 조합 확정 Enter 는 무시
    if (e.key === 'Enter') {
      e.preventDefault();
      addRule();
    }
  });
}

// =====================================================================
// 일일 메모 양식
// =====================================================================
function fillTemplate(text, date) {
  const d = parseYmd(date);
  return text
    .replace(/\{\{날짜\}\}/g, `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`)
    .replace(/\{\{요일\}\}/g, WEEK[d.getDay()]);
}

// 비어 있는 오늘(또는 앞으로의) 메모에 넣을 양식. 형식에 맞춰 돌려준다
function templateFor(date, format) {
  const t = settings.template;
  if (!t || !t.enabled || date < todayStr()) return '';
  const day = t.days && t.days[String(parseYmd(date).getDay())];
  const md = fillTemplate(day && day.trim() ? day : t.default || '', date);
  if (!md.trim()) return '';
  return format === 'md' ? md : mdToRich(md);
}

// =====================================================================
// 태그 · [[링크]]
// =====================================================================
const REF_RE = /\[\[([^[\]\n|]{1,80})\]\]|(^|[^\p{L}\p{N}_&#/=?-])#([\p{L}_][\p{L}\p{N}_-]{0,40})/gu;

async function renderTags() {
  const list = await api.index.tags();
  const box = $('#tag-list');
  $('#tags-sec').hidden = !list.length;
  const showAll = box.dataset.all === '1';
  const shown = showAll ? list : list.slice(0, 20);
  const active = $('#search').value.trim().toLowerCase();
  box.replaceChildren(
    ...shown.map(({ tag, count }) =>
      el('button', { type: 'button', class: 'tag-chip' + (active === '#' + tag.toLowerCase() ? ' on' : ''), title: `${count}개 메모`, onclick: () => tagSearch(tag) },
        `#${tag}`, el('span', { class: 'n', text: count })))
  );
  if (list.length > 20) {
    box.append(el('button', { type: 'button', class: 'tag-more', text: showAll ? '접기' : `+${list.length - 20}`, onclick: () => {
      box.dataset.all = showAll ? '0' : '1';
      renderTags();
    } }));
  }
}

function tagSearch(tag) {
  const s = $('#search');
  s.value = s.value.trim().toLowerCase() === '#' + tag.toLowerCase() ? '' : '#' + tag;
  s.dispatchEvent(new Event('input'));
  renderTags();
}

// 저장한 뒤 태그·되돌아오는 링크 목록을 다시 그린다 (자주 하지 않게 묶어서)
let refsTimer = null;
function scheduleRefs() {
  clearTimeout(refsTimer);
  refsTimer = setTimeout(() => {
    renderTags();
    renderBacklinks();
  }, 1500);
}

// 미리보기 HTML 안의 [[링크]] 와 #태그 를 누를 수 있게 바꾼다 (코드·링크 안은 그대로)
function decorateRefs(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest('a, code, pre') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = [];
  while (walker.nextNode()) if (/\[\[|#/.test(walker.currentNode.nodeValue)) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const text = n.nodeValue;
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const m of text.matchAll(REF_RE)) {
      const start = m[1] ? m.index : m.index + m[2].length;
      frag.append(text.slice(last, start));
      if (m[1]) frag.append(el('a', { class: 'wikilink', 'data-link': m[1].trim(), href: '#', text: m[1].trim() }));
      else frag.append(el('a', { class: 'tag', 'data-tag': m[3], href: '#', text: '#' + m[3] }));
      last = m.index + m[0].length;
    }
    if (!last) continue;
    frag.append(text.slice(last));
    n.replaceWith(frag);
  }
  return root;
}

// 글자 위치 off 가 [[...]] 또는 #태그 안이면 그것을 돌려준다
function refAt(text, off) {
  for (const m of text.matchAll(REF_RE)) {
    const start = m[1] ? m.index : m.index + m[2].length;
    const end = m.index + m[0].length;
    if (off >= start && off <= end) return m[1] ? { link: m[1].trim() } : { tag: m[3] };
  }
  return null;
}

async function openLink(name) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(name)) return openDaily(name);
  const low = name.toLowerCase();
  const p = pinned.find((x) => (x.title || '').trim().toLowerCase() === low || x.id === name);
  if (p) return openPinned(p.id);
  if (readOnlyStop()) return;
  if (!(await ask({ title: `"${name}" 메모를 만들까요?`, text: '이 이름의 메모가 아직 없어요. 자주 보는 메모에 새로 만들어요.', ok: '만들기' }))) return;
  await flush({ force: true });
  const n = await api.pinned.write({ id: uid('p'), title: name.slice(0, 80), format: settings.defaultFormat, content: '' });
  // eslint-disable-next-line no-global-assign
  pinned = await api.pinned.list();
  renderPinned();
  return openPinned(n.id);
}

function followRef(ref) {
  if (!ref) return false;
  if (ref.link) openLink(ref.link);
  else tagSearch(ref.tag);
  return true;
}

function bindRefs() {
  // 미리보기 (마크다운, 모아보기)
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a.wikilink, a.tag');
    if (!a || a.closest('#editor')) return;
    e.preventDefault();
    if (a.closest('dialog')) a.closest('dialog').close();
    followRef(a.classList.contains('wikilink') ? { link: a.dataset.link } : { tag: a.dataset.tag });
  });
  // 서식 메모: Ctrl/⌘ + 클릭
  editor.addEventListener('click', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const r = document.caretRangeFromPoint(e.clientX, e.clientY);
    if (!r || r.startContainer.nodeType !== 3) return;
    if (followRef(refAt(r.startContainer.nodeValue, r.startOffset))) e.preventDefault();
  });
  // 마크다운 원문: Ctrl/⌘ + 클릭
  mdSrc.addEventListener('click', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const v = mdSrc.value;
    const pos = mdSrc.selectionStart;
    const ls = v.lastIndexOf('\n', pos - 1) + 1;
    const le = v.indexOf('\n', pos);
    if (followRef(refAt(v.slice(ls, le < 0 ? v.length : le), pos - ls))) e.preventDefault();
  });
}

async function renderBacklinks() {
  const box = $('#backlinks');
  const target = current.kind === 'daily'
    ? { kind: 'daily', date: current.date }
    : { kind: 'pinned', id: current.id, title: $('#pinned-title').value.trim() };
  const key = JSON.stringify(target);
  const list = await api.index.backlinks(target);
  if (JSON.stringify(current.kind === 'daily'
    ? { kind: 'daily', date: current.date }
    : { kind: 'pinned', id: current.id, title: $('#pinned-title').value.trim() }) !== key) return;
  box.hidden = !list.length;
  box.replaceChildren(
    el('div', { class: 'bl-head', text: `이 메모를 언급한 메모 ${list.length}개` }),
    ...list.map((x) => {
      const label = [x.date && dayLabel(x.date), x.kind === 'pinned' && (x.title || '제목 없음')].filter(Boolean).join(' ');
      return el('button', { type: 'button', class: 'bl-item', text: label, onclick: () => (x.kind === 'daily' ? openDaily(x.date) : openPinned(x.id)) });
    })
  );
}

// =====================================================================
// 주간 · 월간 모아보기, 한 해 기록
// =====================================================================
const range = { mode: 'week', anchor: todayStr() };

function rangeDates() {
  const a = parseYmd(range.anchor);
  if (range.mode === 'week') {
    const mon = addDays(range.anchor, -((a.getDay() + 6) % 7));
    return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  }
  const last = new Date(a.getFullYear(), a.getMonth() + 1, 0).getDate();
  const first = `${range.anchor.slice(0, 8)}01`;
  return Array.from({ length: last }, (_, i) => addDays(first, i));
}

let rangeSeq = 0;
// day 를 주면 연 다음 그 날로 내린다
async function openRange(mode, anchor, day) {
  const seq = ++rangeSeq;
  if (mode) range.mode = mode;
  if (anchor) range.anchor = anchor;
  await flush({ force: true });
  if (seq !== rangeSeq) return;
  if (range.mode === 'year') return renderYear(seq);
  const dates = rangeDates();
  const a = parseYmd(range.anchor);
  const f = parseYmd(dates[0]);
  const l = parseYmd(dates[dates.length - 1]);
  $('#range-title').textContent = range.mode === 'week'
    ? `${f.getMonth() + 1}월 ${f.getDate()}일 ~ ${l.getMonth() + 1}월 ${l.getDate()}일`
    : `${a.getFullYear()}년 ${a.getMonth() + 1}월`;
  for (const b of $$('#range-mode button')) b.classList.toggle('on', b.dataset.v === range.mode);
  const body = $('#range-body');
  body.replaceChildren();
  let shown = 0;
  for (const d of dates) {
    const own = todosFor(d).filter((x) => !x.carried);
    const has = dailyDates.has(d);
    const subs = subNotes(d);
    if (!has && !own.length && !subs.length) continue;
    shown++;
    const dt = parseYmd(d);
    const sec = el('section', { class: 'range-day' + (d === todayStr() ? ' today' : ''), 'data-date': d },
      el('h3', {},
        el('button', { type: 'button', class: 'range-date', title: '이 날 메모 열기', onclick: () => {
          $('#range-dlg').close();
          openDaily(d);
        } }, `${dt.getMonth() + 1}월 ${dt.getDate()}일 ${WEEK[dt.getDay()]}요일`)));
    if (own.length) {
      sec.append(el('ul', { class: 'range-todos' },
        ...own.map(({ t, done }) => el('li', { class: done ? 'done' : '' }, done ? '✓ ' : '☐ ', t.time ? `${t.time} ` : '', t.text))));
    }
    for (const p of [...(has ? [null] : []), ...subs]) {
      const r = p ? await api.pinned.read(p.id) : await api.daily.read(d);
      if (seq !== rangeSeq) return; // 그 사이 다른 주·달로 넘겼다
      if (!r) continue;
      if (p) {
        sec.append(el('h4', {}, el('button', { type: 'button', class: 'range-date', title: '이 메모 열기', onclick: () => {
          $('#range-dlg').close();
          openPinned(p.id);
        } }, r.title || '제목 없음')));
      }
      const doc = el('div', { class: 'doc range-doc' });
      if (r.format === 'md') doc.innerHTML = renderMd(r.content);
      else doc.innerHTML = sanitize(r.content);
      doc.querySelectorAll('[contenteditable]').forEach((x) => x.removeAttribute('contenteditable'));
      doc.querySelectorAll('input').forEach((x) => (x.disabled = true));
      decorateRefs(doc);
      sec.append(doc);
    }
    body.append(sec);
  }
  if (!shown) body.append(el('div', { class: 'empty', text: '이 기간에는 메모나 할 일이 없어요. 위의 화살표로 다른 기간을 볼 수 있어요' }));
  if (!$('#range-dlg').open) $('#range-dlg').showModal();
  body.scrollTop = 0;
  const to = day && body.querySelector(`[data-date="${day}"]`);
  if (to) to.scrollIntoView({ block: 'start' });
}

// 쓴 글자 수 → 진하기 1~4 (사진만 있어도 1)
const yearLevel = (chars) => (chars >= 800 ? 4 : chars >= 300 ? 3 : chars >= 100 ? 2 : 1);

async function renderYear(seq) {
  const year = range.anchor.slice(0, 4);
  const stats = await api.index.year(year);
  if (seq !== rangeSeq) return;
  const today = todayStr();
  $('#range-title').textContent = `${Number(year)}년`;
  for (const b of $$('#range-mode button')) b.classList.toggle('on', b.dataset.v === 'year');
  const days = Object.keys(stats).sort();
  let run = 0;
  let best = 0;
  days.forEach((d, i) => {
    run = i && addDays(days[i - 1], 1) === d ? run + 1 : 1;
    best = Math.max(best, run);
  });
  const sum = (k) => days.reduce((n, d) => n + stats[d][k], 0).toLocaleString();
  const months = Array.from({ length: 12 }, (_, m) => {
    const first = `${year}-${String(m + 1).padStart(2, '0')}-01`;
    const count = new Date(Number(year), m + 1, 0).getDate();
    const grid = el('div', { class: 'year-days' });
    for (let i = 0; i < count; i++) {
      const d = addDays(first, i);
      const s = stats[d];
      const label = `${m + 1}월 ${i + 1}일 (${WEEK[parseYmd(d).getDay()]}) ` + (s ? `메모 ${s.notes}개, ${s.chars.toLocaleString()}자` : '메모 없음');
      const cell = el('button', { type: 'button', tabindex: -1, class: 'year-day' + (s ? ` l${yearLevel(s.chars)}` : '') + (d === today ? ' today' : '') + (d > today ? ' later' : ''), 'data-date': d, title: label, 'aria-label': label });
      if (!i) cell.style.gridColumnStart = parseYmd(d).getDay() + 1;
      grid.append(cell);
    }
    return el('section', { class: 'year-month' },
      el('h3', {}, el('button', { type: 'button', class: 'range-date', title: '이 달 메모 이어서 보기', onclick: () => openRange('month', first) }, `${m + 1}월`)), grid);
  });
  const box = el('div', { class: 'year-months', onclick: (e) => {
    const b = e.target.closest('.year-day');
    if (!b) return;
    const d = b.dataset.date;
    // 좁은 화면에서는 칸이 작아 옆 날을 누르기 쉽다 → 그 달을 펼쳐 그 날을 보여 준다
    if (window.matchMedia('(max-width: 760px)').matches) return openRange('month', d, d);
    $('#range-dlg').close();
    openDaily(d);
  } }, ...months);
  const body = $('#range-body');
  body.replaceChildren(
    el('p', { class: 'year-sum', text: days.length
      ? `${days.length}일 동안 메모 ${sum('notes')}개, ${sum('chars')}자를 썼어요.` + (best > 1 ? ` 가장 길게 이어 쓴 건 ${best}일이에요.` : '')
      : '이 해에는 아직 메모가 없어요. 메모를 쓴 날이 여기에 칠해져요.' }),
    box,
    el('div', { class: 'year-legend', 'aria-hidden': 'true' }, '적게', ...['', ' l1', ' l2', ' l3', ' l4'].map((c) => el('span', { class: 'year-day' + c })), '많이'));
  if (!$('#range-dlg').open) $('#range-dlg').showModal();
  body.scrollTop = 0;
}

function shiftRange(n) {
  const a = parseYmd(range.anchor);
  if (range.mode === 'week') range.anchor = addDays(range.anchor, 7 * n);
  else if (range.mode === 'year') {
    const y = a.getFullYear() + n;
    range.anchor = todayStr().startsWith(`${y}-`) ? todayStr() : `${y}-01-01`;
  }
  else range.anchor = `${new Date(a.getFullYear(), a.getMonth() + n, 1).getFullYear()}-${String(new Date(a.getFullYear(), a.getMonth() + n, 1).getMonth() + 1).padStart(2, '0')}-01`;
  openRange();
}

function bindRange() {
  $('#btn-range').addEventListener('click', () => openRange(range.mode, noteDate(current) || todayStr()));
  $('#range-mode').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (b) openRange(b.dataset.v);
  });
  $('#range-prev').addEventListener('click', () => shiftRange(-1));
  $('#range-next').addEventListener('click', () => shiftRange(1));
}

// =====================================================================
// 설정 창: 알림 · 양식 · 백업 · 잠금 · 업데이트
// =====================================================================
let tplTab = 'default';
let lockEditing = false;

function fmtDateTime(ts) {
  if (!ts) return '아직 없음';
  const d = new Date(ts);
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function renderExtraSettings(draft) {
  $('#set-alarms').checked = draft.alarms;
  // 양식
  $('#set-tpl-on').checked = draft.template.enabled;
  $('#tpl-opts').classList.toggle('disabled', !draft.template.enabled);
  for (const b of $$('#set-tpl-tab button')) {
    const v = b.dataset.v;
    b.classList.toggle('on', v === tplTab);
    b.classList.toggle('has', v !== 'default' && !!(draft.template.days[v] || '').trim());
  }
  $('#set-tpl-text').value = tplTab === 'default' ? draft.template.default : draft.template.days[tplTab] || '';
  $('#set-tpl-text').placeholder = tplTab === 'default' ? '## 오늘의 목표\n\n## 메모' : '비워 두면 기본 양식을 써요';
  // 백업
  $('#set-bk-on').checked = draft.backup.enabled;
  $('#bk-opts').classList.toggle('disabled', !draft.backup.enabled);
  $('#set-bk-dir').textContent = draft.backup.dir || '선택 안 됨';
  $('#set-bk-dir').title = draft.backup.dir || '';
  $('#set-bk-keep').value = String(draft.backup.keep);
  $('#set-bk-last').textContent = `마지막 백업: ${fmtDateTime(settings.backup.last)}`;
  // 잠금
  $('#set-lock-on').checked = draft.lock.enabled;
  $('#lock-opts').classList.toggle('disabled', !draft.lock.enabled);
  const needPin = draft.lock.enabled && (!settings.lock.hasPin || lockEditing);
  $('#lock-pin-row').hidden = !needPin;
  $('#set-lock-change').hidden = !(draft.lock.enabled && settings.lock.hasPin && !lockEditing);
  $('#set-lock-idle').value = String(draft.lock.idleMin);
  // 업데이트
  $('#set-update-auto').checked = draft.autoUpdate;
  $('#set-version').textContent = `현재 버전 ${settings.version}`;
  $('#set-update-note').hidden = settings.canAutoInstall;
  // 맥에서 저절로 못 바꾸는 까닭을 알면, 그것과 고치는 방법을 알려 준다
  const why = {
    outside: '받은 설치 파일 안에서 바로 연 앱은 저절로 업데이트할 수 없어요. 앱을 끄고 Daily Memo 를 응용 프로그램 폴더로 옮긴 뒤 거기서 열어 주세요.',
    permission:
      '지금 쓰는 Mac 계정에는 이 앱을 새 버전으로 바꿀 권한이 없어서, 새 버전이 나오면 다운로드 페이지를 열어 드려요. Finder 의 이동 → 홈 안에 Applications 폴더를 만들고 앱을 거기로 옮기면 저절로 업데이트돼요.',
  }[settings.updateBlock];
  if (why) $('#set-update-note').textContent = why;
}

function readExtraSettings(draft) {
  draft.alarms = $('#set-alarms').checked;
  draft.template.enabled = $('#set-tpl-on').checked;
  const v = $('#set-tpl-text').value;
  if (tplTab === 'default') draft.template.default = v;
  else draft.template.days = { ...draft.template.days, [tplTab]: v };
  draft.backup.enabled = $('#set-bk-on').checked;
  draft.backup.keep = Number($('#set-bk-keep').value);
  draft.lock.enabled = $('#set-lock-on').checked;
  draft.lock.idleMin = Number($('#set-lock-idle').value);
  draft.autoUpdate = $('#set-update-auto').checked;
}

// ---------------------------------------------------------------- 안 쓰는 이미지 정리
let imgFound = null;
const imgSize = (n) => (n < 1024 * 1024 ? Math.max(n ? 1 : 0, Math.round(n / 1024)) + 'KB' : (n / 1024 / 1024).toFixed(1) + 'MB');

function renderImages() {
  const { unused, history } = imgFound;
  const withHist = history.count > 0 && $('#img-hist').checked;
  const count = unused.count + (withHist ? history.count : 0);
  const bytes = unused.bytes + (withHist ? history.bytes : 0);
  $('#img-result').hidden = false;
  $('#img-found').textContent = unused.count
    ? `안 쓰는 이미지 ${unused.count}개 (${imgSize(unused.bytes)})를 찾았어요.`
    : history.count ? '어디에도 안 쓰는 이미지는 없어요.' : '지울 이미지가 없어요.';
  $('#img-hist-row').hidden = $('#img-hist-hint').hidden = !history.count;
  $('#img-hist-text').textContent = `예전 기록에만 남은 이미지 ${history.count}개도 지우기 (${imgSize(history.bytes)})`;
  $('#img-clean').hidden = !count;
  $('#img-clean').textContent = `이미지 ${count}개 지우기 (${imgSize(bytes)})`;
}

async function scanUnused(btn) {
  btn.disabled = true;
  try {
    const r = await api.images.scan();
    if (!r.ok) return toast(r.error);
    imgFound = r;
    $('#img-hist').checked = false;
    renderImages();
  } finally {
    btn.disabled = false;
  }
}

async function cleanUnused(btn) {
  const history = imgFound.history.count > 0 && $('#img-hist').checked;
  const n = imgFound.unused.count + (history ? imgFound.history.count : 0);
  const where = settings.cloud && settings.cloud.enabled ? '이 기기와 클라우드에서 지워지고, ' : '';
  if (!(await ask({ title: `이미지 ${n}개를 지울까요?`, text: `${where}되돌릴 수 없어요.`, ok: '지우기', danger: true }))) return;
  btn.disabled = true;
  try {
    const r = await api.images.clean({ history });
    if (!r.ok) return toast(r.error);
    toast(r.left ? `이미지 ${r.count}개를 지웠어요. ${r.left}개는 지우지 못했으니 잠시 뒤 다시 해 주세요.` : `이미지 ${r.count}개를 지웠어요 (${imgSize(r.bytes)})`);
    await scanUnused($('#img-scan'));
  } finally {
    btn.disabled = false;
  }
}

function resetExtraSettings() {
  tplTab = 'default';
  lockEditing = false;
  $('#set-lock-pin').value = '';
  $('#set-lock-pin2').value = '';
  $('#set-bk-result').textContent = '';
  $('#img-result').hidden = true;
  $('#set-update-status').textContent = '';
}

// 저장 전에 PIN 을 확인한다. 문제가 있으면 안내 글을 돌려준다
const lockNeedsPin = (draft) => draft.lock.enabled && (!settings.lock.hasPin || lockEditing);
function checkLockSettings(draft) {
  if (!lockNeedsPin(draft)) return '';
  const p1 = $('#set-lock-pin').value;
  if (!/^\d{4,12}$/.test(p1)) return 'PIN 은 숫자 4~12자리로 정해 주세요.';
  if (p1 !== $('#set-lock-pin2').value) return '두 PIN 이 서로 달라요. 다시 입력해 주세요.';
  return '';
}
async function applyLockSettings(draft) {
  if (!draft.lock.enabled) {
    if (settings.lock.hasPin) await api.lock.clear();
    return '';
  }
  if (!lockNeedsPin(draft)) return '';
  const r = await api.lock.set($('#set-lock-pin').value);
  return r.ok ? '' : r.error;
}

function bindExtraSettings(getDraft, rerender) {
  const re = () => {
    readExtraSettings(getDraft());
    rerender();
  };
  for (const id of ['#set-tpl-on', '#set-bk-on', '#set-lock-on']) $(id).addEventListener('change', re);
  $('#set-tpl-tab').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    readExtraSettings(getDraft());
    tplTab = b.dataset.v;
    rerender();
  });
  $('#set-bk-pick').addEventListener('click', async () => {
    const dir = await api.pickFolder('백업 폴더 선택');
    if (!dir) return;
    readExtraSettings(getDraft());
    getDraft().backup.dir = dir;
    rerender();
  });
  $('#set-bk-now').addEventListener('click', async () => {
    readExtraSettings(getDraft());
    const d = getDraft().backup;
    const out = $('#set-bk-result');
    out.className = 'hint';
    out.textContent = '백업하는 중…';
    const r = await api.backup.now({ dir: d.dir, keep: d.keep });
    if (r.ok) {
      settings.backup.last = r.last;
      out.className = 'hint ok';
      out.textContent = `백업했어요 · 파일 ${r.files}개, ${(r.bytes / 1024 / 1024).toFixed(1)}MB`;
      $('#set-bk-last').textContent = `마지막 백업: ${fmtDateTime(r.last)}`;
    } else {
      out.className = 'hint err';
      out.textContent = r.error;
    }
  });
  $('#set-bk-open').addEventListener('click', () => {
    const d = getDraft().backup.dir;
    if (d) api.backup.open(d);
    else toast('백업 폴더를 먼저 골라주세요');
  });
  $('#set-lock-change').addEventListener('click', () => {
    lockEditing = true;
    re();
    $('#set-lock-pin').focus();
  });
  $('#set-update-check').addEventListener('click', async () => {
    $('#set-update-status').textContent = '확인하는 중…';
    const st = await api.update.check();
    showUpdateStatus(st);
  });
}

// =====================================================================
// 앱 잠금 (화면만 가린다. 메모 파일은 암호화되지 않음)
// =====================================================================
let locked = false;
let lastActive = Date.now();

function lockNow() {
  if (!settings.lock.enabled || !settings.lock.hasPin || locked) return;
  locked = true;
  flush({ force: true });
  for (const d of $$('dialog[open]')) d.close('cancel');
  document.body.classList.add('locked');
  $('#lock-screen').hidden = false;
  $('#lock-msg').textContent = '';
  $('#lock-pin').value = '';
  setTimeout(() => $('#lock-pin').focus(), 50);
}

async function tryUnlock() {
  const pin = $('#lock-pin').value;
  if (!pin) return;
  const r = await api.lock.verify(pin);
  if (r.ok) {
    locked = false;
    lastActive = Date.now();
    document.body.classList.remove('locked');
    $('#lock-screen').hidden = true;
    $('#lock-pin').value = '';
    if (!clResumeCode()) focusOnOpen();
  } else {
    $('#lock-pin').value = '';
    $('#lock-msg').textContent = r.wait ? `너무 많이 틀렸어요. ${r.wait}초 뒤에 다시 해주세요` : 'PIN 이 맞지 않아요';
    $('#lock-box').classList.remove('shake');
    void $('#lock-box').offsetWidth;
    $('#lock-box').classList.add('shake');
  }
}

// 앱으로 돌아왔을 때와 건드리는 순간: 오래 비웠으면 잠그고, 날이 바뀌었으면 새 날의 메모를 연다.
// 타이머만 믿을 수 없다: 휴대폰은 앱을 내리면, PC 는 절전하면 타이머도 멈춘다. 다음 날 돌아와 바로 건드리면 "방금 쓴 것" 이 되어 잠기지 않는다
function comeBack() {
  const m = Number(settings.lock.idleMin) || 0;
  if (m > 0 && Date.now() - lastActive > m * 60 * 1000) lockNow();
  newDay();
}

function initLock() {
  const touch = () => {
    comeBack();
    if (!locked) lastActive = Date.now();
  };
  for (const ev of ['keydown', 'pointerdown', 'mousemove', 'wheel', 'touchstart', 'touchmove', 'input']) window.addEventListener(ev, touch, { capture: true, passive: true });
  // 잠겨 있으면 PIN 입력칸 말고는 키 입력을 막는다 (단축키 포함)
  window.addEventListener('keydown', (e) => {
    if (locked && e.target !== $('#lock-pin')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      $('#lock-pin').focus();
    }
  }, true);
  $('#lock-pin').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !isImeKey(e)) {
      e.preventDefault();
      tryUnlock();
    }
  });
  $('#lock-go').addEventListener('click', tryUnlock);
  setInterval(comeBack, 5 * 1000);
  document.addEventListener('visibilitychange', () => document.hidden || comeBack());
  window.addEventListener('focus', comeBack);
  if (!imeResume) lockNow(); // 켜져 있으면 시작하자마자 잠근다 (한글 입력 복구로 방금 새로 고친 경우는 제외)
}

// =====================================================================
// 업데이트 알림
// =====================================================================
function showUpdateStatus(st) {
  const out = $('#set-update-status');
  const msg = {
    unsupported: '개발 모드에서는 업데이트를 확인하지 않아요',
    store: 'Microsoft Store 에서 자동으로 업데이트돼요',
    checking: '확인하는 중…',
    latest: '최신 버전이에요',
    available: `새 버전 ${st.version} 이 있어요 — 위쪽 알림에서 다운로드 페이지를 열 수 있어요`,
    downloading: `새 버전 ${st.version || ''} 내려받는 중${st.percent ? ` (${st.percent}%)` : ''}`,
    ready: st.admin
      ? `새 버전 ${st.version} 준비됨 — 위쪽 알림의 "다시 시작해서 업데이트" 를 누르면 설치돼요`
      : `새 버전 ${st.version} 준비됨 — 다시 시작하면 설치돼요`,
    error: `확인하지 못했어요. ${st.error || ''}`,
  }[st.state];
  if (out && msg) out.textContent = msg;
  const bar = $('#update-bar');
  if (st.state === 'ready' || st.state === 'available' || st.state === 'downloading') {
    if (st.version && bar.dataset.dismissed === st.version) return;
    bar.dataset.version = st.version || '';
    const btn = $('#update-go');
    if (st.state === 'downloading') {
      // 받는 동안에도 보여 준다 (다 받으면 "다시 시작해서 업데이트" 로 바뀜)
      $('#update-text').textContent = `새 버전 ${st.version || ''} 받는 중${st.percent ? ` (${st.percent}%)` : '…'} — 다 받으면 알려 드려요.`;
      btn.hidden = true;
    } else {
      $('#update-text').textContent = st.state !== 'ready'
        ? `새 버전 ${st.version} 이 나왔어요.`
        : st.installing
          ? st.admin
            ? '설치하는 중… 관리자 비밀번호 창이 뜨면 입력해 주세요.'
            : '설치하는 중… 잠시 뒤 앱이 다시 켜져요.'
          : st.installError
          ? `설치하지 못했어요. ${st.installError}. 다시 시도하려면 버튼을 누르세요.`
          : st.admin
            ? `새 버전 ${st.version} 을 내려받았어요. 버튼을 누르면 관리자 비밀번호를 한 번 묻고 설치한 뒤 다시 시작해요.`
            : `새 버전 ${st.version} 을 내려받았어요. 지금 다시 시작하거나, 앱을 완전히 종료(${api.platform === 'darwin' ? '⌘Q' : '트레이 아이콘 → 종료'})하면 설치돼요.`;
      btn.hidden = false;
      btn.disabled = !!st.installing;
      btn.textContent = st.state === 'ready' ? '다시 시작해서 업데이트' : '다운로드 페이지 열기';
      btn.dataset.action = st.state;
    }
    bar.hidden = false;
  } else if (st.state === 'error' && $('#update-go').hidden) bar.hidden = true; // 받다가 끊겼다. 나중에 저절로 다시 받는다
}

// 리눅스에서 시스템 비밀번호 창(polkit 인증 에이전트)이 없을 때: 앱이 직접 sudo 비밀번호를 받는다 (저장 안 함)
function askSudo(bad) {
  const dlg = $('#sudo-dlg');
  $('#sudo-err').hidden = !bad;
  $('#sudo-pw').value = '';
  $('#sudo-go').disabled = false;
  if (!dlg.open) dlg.showModal();
  $('#sudo-pw').focus();
}
function bindSudo() {
  $('#sudo-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pw = $('#sudo-pw').value;
    if (!pw) return $('#sudo-pw').focus();
    $('#sudo-go').disabled = true;
    $('#update-text').textContent = '설치하는 중…';
    const r = await api.update.install({ password: pw });
    $('#sudo-pw').value = '';
    if (r && r.askPassword) return askSudo(!!r.badPassword);
    $('#sudo-dlg').close();
    if (!r) api.update.state().then((st) => st.supported && showUpdateStatus(st));
  });
}

function initUpdate() {
  bindSudo();
  api.update.onStatus(showUpdateStatus);
  api.update.state().then((st) => st.supported && showUpdateStatus(st));
  $('#update-go').addEventListener('click', async () => {
    if ($('#update-go').dataset.action === 'ready') {
      $('#update-go').disabled = true;
      $('#update-text').textContent = '저장하고 설치하는 중…';
      const r = await api.update.install();
      $('#update-go').disabled = false;
      if (r && r.askPassword) askSudo(false);
      else if (!r) api.update.state().then((st) => st.supported && showUpdateStatus(st));
    } else api.update.open();
  });
  $('#update-close').addEventListener('click', () => {
    const bar = $('#update-bar');
    bar.dataset.dismissed = bar.dataset.version;
    bar.hidden = true;
  });
  api.backup.onDone(({ last }) => {
    settings.backup.last = last;
  });
}

function initExtras() {
  $('#img-scan').addEventListener('click', (e) => scanUnused(e.currentTarget));
  $('#img-hist').addEventListener('change', renderImages);
  $('#img-clean').addEventListener('click', (e) => cleanUnused(e.currentTarget));
  bindRecur();
  bindRefs();
  bindRange();
  initLock();
  initUpdate();
}
/* exported initExtras, resetExtraSettings */
