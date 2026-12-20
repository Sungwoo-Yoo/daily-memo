// 웹 버전(구독자용, 서버의 /app/)에만 있는 화면 동작
//  - 로그인하지 않았으면 클라우드 로그인 창을 닫을 수 없게 띄운다 (서버 주소는 이 서버로 고정)
//  - "로그인 유지" 를 고르지 않으면 탭·브라우저를 닫을 때 로그아웃되고, 다음에 열면 브라우저의 사본을 지운다
//  - 웹에서 쓸 수 없는 설정(저장 폴더, 외부 저장소 동기화, 백업, 업데이트, 빠른 메모, 트레이)은 숨긴다
const $ = (s) => document.querySelector(s);

function addRemember() {
  const auth = $('#cl-auth');
  if (!auth || $('#cl-remember-row')) return;
  const row = document.createElement('label');
  row.className = 'check';
  row.id = 'cl-remember-row';
  row.innerHTML = '<input type="checkbox" id="cl-remember" /> <span>이 브라우저에서 로그인 유지 (내 컴퓨터에서만 켜 주세요)</span>';
  auth.querySelector('.cl-fields').after(row);
  const box = row.querySelector('input');
  box.checked = localStorage.getItem('dm-remember') === '1';
  box.addEventListener('change', () => window.api.cloud.remember(box.checked));
}

function lockGate(dlg) {
  dlg.classList.add('web-gate');
  // Esc 로 닫히지 않게: 앱의 기존 cancel 처리(창 닫기)보다 먼저 가로챈다
  document.addEventListener(
    'cancel',
    (e) => {
      if (e.target === dlg && dlg.classList.contains('web-gate')) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );
  // 브라우저가 cancel 없이 닫아 버리는 경우(Esc 연타 등)에도 다시 띄운다
  dlg.addEventListener('close', () => {
    if (dlg.classList.contains('web-gate')) setTimeout(() => dlg.open || dlg.showModal(), 0);
  });
}

async function init() {
  document.body.classList.add('is-web');
  document.title = 'Daily Memo 웹';
  const server = $('#cl-server');
  if (server) {
    server.value = location.origin;
    server.closest('label').hidden = true;
  }
  addRemember();
  const dlg = $('#cloud-dlg');
  lockGate(dlg);

  const s = await window.api.settings.get();
  const gate = () => {
    if (typeof openCloud !== 'function') return setTimeout(gate, 50);
    openCloud();
    $('#cl-title').textContent = 'Daily Memo 웹';
  };
  if (!s.cloud.enabled) {
    document.body.classList.add('web-signed-out');
    gate();
  } else dlg.classList.remove('web-gate');

  // 로그인되면 창을 닫고 메모를 연다. 가입이면 복구 코드 확인 뒤에 닫힌다 (cloud-ui.js 의 흐름 그대로)
  window.api.onSettingsChanged((ns) => {
    if (ns.cloud.enabled && document.body.classList.contains('web-signed-out')) {
      document.body.classList.remove('web-signed-out');
      dlg.classList.remove('web-gate');
      const done = () => {
        if (!$('#cl-code-view').hidden) return setTimeout(done, 300); // 복구 코드 보관 확인을 기다린다
        if (dlg.open) dlg.close();
      };
      setTimeout(done, 600);
    } else if (!ns.cloud.enabled && !document.body.classList.contains('web-signed-out')) {
      // 로그아웃·계정 삭제: 브라우저의 사본을 지웠으니 처음 화면으로
      setTimeout(() => location.reload(), 300);
    }
  });
  // 세션이 만료되어(다른 기기에서 로그아웃 등) 다시 로그인해야 할 때
  window.api.cloud.onStatus((st) => {
    if (st.state === 'loggedout' && !dlg.open) {
      dlg.classList.add('web-gate');
      gate();
    }
  });
}

if (__WEB__) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
