// 휴대폰 화면에 맞춘 동작: 사이드바 서랍, 뒤로 가기 버튼, 키보드
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';

// 휴대폰 (세로, 눕힌 것 모두) 또는 좁은 창. mobile.css 와 같게.
// 눕힌 휴대폰은 창 높이가 아니라 기기 크기로 알아본다: 창 높이는 자판이 올라오면 줄어, 아이패드에서 배치가 바뀌어 버린다
const PHONE = window.matchMedia('(max-width: 760px), (max-device-width: 500px), (max-device-height: 500px)');
const $ = (s) => document.querySelector(s);

function setDrawer(open) {
  document.body.classList.toggle('drawer-open', !!open);
  // 서랍을 닫으면 검색하던 자판도 내린다 (안 보이는 칸에 계속 써지지 않게)
  if (!open && $('#sidebar').contains(document.activeElement)) document.activeElement.blur();
}

function init() {
  document.body.classList.add('is-mobile');

  // 메모 제목 왼쪽에 ☰ (사이드바 열기)
  const btn = document.createElement('button');
  btn.id = 'btn-drawer';
  btn.className = 'icon-btn';
  btn.type = 'button';
  btn.title = '달력 · 메모 목록';
  btn.setAttribute('aria-label', '달력 · 메모 목록');
  btn.innerHTML = '<svg class="i" aria-hidden="true"><use href="#i-menu"></use></svg>';
  btn.addEventListener('click', () => setDrawer(!document.body.classList.contains('drawer-open')));
  $('#note-head').prepend(btn);

  const scrim = document.createElement('div');
  scrim.id = 'drawer-scrim';
  scrim.addEventListener('click', () => setDrawer(false));
  $('#app').append(scrim); // 서랍과 같은 층(#app) 안에 있어야 서랍이 위로 온다

  // 서랍에서 메모를 고르면 닫는다
  $('#sidebar').addEventListener('click', (e) => {
    if (!PHONE.matches || e.target.closest('.fold')) return; // 접기 화살표는 목록을 그대로 둔다
    if (e.target.closest('#cal-days button, #pinned-list .nav-item, #tree .nav-item, #btn-today, #btn-new-pinned')) {
      setTimeout(() => setDrawer(false), 120);
    }
  }, true); // 누른 날짜 단추는 곧바로 새로 그려져 사라지므로, 그 전에 먼저 본다
  // 메모 안의 #태그를 누르면 결과가 서랍에 나오므로 서랍을 연다 (없는 메모로 가는 [[링크]]는 그대로)
  document.addEventListener('click', (e) => {
    if (PHONE.matches && e.target.closest('a.tag')) setTimeout(() => $('#search').value.trim() && setDrawer(true), 0);
  });
  bindTapRefs();
  watchKeyboard();
  hideKeyboard();
  foldTodos();
  plainDialogs();
  resumeLogin();
  const fitTodoHint = () => ($('#todo-input').placeholder = PHONE.matches ? '할 일 추가' : '할 일 추가 (예: 15:00 회의)');
  fitTodoHint();
  PHONE.addEventListener('change', fitTodoHint);
  if (softKeys()) {
    $('.help-click').textContent = '쓰는 중에는 링크를 누르면 아래에 "열기"가 나와요.';
    $('.help-mouse').remove();
  }

  // 도움말: 휴대폰에서 빠른 메모를 여는 법
  const tips = $('.help-tips');
  const PF = Capacitor.getPlatform();
  if (tips && Capacitor.isNativePlatform()) {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = PF === 'android' ? '앱을 열지 않고 적기' : '빠르게 적기';
    dd.textContent = PF === 'android'
      ? '홈 화면에 "빠른 메모" 위젯을 놓거나 앱 아이콘을 길게 누르세요. 적고 엔터를 누르면 바로 들어가요. 다른 앱에서 글을 공유할 때 Daily Memo를 골라도 돼요.'
      : '홈 화면이나 잠금 화면에 "빠른 메모" 위젯을 놓고 누르세요. 적고 엔터를 누르면 바로 들어가요. 앱 아이콘을 길게 눌러 "빠른 메모"를 골라도 돼요.';
    tips.prepend(dt, dd);
  }

  PHONE.addEventListener('change', () => setDrawer(false));

  // 휴대폰 뒤로 가기: 열린 창 닫기 → 서랍 닫기 → 앱 내리기
  if (Capacitor.isNativePlatform()) {
    App.addListener('backButton', () => {
      const dlg = [...document.querySelectorAll('dialog[open]')].pop();
      if (dlg) {
        // Esc 를 누른 것처럼: 창이 막을 수 있게 (복구 코드 확인, 웹 로그인 창)
        if (dlg.dispatchEvent(new Event('cancel', { cancelable: true }))) dlg.close();
        return;
      }
      const menu = $('#export-menu');
      if (menu && !menu.hidden) return (menu.hidden = true);
      if (document.body.classList.contains('drawer-open')) return setDrawer(false);
      App.minimizeApp();
    });
  }
}

// 화면 자판이 올라오면 앱을 "보이는 영역" 에 맞춘다.
//  - 안드로이드 · 요즘 아이폰: 페이지 높이가 줄어든다 → 할 일 · 단추 줄을 접어 쓸 자리를 남긴다
//  - 예전 아이폰 사파리: 페이지는 그대로 두고 위로 밀어 올린다 → 보이는 영역의 위치 · 높이를 따라간다
function watchKeyboard() {
  const vv = window.visualViewport;
  const root = document.documentElement.style;
  /* global softKeys, typing */
  const touch = softKeys(); // 컴퓨터 브라우저에는 화면 자판이 없다 (창만 낮아진 것이다)
  const seen = new Map(); // 화면 폭 → 자판이 없을 때의 높이 (돌리면 폭이 바뀐다)
  let width = 0;
  let last = '';
  let idle = 0;

  const field = () => {
    const a = document.activeElement;
    if (!a || a.closest('dialog')) return '';
    if (a.closest('#todo-bar')) return a.matches('input, [contenteditable="true"]') ? 'todo' : '';
    if (a.id === 'search') return 'find';
    if (a.matches('.title-input')) return 'title';
    return a.closest('#editor-wrap') ? 'note' : '';
  };
  // 마크다운 칸(textarea)은 커서가 어디 있는지 알려 주지 않는다 → 같은 모양의 글을 안 보이게 깔아 잰다
  const mdCaret = (t) => {
    const cs = getComputedStyle(t);
    const m = document.createElement('div');
    for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'tabSize', 'padding', 'wordBreak', 'overflowWrap']) m.style[k] = cs[k];
    Object.assign(m.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', boxSizing: 'border-box', width: `${t.clientWidth}px` });
    m.textContent = t.value.slice(0, t.selectionEnd) + '\u200b';
    document.body.append(m);
    const bottom = m.offsetHeight;
    m.remove();
    const top = bottom - parseFloat(cs.lineHeight);
    if (bottom > t.scrollTop + t.clientHeight - 12) t.scrollTop = bottom - t.clientHeight + 24;
    else if (top < t.scrollTop) t.scrollTop = top - 12;
    const y = t.getBoundingClientRect().top - t.scrollTop;
    return { top: y + top, bottom: y + bottom };
  };
  const showCaret = () => {
    const wrap = $('#editor-wrap');
    const a = document.activeElement;
    let r;
    if (a && a.id === 'md-src') r = mdCaret(a);
    else {
      const s = getSelection();
      if (!s.rangeCount || !$('#editor').contains(s.anchorNode)) return;
      r = s.getRangeAt(0).getBoundingClientRect();
      if (!r.height) r = (s.anchorNode.nodeType === 1 ? s.anchorNode.childNodes[s.anchorOffset] || s.anchorNode : s.anchorNode.parentElement).getBoundingClientRect?.() || r;
    }
    const w = wrap.getBoundingClientRect();
    if (r.bottom > w.bottom - 12) wrap.scrollTop += r.bottom - w.bottom + 24;
    else if (r.top < w.top) wrap.scrollTop -= w.top - r.top + 12;
  };
  // 입력하는 칸을 보이는 자리의 가운데로. 클라우드 창은 아래에 붙어 있는 안내 글 · 단추 줄을 뺀 자리에서
  const center = (a) => {
    const dlg = a.closest('dialog');
    const foot = dlg.querySelector('.cl-foot');
    dlg.style.scrollPaddingBottom = foot && getComputedStyle(foot).position === 'sticky' ? `${foot.offsetHeight}px` : '';
    a.scrollIntoView({ block: 'center' });
  };
  const update = () => {
    if (vv && vv.scale > 1.01) return; // 확대해서 보는 중
    const h = vv ? vv.height : innerHeight;
    // 자판을 띄운 채 돌림: 처음 보는 폭이면 돌리기 전의 폭이 이제 높이다
    if (width && !seen.has(innerWidth) && document.body.classList.contains('kb') && typing()) seen.set(innerWidth, width);
    width = innerWidth;
    seen.set(innerWidth, Math.max(seen.get(innerWidth) || 0, h, innerHeight));
    const open = touch && h < seen.get(innerWidth) - 140; // 주소창이 접히는 정도로는 바뀌지 않게
    const now = open ? field() : '';
    document.body.classList.toggle('kb', open);
    document.body.classList.toggle('kb-low', open && h < 150); // 눕힌 휴대폰의 큰 자판: 서너 줄 자리뿐이다
    document.body.classList.toggle('kb-note', now === 'note' || now === 'title');
    document.body.classList.toggle('kb-title', now === 'title');
    document.body.classList.toggle('kb-todo', now === 'todo');
    document.body.classList.toggle('kb-item', now === 'todo' && !!document.activeElement.closest('#todo-list')); // 적어 둔 할 일을 고치는 중
    document.body.classList.toggle('kb-find', now === 'find');
    if (open) {
      if (document.scrollingElement.scrollTop) window.scrollTo(0, 0);
      root.setProperty('--vv-height', `${Math.round(h)}px`);
      root.setProperty('--vv-top', `${Math.max(0, Math.round(vv ? vv.offsetTop : 0))}px`);
    } else {
      root.removeProperty('--vv-height');
      root.removeProperty('--vv-top');
    }
    const a = document.activeElement;
    const inDialog = open && a && a.closest('dialog') && a.matches('input:not([type=checkbox]), textarea, select') ? a : null;
    const state = `${open}${now}${Math.round(h)}${inDialog ? inDialog.id : ''}`;
    if (state !== last && now === 'note') requestAnimationFrame(showCaret);
    if (state !== last && now === 'find') $('#sidebar').scrollTop = 0;
    if (state !== last && now === 'todo') requestAnimationFrame(() => a.scrollIntoView({ block: 'nearest' })); // 고치는 할 일이 목록 끝에 잘리지 않게
    if (state !== last && inDialog) requestAnimationFrame(() => center(inDialog)); // 자판 위의 "완료" 줄에도 가려지지 않게
    last = state;
    // 커서가 없는데도 계속 낮으면 자판이 아니라 화면이 작아진 것이다 (화면 나누기): 이제 이 높이가 기준
    clearTimeout(idle);
    if (open && !(a && a.matches('input, textarea, select, [contenteditable="true"]'))) {
      idle = setTimeout(() => {
        seen.set(innerWidth, 0);
        update();
      }, 1500);
    }
  };
  if (vv) {
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
  }
  window.addEventListener('resize', update);
  // 누르는 도중(커서가 옮겨 간 뒤 click 이 오기 전)에 화면이 접히면 엉뚱한 곳이 눌린다 → 조금 뒤에
  const later = () => setTimeout(update, 60);
  document.addEventListener('focusin', later);
  document.addEventListener('focusout', later);
  update();
}

// 창을 열면 브라우저가 첫 단추(대개 ✕)에 커서를 두어 아이폰에서는 테두리가 보인다 → 창 자체에 둔다.
// 고를 단추를 정해 둔 확인 창은 그대로
function plainDialogs() {
  if (!softKeys()) return;
  const show = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    show.call(this);
    if (this.querySelector('[autofocus]')) return;
    this.tabIndex = -1;
    this.focus({ preventScroll: true });
  };
}

// 자판 내리기: 자판 바로 위(상태 줄 오른쪽)의 단추, 또는 제목 · 창의 빈 곳을 누르면.
// (쓰던 자리를 한 번 더 누르는 것은 아이폰 · 안드로이드 모두 "붙여넣기 · 선택" 메뉴라 쓸 수 없다)
function hideKeyboard() {
  const drop = () => document.activeElement && document.activeElement.blur();
  const btn = document.createElement('button');
  btn.id = 'btn-kb-hide';
  btn.className = 'icon-btn';
  btn.type = 'button';
  btn.title = '키보드 내리기';
  btn.setAttribute('aria-label', '키보드 내리기');
  btn.innerHTML = '<svg class="i" viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 3h13A1.5 1.5 0 0 1 18 4.5v6a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 2 10.5v-6A1.5 1.5 0 0 1 3.5 3ZM5 5.8h.01M8.3 5.8h.01M11.7 5.8h.01M15 5.8h.01M6.5 9.2h7M7 15l3 2.8 3-2.8"/></svg>';
  // 누르는 순간 자판이 먼저 내려가 단추가 움직이면 눌린 것이 되지 않는다 → 손을 뗄 때 내린다
  btn.addEventListener('pointerdown', (e) => e.preventDefault());
  btn.addEventListener('click', drop);
  $('#status-bar').append(btn);

  // 빈 곳을 짧게 누름 (밀거나 길게 누른 것은 빼고). 아이폰은 빈 곳에 click 을 보내지 않아 손가락을 직접 본다
  const LIVE = 'button, a, input, textarea, select, label, [contenteditable="true"], [role="button"], [tabindex]:not(dialog), .nav-item, #editor-wrap, #toolbar';
  let at = null;
  document.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    at = document.body.classList.contains('kb') && e.touches.length === 1 && !e.target.closest(LIVE) ? { x: t.clientX, y: t.clientY, when: e.timeStamp } : null;
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    const t = e.changedTouches[0];
    if (at && e.timeStamp - at.when < 500 && Math.hypot(t.clientX - at.x, t.clientY - at.y) < 10) drop();
    at = null;
  }, { passive: true });
}

// 할 일이 많아도 메모 자리를 뺏지 않게, 휴대폰에서는 한 줄만 보인다 (옆으로 밀어 본다). ⌄ 를 누르면 모두 펼친다
function foldTodos() {
  const bar = $('#todo-bar');
  const list = $('#todo-list');
  const btn = $('#todo-toggle');
  const fit = () => {
    const open = bar.classList.contains('open');
    if (PHONE.matches) {
      btn.title = open ? '할 일 한 줄만 보기' : '할 일 모두 보기';
      btn.setAttribute('aria-label', btn.title);
      btn.setAttribute('aria-expanded', String(open));
    }
    // 한 줄에 다 들어가면 펼칠 것이 없다
    bar.classList.toggle('fits', PHONE.matches && !open && list.scrollWidth <= list.clientWidth);
  };
  bar.addEventListener('click', (e) => {
    if (!PHONE.matches || !e.target.closest('#todo-toggle, .todo-label')) return;
    e.stopPropagation(); // 넓은 화면의 "접기" 대신
    bar.classList.toggle('open');
    list.scrollTo(0, 0);
    fit();
  }, true);
  new MutationObserver(fit).observe(list, { childList: true });
  new ResizeObserver(fit).observe(list);
  PHONE.addEventListener('change', fit);
  fit();
}

// 소셜 로그인을 하러 브라우저에 다녀오는 사이 휴대폰이 앱을 꺼 버리기도 한다 (메모리가 적을 때).
// 다시 켜졌는데 그 로그인이 끝나 있으면 이어서 연다. 잠겨 있으면 푼 뒤에
function resumeLogin() {
  /* global api, clSocial, clLost, clOauthWait, openCloud, cloudActive */
  let busy = false;
  const away = () => localStorage.getItem('dm-oauth') && !clSocial && !$('#cloud-dlg').open && !document.body.classList.contains('locked') && !cloudActive();
  const look = async () => {
    if (busy || document.body.classList.contains('is-web') || !away()) return;
    busy = true;
    try {
      const r = await api.cloud.oauthResume();
      if (!r.ok || !r.id) return;
      const q = await api.cloud.oauthPoll({ id: r.id });
      if ((q.ok && q.status === 'pending') || clLost(q) || !away()) return; // 아직이면 다음에 돌아왔을 때 다시 본다
      openCloud();
      clOauthWait(Promise.resolve(r), q.name || '소셜', true);
    } finally {
      busy = false;
    }
  };
  api.settings.get().then(() => setTimeout(look, 300)); // 켜지며 잠글지 정해진 뒤
  api.onResume(look);
  new MutationObserver(() => setTimeout(look, 300)).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

// 손가락으로는 Ctrl + 클릭을 할 수 없으므로, 편집 중에 [[링크]] · #태그 · 주소를 누르면 "열기" 단추를 띄운다
function bindTapRefs() {
  /* global refAt, followRef, toast, hintPhoto */
  const offer = (ref) => {
    if (!ref) return;
    toast(ref.link || '#' + ref.tag, {
      action: ref.link ? '열기' : '모아 보기',
      onAction: () => {
        document.activeElement?.blur();
        followRef(ref);
        if (ref.tag && PHONE.matches) setDrawer(true);
      },
    });
  };
  const touch = (e) => e.pointerType !== 'mouse' && !e.ctrlKey && !e.metaKey;
  $('#editor').addEventListener('click', (e) => {
    if (!touch(e)) return;
    const a = e.target.closest('a[href]');
    if (a && /^(https?|mailto):/i.test(a.href)) return toast(a.href.slice(0, 60), { action: '열기', onAction: () => window.open(a.href) });
    const s = getSelection();
    if (s.isCollapsed && s.anchorNode?.nodeType === 3) offer(refAt(s.anchorNode.nodeValue, s.anchorOffset));
  });
  $('#md-src').addEventListener('click', (e) => {
    if (!touch(e)) return;
    const { value: v, selectionStart: pos, selectionEnd: end } = e.target;
    if (pos !== end) return;
    const ls = v.lastIndexOf('\n', pos - 1) + 1;
    const le = v.indexOf('\n', pos);
    const line = v.slice(ls, le < 0 ? v.length : le);
    for (const m of line.matchAll(/!\[[^\]]*\]\([^)]*\)/g)) if (pos - ls >= m.index && pos - ls <= m.index + m[0].length) return hintPhoto(); // 사진
    offer(refAt(line, pos - ls));
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
