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
  btn.textContent = '☰';
  btn.addEventListener('click', () => setDrawer(!document.body.classList.contains('drawer-open')));
  $('#note-head').prepend(btn);

  const scrim = document.createElement('div');
  scrim.id = 'drawer-scrim';
  scrim.addEventListener('click', () => setDrawer(false));
  document.body.append(scrim);

  // 서랍에서 메모를 고르면 닫는다
  $('#sidebar').addEventListener('click', (e) => {
    if (!PHONE.matches) return;
    if (e.target.closest('#cal-days button, #cal-days .day, #pinned-list li, #tree li, #tree .day, #tag-list button, #tag-list a, #btn-today, #btn-new-pinned')) {
      setTimeout(() => setDrawer(false), 120);
    }
  });
  PHONE.addEventListener('change', () => setDrawer(false));

  // 휴대폰 뒤로 가기: 열린 창 닫기 → 서랍 닫기 → 앱 내리기
  if (Capacitor.isNativePlatform()) {
    App.addListener('backButton', () => {
      const dlg = [...document.querySelectorAll('dialog[open]')].pop();
      if (dlg) return dlg.close();
      const menu = $('#export-menu');
      if (menu && !menu.hidden) return (menu.hidden = true);
      if (document.body.classList.contains('drawer-open')) return setDrawer(false);
      App.minimizeApp();
    });
  }

  // 마크다운 '나란히 보기'는 좁은 화면에서 위아래로 (styles: mobile.css)
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
