// 화면을 그리기 전에 밝기를 정한다: 설정을 읽는 동안 흰 화면이 번쩍이지 않게 (app.js 의 applyTheme 이 localStorage 에 남긴 값)
(() => {
  let t = null;
  try { t = localStorage.getItem('theme'); } catch {}
  if (t !== 'dark' && t !== 'light') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  // 안드로이드: 네이티브 그림이 덮고 있는 동안은 글줄을 멈춰 둔다 (치우면서 MainActivity 가 푼다)
  if (/Android/.test(navigator.userAgent)) document.documentElement.classList.add('launch-hold');
  // 안드로이드 12 이상은 시스템이 정한 크기로 로고를 보여 준다 → 이어받는 그림도 그 크기로 (mobile.css)
  if (Number((/Android (\d+)/.exec(navigator.userAgent) || [])[1]) >= 12) document.documentElement.classList.add('android12');
})();
