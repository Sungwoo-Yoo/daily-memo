// 휴대폰 화면에 맞춘 동작: 사이드바 서랍, 뒤로 가기 버튼, 키보드
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';

const PHONE = window.matchMedia('(max-width: 760px)');
const $ = (s) => document.querySelector(s);

function setDrawer(open) {
  document.body.classList.toggle('drawer-open', !!open);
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
  const fitTodoHint = () => ($('#todo-input').placeholder = PHONE.matches ? '할 일 추가' : '할 일 추가 (예: 15:00 회의)');
  fitTodoHint();
  PHONE.addEventListener('change', fitTodoHint);
  const clickHelp = $('.help-click');
  if (clickHelp) clickHelp.textContent = '쓰는 중에는 링크를 누르면 아래에 "열기"가 나와요.';

  // 도움말: 휴대폰에서 빠른 메모를 여는 법
  const tips = $('.help-tips');
  const PF = Capacitor.getPlatform();
  if (tips && Capacitor.isNativePlatform()) {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = '앱을 열지 않고 적기';
    dd.textContent = PF === 'android'
      ? '홈 화면에 "빠른 메모" 위젯을 놓거나 앱 아이콘을 길게 누르세요. 다른 앱에서 글을 공유할 때 Daily Memo를 골라도 돼요.'
      : '홈 화면의 앱 아이콘을 길게 누르고 "빠른 메모"를 고르세요.';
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

  // 마크다운 '나란히 보기'는 좁은 화면에서 위아래로 (styles: mobile.css)
}

// 화면 자판이 올라오면 앱을 "보이는 영역" 에 맞춘다.
//  - 안드로이드 · 요즘 아이폰: 페이지 높이가 줄어든다 → 할 일 · 단추 줄을 접어 쓸 자리를 남긴다
//  - 예전 아이폰 사파리: 페이지는 그대로 두고 위로 밀어 올린다 → 보이는 영역의 위치 · 높이를 따라간다
function watchKeyboard() {
  const vv = window.visualViewport;
  const root = document.documentElement.style;
  const seen = new Map(); // 화면 폭 → 자판이 없을 때의 높이 (돌리면 폭이 바뀐다)
  let last = '';

  const field = () => {
    const a = document.activeElement;
    if (!a || a.closest('dialog')) return '';
    if (a.closest('#todo-bar')) return a.matches('input, [contenteditable="true"]') ? 'todo' : '';
    return a.closest('#editor-wrap') || a.matches('.title-input') ? 'note' : '';
  };
  const showCaret = () => {
    const wrap = $('#editor-wrap');
    const s = getSelection();
    if (!s.rangeCount || !$('#editor').contains(s.anchorNode)) return;
    const range = s.getRangeAt(0);
    let r = range.getBoundingClientRect();
    if (!r.height) r = (s.anchorNode.nodeType === 1 ? s.anchorNode.childNodes[s.anchorOffset] || s.anchorNode : s.anchorNode.parentElement).getBoundingClientRect?.() || r;
    const w = wrap.getBoundingClientRect();
    if (r.bottom > w.bottom - 12) wrap.scrollTop += r.bottom - w.bottom + 24;
    else if (r.top < w.top) wrap.scrollTop -= w.top - r.top + 12;
  };
  const update = () => {
    if (vv && vv.scale > 1.01) return; // 확대해서 보는 중
    const h = vv ? vv.height : innerHeight;
    seen.set(innerWidth, Math.max(seen.get(innerWidth) || 0, h, innerHeight));
    const open = h < seen.get(innerWidth) - 140; // 주소창이 접히는 정도로는 바뀌지 않게
    const now = open ? field() : '';
    document.body.classList.toggle('kb', open);
    document.body.classList.toggle('kb-note', now === 'note');
    document.body.classList.toggle('kb-todo', now === 'todo');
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
    // 입력하는 칸을 보이는 자리의 가운데로 (자판 위의 "완료" 줄에 가려지지 않게)
    if (state !== last && inDialog) requestAnimationFrame(() => inDialog.scrollIntoView({ block: 'center' }));
    last = state;
  };
  if (vv) {
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
  }
  window.addEventListener('resize', update);
  document.addEventListener('focusin', update);
  document.addEventListener('focusout', () => setTimeout(update, 60));
  update();
}

// 손가락으로는 Ctrl + 클릭을 할 수 없으므로, 편집 중에 [[링크]] · #태그 · 주소를 누르면 "열기" 단추를 띄운다
function bindTapRefs() {
  /* global refAt, followRef, toast */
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
    offer(refAt(v.slice(ls, le < 0 ? v.length : le), pos - ls));
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
