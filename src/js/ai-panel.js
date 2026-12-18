'use strict';
/* global api, settings, current, note, flush, isMd, mdSrc, editor, todos, saveTodos, todosFor, todoDate,
   dailyDates, renderCalendar, renderTree, pinned, renderPinned, setContent, markDirty, updateCount, renderPreview,
   noteTitle, isEditorBlank, getContent, htmlToMd, mdToRich, renderMd, uid, el, $, toast, isImeKey, todayStr,
   parseYmd, openSettings, sanitize */
/* exported aiInit, aiToggle, aiApplySettings, renderAiSettings, readAiSettings, bindAiSettings, aiPatch, resetAiSettings */
// AI 도우미 패널: 대화, 도구 실행(메모·할 일), 쓰기 전 확인

const AI = {
  history: [],
  runId: null,
  busy: false,
  allowAll: false, // 이 대화에서 쓰기 허용
  selection: '',
  liveBubble: null,
  liveText: '',
};

const TOOL_LABEL = {
  get_current_note: '지금 메모 읽기',
  list_notes: '메모 목록 보기',
  read_note: '메모 읽기',
  search_notes: '메모 검색',
  append_to_current_note: '지금 메모에 덧붙이기',
  replace_current_note: '지금 메모 다시 쓰기',
  write_daily_note: '날짜 메모 쓰기',
  create_pinned_note: '자주 보는 메모 만들기',
  list_todos: '할 일 보기',
  add_todo: '할 일 추가',
  set_todo_done: '할 일 완료 표시',
};

const QUICK = [
  ['요약', '지금 열린 메모를 핵심만 3~5줄로 요약해줘.'],
  ['할 일 뽑기', '지금 메모에서 해야 할 일을 찾아서 할 일 목록에 추가해줘. 이미 있는 할 일은 빼고.'],
  ['다듬기', '지금 메모의 맞춤법과 문장을 자연스럽게 다듬어서 메모를 바꿔줘. 내용과 구조는 유지해.'],
  ['이번 주 정리', '이번 주(월요일부터 오늘까지) 날짜 메모와 할 일을 읽고, 한 일과 남은 일을 정리해줘.'],
];

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const needDate = (s) => {
  if (!isDate(s)) throw new Error(`날짜는 YYYY-MM-DD 형식이어야 합니다: ${s}`);
  return s;
};
const toMd = (content, format) => (format === 'md' ? content || '' : htmlToMd(content || ''));
const fromMd = (md, format) => (format === 'md' ? md : mdToRich(md));
const clip = (s, n = 20000) => (s.length > n ? s.slice(0, n) + `\n…(${s.length - n}자 생략)` : s);

// =====================================================================
// 도구 실행
// =====================================================================
async function currentMarkdown() {
  await flush({ force: true });
  if (isEditorBlank()) return '';
  return isMd() ? mdSrc.value : htmlToMd(editor.innerHTML);
}

function currentInfo() {
  return current.kind === 'daily'
    ? { kind: 'daily', date: current.date, title: noteTitle() }
    : { kind: 'pinned', id: current.id, title: noteTitle() };
}

// 지금 열린 메모 끝에 덧붙이기 (편집기에 직접 넣어서 편집 중인 내용과 충돌하지 않게)
function appendToEditor(md) {
  if (isMd()) {
    const v = mdSrc.value;
    mdSrc.value = v + (v && !v.endsWith('\n') ? '\n\n' : v ? '\n' : '') + md.replace(/\n*$/, '\n');
    renderPreview();
  } else {
    editor.insertAdjacentHTML('beforeend', mdToRich(md));
  }
  updateCount();
  markDirty();
}

async function replaceEditor(md) {
  await flush({ force: true });
  const top = $('#editor-wrap').scrollTop;
  setContent(fromMd(md, note.format), note.format);
  $('#editor-wrap').scrollTop = top;
  markDirty();
  await flush({ force: true, forceSnapshot: true }); // 바꾸기 전 내용은 버전 기록에 남는다
}

function markDaily(date, hasContent) {
  if (hasContent === dailyDates.has(date)) return;
  if (hasContent) dailyDates.add(date);
  else dailyDates.delete(date);
  renderCalendar();
  renderTree();
}

const TOOLS = {
  async get_current_note() {
    const md = await currentMarkdown();
    return { ...currentInfo(), format: note.format === 'md' ? 'markdown' : 'rich', markdown: clip(md) };
  },

  async list_notes({ from, to } = {}) {
    let dates = await api.daily.list(); // 최신순
    if (from) dates = dates.filter((d) => d >= from);
    if (to) dates = dates.filter((d) => d <= to);
    const total = dates.length;
    dates = dates.slice(0, 120);
    const prev = await api.daily.previews(dates);
    const list = await api.pinned.list();
    return {
      daily: dates.map((d) => ({ date: d, preview: prev[d] || '' })),
      daily_total: total,
      pinned: list.map((p) => ({ id: p.id, title: p.title })),
    };
  },

  async read_note({ date, pinned_id } = {}) {
    if (date) {
      needDate(date);
      if (current.kind === 'daily' && current.date === date) return { date, markdown: clip(await currentMarkdown()) };
      const r = await api.daily.read(date);
      return { date, markdown: clip(toMd(r.content, r.format)), empty: !r.content };
    }
    if (pinned_id) {
      if (current.kind === 'pinned' && current.id === pinned_id) {
        return { id: pinned_id, title: noteTitle(), markdown: clip(await currentMarkdown()) };
      }
      const n = await api.pinned.read(pinned_id);
      if (!n) throw new Error('그런 메모가 없습니다');
      return { id: n.id, title: n.title, markdown: clip(toMd(n.content, n.format)) };
    }
    throw new Error('date 나 pinned_id 중 하나를 주세요');
  },

  async search_notes({ query }) {
    const q = String(query || '').trim();
    if (!q) throw new Error('찾을 낱말이 비어 있습니다');
    await flush({ force: true });
    const daily = (await api.daily.search(q)).slice(0, 40);
    const found = [];
    const low = q.toLowerCase();
    for (const p of await api.pinned.list()) {
      const n = await api.pinned.read(p.id);
      const text = n ? toMd(n.content, n.format) : '';
      const i = text.toLowerCase().indexOf(low);
      if (i >= 0 || (p.title || '').toLowerCase().includes(low)) {
        found.push({ id: p.id, title: p.title, snippet: i >= 0 ? text.slice(Math.max(0, i - 30), i + q.length + 60) : '' });
      }
    }
    return { daily, pinned: found };
  },

  async append_to_current_note({ markdown }) {
    if (!markdown) throw new Error('내용이 비어 있습니다');
    appendToEditor(String(markdown));
    await flush({ force: true });
    return { ok: true, note: currentInfo() };
  },

  async replace_current_note({ markdown }) {
    if (markdown == null) throw new Error('내용이 없습니다');
    await replaceEditor(String(markdown));
    return { ok: true, note: currentInfo(), note_text: '이전 내용은 버전 기록에서 되돌릴 수 있습니다' };
  },

  async write_daily_note({ date, markdown, mode = 'append' }) {
    needDate(date);
    if (!markdown && mode !== 'replace') throw new Error('내용이 비어 있습니다');
    if (current.kind === 'daily' && current.date === date) {
      if (mode === 'replace') await replaceEditor(String(markdown || ''));
      else {
        appendToEditor(String(markdown));
        await flush({ force: true });
      }
      return { ok: true, date };
    }
    if (mode === 'replace') {
      const cur = await api.daily.read(date);
      const format = cur.format || settings.defaultFormat;
      const r = await api.daily.write(date, fromMd(String(markdown || ''), format), format, {
        baseHash: cur.hash, base: cur.content, forceSnapshot: true,
      });
      markDaily(date, r.content !== '');
    } else {
      const md = String(markdown);
      const r = await api.daily.append(date, { html: mdToRich(md), md: md.replace(/\n*$/, '\n') });
      markDaily(date, !!r.content);
    }
    return { ok: true, date };
  },

  async create_pinned_note({ title, markdown }) {
    const format = settings.defaultFormat;
    const n = await api.pinned.write({
      id: uid('p'), title: String(title || '새 메모').slice(0, 80), format, content: fromMd(String(markdown || ''), format),
    });
    // eslint-disable-next-line no-global-assign
    pinned = await api.pinned.list();
    renderPinned();
    return { ok: true, id: n.id };
  },

  async list_todos({ date } = {}) {
    if (date) {
      needDate(date);
      return todosFor(date).map(({ t, done, carried, from }) => ({
        id: t.id, text: t.text, done, ...(carried ? { carried_from: from } : {}),
      }));
    }
    return todos.map((t) => ({ id: t.id, text: t.text, done: !!t.done, date: todoDate(t) }));
  },

  async add_todo({ text, date }) {
    text = String(text || '').trim().slice(0, 120);
    if (!text) throw new Error('할 일 내용이 비어 있습니다');
    const d = date ? needDate(date) : todayStr();
    const t = { id: uid('t'), text, done: false, date: d, created: Date.now() };
    todos.push(t);
    saveTodos();
    return { ok: true, id: t.id, date: d };
  },

  async set_todo_done({ id, done }) {
    const t = todos.find((x) => x.id === id);
    if (!t) throw new Error('그런 할 일이 없습니다. list_todos 로 id 를 확인하세요');
    t.done = !!done;
    t.doneAt = t.done ? Date.now() : null;
    t.doneDate = t.done ? todayStr() : null;
    saveTodos();
    return { ok: true };
  },
};

function describeCall(name, a = {}) {
  const short = (s, n = 60) => {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n) + '…' : s;
  };
  switch (name) {
    case 'append_to_current_note': return `"${noteTitle()}"에 덧붙이기`;
    case 'replace_current_note': return `"${noteTitle()}" 전체를 새 내용으로 바꾸기`;
    case 'write_daily_note': return `${a.date} 메모에 ${a.mode === 'replace' ? '전체 바꾸기' : '덧붙이기'}`;
    case 'create_pinned_note': return `자주 보는 메모 "${short(a.title, 40)}" 만들기`;
    case 'add_todo': return `할 일 추가: ${short(a.text)}${a.date && a.date !== todayStr() ? ` (${a.date})` : ''}`;
    case 'set_todo_done': {
      const t = todos.find((x) => x.id === a.id);
      return `할 일 ${a.done ? '완료' : '완료 취소'}: ${short(t ? t.text : a.id)}`;
    }
    case 'read_note': return `${TOOL_LABEL[name]}: ${a.date || short(a.pinned_id)}`;
    case 'search_notes': return `${TOOL_LABEL[name]}: "${short(a.query, 30)}"`;
    case 'list_todos': return `${TOOL_LABEL[name]}${a.date ? `: ${a.date}` : ''}`;
    default: return TOOL_LABEL[name] || name;
  }
}

// 쓰기 전에 대화창 안에서 확인 받기
function askPermission(name, args) {
  return new Promise((resolve) => {
    const body = args.markdown ? el('div', { class: 'ai-preview doc' }) : null;
    if (body) body.innerHTML = renderMd(args.markdown.length > 1500 ? args.markdown.slice(0, 1500) + '\n\n…' : args.markdown);
    const done = (v, label) => {
      card.classList.add('answered');
      btns.replaceChildren(el('span', { class: 'hint', text: label }));
      resolve(v);
    };
    const btns = el('div', { class: 'ai-confirm-btns' },
      el('button', { class: 'primary-btn', type: 'button', text: '허용', onclick: () => done(true, '허용함') }),
      el('button', { class: 'ghost-btn', type: 'button', text: '거절', onclick: () => done(false, '거절함') }),
      el('button', { class: 'ghost-btn', type: 'button', text: '이 대화에서 모두 허용', onclick: () => { AI.allowAll = true; done(true, '이 대화에서 모두 허용'); } }));
    const card = el('div', { class: 'ai-confirm' },
      el('div', { class: 'ai-confirm-title', text: '✋ ' + describeCall(name, args) }),
      body, btns);
    logAppend(card);
    btns.querySelector('.primary-btn').focus();
  });
}

async function runTool({ name, args, write, confirm }) {
  const fn = TOOLS[name];
  if (!fn) throw new Error(`없는 도구: ${name}`);
  args = args && typeof args === 'object' ? args : {};
  if (write && confirm && !AI.allowAll) {
    const okd = await askPermission(name, args);
    if (!okd) throw new Error('사용자가 이 작업을 거절했습니다. 다른 방법을 묻거나 그대로 답하세요.');
  }
  return fn(args);
}

// =====================================================================
// 화면
// =====================================================================
const log = () => $('#ai-log');
function logAppend(node) {
  const l = log();
  const stick = l.scrollHeight - l.scrollTop - l.clientHeight < 60;
  l.append(node);
  if (stick || node.classList.contains('ai-confirm') || node.classList.contains('user')) l.scrollTop = l.scrollHeight;
}

function providerCfg(p = settings.ai.provider) {
  return settings.ai.providers[p] || {};
}
function ready(p = settings.ai.provider) {
  const c = providerCfg(p);
  return p === 'compat' ? !!(c.baseUrl && c.model) : !!c.hasKey;
}

function renderHead() {
  const sel = $('#ai-provider');
  sel.replaceChildren(
    ...Object.entries(settings.aiProviders).map(([k, p]) =>
      el('option', { value: k, text: p.label.replace(/ \(.*\)$/, '') + (ready(k) ? '' : ' (설정 필요)') }))
  );
  sel.value = settings.ai.provider;
  const c = providerCfg();
  $('#ai-model').textContent = c.model ? `모델: ${c.model}` : '모델을 설정하세요';
}

function renderEmpty() {
  if (AI.history.length) return;
  const l = log();
  l.replaceChildren();
  const box = el('div', { class: 'ai-empty' },
    el('div', { class: 'ai-empty-title', text: '무엇을 도와드릴까요?' }),
    el('div', { class: 'hint', text: '지금 메모를 요약하거나, 할 일을 뽑거나, 지난 메모에서 찾아볼 수 있어요. 메모·할 일을 바꾸기 전에는 물어봐요.' }));
  if (!ready()) {
    const p = settings.aiProviders[settings.ai.provider];
    box.append(el('div', { class: 'ai-warn' },
      el('span', { text: `${p.label}를 쓰려면 설정에서 ${settings.ai.provider === 'compat' ? '주소와 모델' : 'API 키'}를 넣어주세요. ` }),
      el('button', { class: 'ghost-btn', type: 'button', text: 'AI 설정 열기', onclick: () => openSettings('ai') })));
  }
  l.append(box);
}

function renderQuick() {
  $('#ai-quick').replaceChildren(
    ...QUICK.map(([label, prompt]) => el('button', { class: 'pill', type: 'button', text: label, onclick: () => send(prompt) }))
  );
}

function renderCtx() {
  const box = $('#ai-ctx');
  box.hidden = !AI.selection;
  if (AI.selection) {
    const s = AI.selection.replace(/\s+/g, ' ');
    $('span', box).textContent = `선택한 글 포함: "${s.length > 40 ? s.slice(0, 40) + '…' : s}"`;
  }
}

function setBusy(b) {
  AI.busy = b;
  const btn = $('#ai-send');
  btn.textContent = b ? '중지' : '보내기';
  btn.classList.toggle('stop', b);
  $('#ai-provider').disabled = b;
  $('#ai-panel').classList.toggle('busy', b);
}

function userBubble(text, selection) {
  const b = el('div', { class: 'ai-msg user' });
  if (selection) b.append(el('div', { class: 'ai-quote', text: selection.length > 200 ? selection.slice(0, 200) + '…' : selection }));
  b.append(el('div', { class: 'ai-text', text }));
  return b;
}

function assistantBubble() {
  const b = el('div', { class: 'ai-msg bot' }, el('div', { class: 'ai-text doc' }));
  return b;
}

let renderTimer = null;
function paintLive(final = false) {
  if (!AI.liveBubble) return;
  const draw = () => {
    renderTimer = null;
    const t = $('.ai-text', AI.liveBubble);
    t.innerHTML = renderMd(AI.liveText);
    t.querySelectorAll('input[type=checkbox]').forEach((c) => (c.disabled = true));
    const l = log();
    if (l.scrollHeight - l.scrollTop - l.clientHeight < 120) l.scrollTop = l.scrollHeight;
  };
  if (final) {
    clearTimeout(renderTimer);
    draw();
  } else if (!renderTimer) renderTimer = setTimeout(draw, 60);
}

function newLiveBubble() {
  AI.liveText = '';
  AI.liveBubble = assistantBubble();
  AI.liveBubble.classList.add('typing');
  logAppend(AI.liveBubble);
}

const toolChips = new Map();
function onEvent(runId, ev) {
  if (runId !== AI.runId) return;
  if (ev.type === 'text') {
    if (!AI.liveBubble) newLiveBubble();
    AI.liveText += ev.delta;
    paintLive();
  } else if (ev.type === 'tool-start') {
    if (AI.liveBubble) {
      paintLive(true);
      AI.liveBubble.classList.remove('typing');
      if (!AI.liveText.trim()) AI.liveBubble.remove();
      AI.liveBubble = null;
    }
    const chip = el('div', { class: 'ai-tool running', text: '🔧 ' + describeCall(ev.name, ev.args) });
    toolChips.set(ev.id, chip);
    logAppend(chip);
  } else if (ev.type === 'tool-end') {
    const chip = toolChips.get(ev.id);
    if (chip) {
      chip.classList.remove('running');
      chip.classList.add(ev.isError ? 'err' : 'ok');
      if (ev.isError) chip.title = ev.preview;
      chip.append(el('span', { class: 'mark', text: ev.isError ? ' ✕' : ' ✓' }));
    }
  }
}

async function send(text) {
  text = (text || '').trim();
  if (!text || AI.busy) return;
  if (!ready()) {
    renderEmpty();
    toast('AI 설정을 먼저 해주세요');
    return;
  }
  if (!AI.history.length) log().replaceChildren();
  const sel = AI.selection;
  AI.selection = '';
  renderCtx();
  logAppend(userBubble(text, sel));
  const full = sel ? `다음은 메모에서 선택한 부분입니다:\n"""\n${sel}\n"""\n\n${text}` : text;
  AI.history.push({ role: 'user', text: full });
  const runId = uid('r');
  AI.runId = runId;
  setBusy(true);
  newLiveBubble();
  const context = {
    today: todayStr(),
    current: currentInfo(),
  };
  let r;
  try {
    r = await api.ai.run({ runId, history: AI.history, context });
  } catch (e) {
    r = { ok: false, error: e.message, added: [] };
  }
  if (AI.runId !== runId) return; // 새 대화로 바뀜
  AI.history.push(...(r.added || []));
  // 마지막 스트리밍 조각이 완료 응답보다 늦게 올 수 있어서, 최종 답은 응답 기록으로 확정한다
  const last = (r.added || [])[r.added.length - 1];
  if (last && last.role === 'assistant' && last.text && last.text.trim()) {
    if (!AI.liveBubble) newLiveBubble();
    AI.liveText = last.text;
  }
  if (AI.liveBubble) {
    paintLive(true);
    AI.liveBubble.classList.remove('typing');
    if (!AI.liveText.trim()) AI.liveBubble.remove();
    AI.liveBubble = null;
  }
  if (!r.ok) {
    logAppend(el('div', { class: 'ai-msg error', text: r.error }));
    // 실패한 질문은 기록에서 빼서 다시 보낼 수 있게
    if (!r.added || !r.added.length) {
      AI.history.pop();
      $('#ai-input').value = $('#ai-input').value || text;
    }
  } else if (r.stop === 'aborted') {
    logAppend(el('div', { class: 'ai-note', text: '중지했어요' }));
  }
  AI.runId = null;
  setBusy(false);
}

function newChat() {
  if (AI.busy && AI.runId) api.ai.stop(AI.runId);
  AI.history = [];
  AI.runId = null;
  AI.allowAll = false;
  AI.liveBubble = null;
  setBusy(false);
  renderEmpty();
}

function aiToggle(force) {
  const p = $('#ai-panel');
  const show = force !== undefined ? force : p.hidden;
  if (show && !settings.ai.enabled) {
    toast('설정에서 AI 도우미를 켜주세요');
    return;
  }
  p.hidden = !show;
  $('#btn-ai').classList.toggle('on', show);
  if (show) {
    grabSelection();
    renderHead();
    renderEmpty();
    $('#ai-input').focus();
  }
}

// 편집기에서 고른 글을 질문에 함께 넣는다
let lastSel = '';
function trackSelection() {
  document.addEventListener('selectionchange', () => {
    const s = document.getSelection();
    if (s && !s.isCollapsed && editor.contains(s.anchorNode)) lastSel = s.toString().trim();
  });
  mdSrc.addEventListener('select', () => {
    lastSel = mdSrc.value.slice(mdSrc.selectionStart, mdSrc.selectionEnd).trim();
  });
  const clear = () => {
    const s = document.getSelection();
    if (document.activeElement === editor && s && s.isCollapsed) lastSel = '';
    if (document.activeElement === mdSrc && mdSrc.selectionStart === mdSrc.selectionEnd) lastSel = '';
  };
  editor.addEventListener('mouseup', () => setTimeout(clear));
  editor.addEventListener('keyup', clear);
  mdSrc.addEventListener('mouseup', () => setTimeout(clear));
  mdSrc.addEventListener('keyup', clear);
}
function grabSelection() {
  if (lastSel) {
    AI.selection = lastSel.slice(0, 8000);
    renderCtx();
  }
}

function aiApplySettings() {
  $('#btn-ai').hidden = !settings.ai.enabled;
  if (!settings.ai.enabled) $('#ai-panel').hidden = true;
  if (!$('#ai-panel').hidden) {
    renderHead();
    renderEmpty();
  }
}

function aiInit() {
  renderQuick();
  trackSelection();
  api.ai.onEvent(onEvent);
  api.ai.onTool(runTool);
  $('#btn-ai').addEventListener('click', () => aiToggle());
  $('#ai-close').addEventListener('click', () => aiToggle(false));
  $('#ai-new').addEventListener('click', newChat);
  $('#ai-ctx button').addEventListener('click', () => {
    AI.selection = '';
    lastSel = '';
    renderCtx();
  });
  $('#ai-provider').addEventListener('change', async (e) => {
    const r = await api.settings.set({ ai: { provider: e.target.value } });
    settings.ai = r.ai;
    renderHead();
    renderEmpty();
  });
  const input = $('#ai-input');
  input.addEventListener('keydown', (e) => {
    if (isImeKey(e)) return; // 한글 조합 확정 Enter 는 무시
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const v = input.value;
      if (!v.trim() || AI.busy) return;
      input.value = '';
      send(v);
    }
    if (e.key === 'Escape') aiToggle(false);
  });
  $('#ai-send').addEventListener('click', () => {
    if (AI.busy) {
      if (AI.runId) api.ai.stop(AI.runId);
      return;
    }
    const v = input.value;
    input.value = '';
    send(v);
  });
  // 답변 속 링크는 외부 브라우저로
  log().addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (a) {
      e.preventDefault();
      if (/^https?:/.test(a.href)) window.open(a.href, '_blank');
    }
  });
  aiApplySettings();
}

// =====================================================================
// 설정 창의 AI 부분 (draft 는 app.js 의 설정 초안)
// =====================================================================
let aiTab = null;
const aiKeyInput = {}; // 공급자별로 새로 입력한 키

function renderAiSettings(draft) {
  if (!aiTab) aiTab = draft.ai.provider;
  $('#set-ai-on').checked = draft.ai.enabled;
  $('#ai-opts').classList.toggle('disabled', !draft.ai.enabled);
  $('#set-ai-confirm').checked = draft.ai.confirmWrites;
  const ps = settings.aiProviders;
  const def = $('#set-ai-provider');
  def.replaceChildren(...Object.entries(ps).map(([k, p]) => el('option', { value: k, text: p.label })));
  def.value = draft.ai.provider;
  const tabs = $('#set-ai-tab');
  tabs.replaceChildren(...Object.entries(ps).map(([k, p]) =>
    el('button', { type: 'button', 'data-v': k, class: k === aiTab ? 'on' : '', text: p.label.replace(/ \(.*\)$/, '') })));
  const c = draft.ai.providers[aiTab];
  const info = ps[aiTab];
  const key = $('#set-ai-key');
  key.value = aiKeyInput[aiTab] || '';
  key.placeholder = c.hasKey && c.apiKey !== null ? '저장됨 — 바꾸려면 새로 입력' : aiTab === 'compat' ? '필요한 경우만 (예: OpenRouter)' : 'API 키 붙여넣기';
  $('#set-ai-key-del').hidden = !(c.hasKey && c.apiKey !== null);
  const link = $('#set-ai-keylink');
  link.hidden = !info.keyUrl;
  link.href = info.keyUrl || '#';
  $('#set-ai-model').value = c.model || '';
  $('#set-ai-model').placeholder = info.defaultModel || '모델 이름';
  $('#ai-models').replaceChildren(...(AI.modelCache && AI.modelCache[aiTab] ? AI.modelCache[aiTab] : info.models).map((m) => el('option', { value: m })));
  $('#set-ai-base').value = c.baseUrl || '';
  $('#set-ai-base').placeholder = info.baseUrl;
  $('#ai-base-row').hidden = aiTab !== 'compat' && !c.baseUrl && !$('#ai-adv').open;
  $('#set-ai-models-result').textContent = '';
  $('#set-ai-secure').hidden = settings.secureKeys;
}

function readAiSettings(draft) {
  draft.ai.enabled = $('#set-ai-on').checked;
  draft.ai.confirmWrites = $('#set-ai-confirm').checked;
  draft.ai.provider = $('#set-ai-provider').value;
  const c = draft.ai.providers[aiTab];
  const k = $('#set-ai-key').value.trim();
  aiKeyInput[aiTab] = k;
  c.model = $('#set-ai-model').value.trim();
  c.baseUrl = $('#set-ai-base').value.trim();
}

// 저장할 때: 새로 입력한 키만 보낸다 (안 바꾼 키는 메인 프로세스가 그대로 둔다)
function aiPatch(draft) {
  for (const [k, v] of Object.entries(aiKeyInput)) {
    if (v) draft.ai.providers[k].apiKey = v;
  }
  for (const k of Object.keys(aiKeyInput)) delete aiKeyInput[k];
  aiTab = null;
  return draft;
}

function resetAiSettings() {
  for (const k of Object.keys(aiKeyInput)) delete aiKeyInput[k];
  aiTab = null;
}

function bindAiSettings(getDraft, rerender) {
  $('#set-ai-on').addEventListener('change', () => {
    readAiSettings(getDraft());
    rerender();
  });
  $('#set-ai-tab').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    readAiSettings(getDraft());
    aiTab = b.dataset.v;
    rerender();
  });
  $('#set-ai-key-del').addEventListener('click', () => {
    const d = getDraft();
    readAiSettings(d);
    d.ai.providers[aiTab].apiKey = null;
    aiKeyInput[aiTab] = '';
    rerender();
  });
  $('#ai-adv').addEventListener('toggle', () => {
    if ($('#ai-adv').open) $('#ai-base-row').hidden = false;
  });
  $('#set-ai-models').addEventListener('click', async () => {
    const d = getDraft();
    readAiSettings(d);
    const out = $('#set-ai-models-result');
    out.textContent = '불러오는 중…';
    const c = d.ai.providers[aiTab];
    const r = await api.ai.models(aiTab, { apiKey: aiKeyInput[aiTab] || undefined, baseUrl: c.baseUrl });
    if (!r.ok) {
      out.textContent = r.error;
      out.className = 'hint err';
      return;
    }
    AI.modelCache = AI.modelCache || {};
    AI.modelCache[aiTab] = r.models;
    $('#ai-models').replaceChildren(...r.models.map((m) => el('option', { value: m })));
    out.className = 'hint ok';
    out.textContent = `연결됨 · 모델 ${r.models.length}개 — 모델 칸을 눌러 고르세요`;
  });
}
