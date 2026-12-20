'use strict';
// Daily Memo 클라우드: 로그인 · 가입 · 비밀번호 찾기 · 계정 관리 화면과 상태 표시
// (app.js 보다 먼저 읽힌다 — settings, openSettings 등은 호출 시점에 app.js 의 것을 쓴다)

let cloudState = { state: 'off' };
let clMode = 'login';
let clView = 'auth'; // auth | code | account
let clRecovery = '';
let clBusy = false;

const CL_STATE = {
  online: '클라우드 · 실시간',
  connecting: '클라우드 연결 중…',
  offline: '클라우드 · 오프라인',
  readonly: '구독 만료 · 읽기 전용',
  loggedout: '클라우드 · 다시 로그인',
  error: '클라우드 오류',
  off: '클라우드',
};

const cloudActive = () => !!(settings && settings.cloud && settings.cloud.enabled);
const clFmtDate = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
};
const clFmtBytes = (n) => (n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + 'KB' : (n / 1024 / 1024).toFixed(1) + 'MB');

function clPlanText(u) {
  if (!u) return '';
  const until = clFmtDate(u.planUntil);
  if (!u.active) return `만료됨 (${until}) · 읽기 전용`;
  return `${u.plan === 'trial' ? '무료 체험' : '구독 중'} · ${until}까지`;
}

// 사이드바 아래 상태 칩 (app.js renderSync 에서 부름)
function cloudChip() {
  const s = cloudState;
  let text = CL_STATE[s.state] || '클라우드';
  if ((s.state === 'offline' || s.state === 'readonly') && s.pending) text += ` · 대기 ${s.pending}`;
  const lines = [`${settings.cloud.email} · ${settings.cloud.server}`];
  if (s.state === 'online') lines.push('모든 기기와 실시간으로 맞추는 중');
  if (s.state === 'offline') lines.push('연결이 끊겨 이 컴퓨터에만 저장 중이에요. 다시 연결되면 자동으로 올라가요.', '클릭: 지금 다시 연결');
  if (s.state === 'readonly') lines.push('구독이 끝나 다른 기기와 맞추지 않아요. 메모는 이 컴퓨터에 그대로 저장돼요.');
  if (s.state === 'loggedout') lines.push('다른 곳에서 로그아웃되었어요. 클릭해서 다시 로그인하세요.');
  if (s.error && s.state !== 'online') lines.push(s.error);
  return { state: s.state, text, title: lines.join('\n') };
}

// 설정 화면의 요약 줄
function renderCloudSummary() {
  const sum = $('#cloud-summary');
  if (!sum) return;
  const on = cloudActive();
  if (on) {
    sum.replaceChildren(
      el('b', { text: settings.cloud.email }),
      ` · ${CL_STATE[cloudState.state] || ''}`,
      cloudState.user ? ` · ${clPlanText(cloudState.user)}` : ''
    );
  } else sum.textContent = '사용 안 함';
  $('#set-cloud-open').textContent = on ? '계정 관리' : '로그인 / 가입';
  $('#sync-cloud-note').hidden = !on;
  $('#set-sync-on').disabled = on;
}

// ---------------------------------------------------------------- 대화상자
function clMsg(text, err = false) {
  const m = $('#cl-msg');
  m.textContent = text || '';
  m.classList.toggle('err', !!err);
}

function clShow(view) {
  clView = view;
  $('#cl-auth').hidden = view !== 'auth';
  $('#cl-code-view').hidden = view !== 'code';
  $('#cl-account').hidden = view !== 'account';
  const go = $('#cl-go');
  if (view === 'auth') clSetMode(clMode);
  if (view === 'code') {
    go.textContent = '완료';
    go.disabled = !$('#cl-code-ok').checked;
  }
  if (view === 'account') {
    go.textContent = '닫기';
    go.disabled = false;
    $('#cl-sub').replaceChildren();
    clRenderAccount();
    clRefreshMe();
    clRefreshBilling();
  }
}

// 기본 서버 (직접 운영하는 서버를 쓰려면 "직접 운영하는 서버 쓰기")
const CLOUD_SERVER = 'https://dailymemo.org';
function clShowServer(on) {
  $('#cl-server-row').hidden = !on;
  $('#cl-server-toggle').textContent = on ? '기본 서버(dailymemo.org) 쓰기' : '직접 운영하는 서버 쓰기';
  if (!on) $('#cl-server').value = CLOUD_SERVER;
}

function clSetMode(m) {
  clMode = m;
  for (const b of $$('#cl-mode button')) b.classList.toggle('on', b.dataset.v === m);
  $('#cl-code-row').hidden = m !== 'recover';
  $('#cl-pw2-row').hidden = m === 'login';
  $('#cl-agree-row').hidden = m !== 'register';
  $('#cl-pw-label').textContent = m === 'login' ? '비밀번호' : m === 'register' ? '비밀번호 (8자 이상)' : '새 비밀번호 (8자 이상)';
  $('#cl-pw').autocomplete = m === 'login' ? 'current-password' : 'new-password';
  $('#cl-go').textContent = { login: '로그인', register: '가입하기', recover: '메모 되찾기' }[m];
  $('#cl-go').disabled = false;
  $('#cl-mode-hint').textContent = {
    login: '이미 가입했다면 같은 이메일 · 비밀번호로 로그인하세요. 이 컴퓨터의 메모와 클라우드의 메모가 합쳐져요.',
    register: '가입하면 무료 체험이 바로 시작되고, 이 컴퓨터의 메모가 암호화되어 올라가요.',
    recover: '가입할 때 받은 복구 코드로 새 비밀번호를 정해요. 다른 기기는 모두 로그아웃돼요.',
  }[m];
  clMsg('');
}

function openCloud() {
  const d = $('#cloud-dlg');
  $('#cl-server').value = $('#cl-server').value || settings.cloud.server || CLOUD_SERVER;
  // 기본 서버가 아닌 주소를 쓰던 사람에게만 주소 칸을 보여 준다
  clShowServer($('#cl-server').value.replace(/\/+$/, '') !== CLOUD_SERVER);
  $('#cl-email').value = $('#cl-email').value || settings.cloud.email || '';
  for (const id of ['cl-pw', 'cl-pw2', 'cl-code']) $('#' + id).value = '';
  $('#cl-agree').checked = false;
  clMsg('');
  // 이미 계정이 있는 상태(다시 로그인)면 로그인 화면부터
  if (cloudActive()) clMode = 'login';
  clShow(cloudActive() && cloudState.state !== 'loggedout' ? 'account' : 'auth');
  if (!d.open) d.showModal();
  setTimeout(() => {
    if (clView !== 'auth') return;
    const first = ['cl-server', 'cl-email', 'cl-pw'].map((id) => $('#' + id)).find((i) => !i.value);
    (first || $('#cl-pw')).focus();
  }, 30);
}

function closeCloud() {
  if (clView === 'code' && !$('#cl-code-ok').checked) {
    if (!confirm('복구 코드를 보관하지 않고 닫을까요?\n비밀번호를 잊으면 메모를 되찾을 수 없게 돼요.')) return;
  }
  clRecovery = '';
  $('#cl-code-text').textContent = '';
  $('#cloud-dlg').close();
  renderCloudSummary();
}

async function clBusyRun(text, fn) {
  if (clBusy) return;
  clBusy = true;
  const go = $('#cl-go');
  go.disabled = true;
  clMsg(text);
  try {
    await fn();
  } catch (e) {
    clMsg(e.message || String(e), true);
  } finally {
    clBusy = false;
    go.disabled = clView === 'code' ? !$('#cl-code-ok').checked : false;
  }
}

// 로그인 / 가입 / 복구
function clSubmit() {
  const server = $('#cl-server').value.trim();
  const email = $('#cl-email').value.trim();
  const password = $('#cl-pw').value;
  if (!server) return clMsg('서버 주소를 입력하세요.', true);
  if (!/^\S+@\S+\.\S+$/.test(email)) return clMsg('이메일을 확인하세요.', true);
  if (!password) return clMsg('비밀번호를 입력하세요.', true);
  if (clMode !== 'login') {
    if (password.length < 8) return clMsg('비밀번호는 8자 이상으로 해 주세요.', true);
    if (password !== $('#cl-pw2').value) return clMsg('비밀번호 확인이 맞지 않아요.', true);
  }
  if (clMode === 'register' && !$('#cl-agree').checked) return clMsg('안내를 읽고 확인란을 체크해 주세요.', true);
  const code = $('#cl-code').value.trim();
  if (clMode === 'recover' && code.replace(/[^0-9a-z]/gi, '').length !== 24) return clMsg('복구 코드 24자를 입력하세요.', true);

  const label = { login: '로그인하는 중…', register: '계정을 만드는 중…', recover: '메모를 되찾는 중…' }[clMode];
  clBusyRun(label + ' (암호 키를 만드느라 몇 초 걸릴 수 있어요)', async () => {
    const r = await api.cloud[clMode]({ server, email, password, code });
    if (!r.ok) throw new Error(r.error);
    settings = r.settings;
    $('#cl-pw').value = $('#cl-pw2').value = $('#cl-code').value = '';
    if (typeof draft !== 'undefined' && draft) draft.sync.enabled = false;
    renderSync();
    renderCloudSummary();
    if (clMode === 'register') {
      clRecovery = r.recoveryCode;
      $('#cl-code-text').textContent = clRecovery;
      $('#cl-code-ok').checked = false;
      clShow('code');
      clMsg('');
    } else {
      clShow('account');
      clMsg(clMode === 'recover' ? '새 비밀번호로 바꿨어요. 메모를 맞추는 중이에요.' : '로그인했어요. 메모를 맞추는 중이에요.');
    }
  });
}

// ---------------------------------------------------------------- 계정 화면
function clRenderAccount() {
  const s = cloudState;
  const u = s.user;
  const rows = [
    ['계정', settings.cloud.email],
    ['서버', settings.cloud.server],
    ['연결', (CL_STATE[s.state] || s.state) + (s.pending ? ` (보낼 변경 ${s.pending}개)` : '')],
  ];
  const dl = $('#cl-info');
  dl.replaceChildren();
  for (const [k, v] of rows) dl.append(el('dt', { text: k }), el('dd', { text: v }));
  if (u) {
    dl.append(el('dt', { text: '구독' }), el('dd', { text: clPlanText(u) }));
    const pct = Math.min(100, (u.usage / u.quota) * 100);
    const bar = el('div', { class: 'cl-usage' }, el('i', { style: `width:${pct.toFixed(1)}%` }));
    dl.append(el('dt', { text: '사용량' }), el('dd', {}, `${clFmtBytes(u.usage)} / ${clFmtBytes(u.quota)}`, bar));
  }
  const b = clBilling;
  if (b && b.subscription) {
    const sub = b.subscription;
    const st = { active: '자동 결제 중', past_due: '결제 실패 · 다시 시도 중', canceled: '자동 결제 멈춤' }[sub.status] || sub.status;
    const per = sub.period === 'year' ? '1년' : '1개월';
    let v = `${st} · ${per} ${sub.amount.toLocaleString('ko-KR')}원`;
    if (sub.status !== 'canceled' && sub.nextCharge) v += ` · 다음 결제 ${clFmtDate(sub.nextCharge)}`;
    dl.append(el('dt', { text: '결제' }), el('dd', { text: v }));
  }
  if (s.error && s.state !== 'online') dl.append(el('dt', { text: '알림' }), el('dd', { text: s.error }));
  clRenderPay();
}

// ---------------------------------------------------------------- 구독 결제
// 서버가 결제를 받으면 (enabled) "구독하기" 버튼 → 결제 페이지를 브라우저로 연다.
// 돌아오면 (창에 다시 포커스) 구독 상태를 새로 가져온다.
let clBilling = null;
function clRenderPay() {
  const b = clBilling;
  const box = $('#cl-pay');
  box.hidden = !(b && b.enabled);
  if (box.hidden) return;
  const sub = b.subscription;
  const has = sub && sub.status !== 'canceled';
  const manage = has || (sub && sub.canResume);
  $('#cl-subscribe').textContent = manage ? '결제 관리' : '구독하기';
  $('#cl-subscribe').className = manage ? 'ghost-btn' : 'primary-btn';
  const m = b.prices ? `월 ${b.prices.month.toLocaleString('ko-KR')}원 · 연 ${b.prices.year.toLocaleString('ko-KR')}원` : '';
  $('#cl-pay-note').textContent = has ? '카드 바꾸기 · 자동 결제 멈추기는 결제 페이지에서 해요.' : `${m} · 브라우저에서 카드를 등록해요.`;
}
async function clRefreshBilling() {
  if (!api.cloud.billing) return;
  const r = await api.cloud.billing();
  clBilling = r.ok ? r : null; // 결제를 받지 않는 서버(직접 운영 등)는 404 → 버튼 숨김
  if (clView === 'account' && $('#cloud-dlg').open) clRenderAccount();
}
async function clSubscribe() {
  const btn = $('#cl-subscribe');
  btn.disabled = true;
  clMsg('결제 페이지를 여는 중…');
  const r = await api.cloud.subscribe();
  btn.disabled = false;
  if (!r.ok) return clMsg(r.error, true);
  clMsg('브라우저에서 결제 페이지를 열었어요. 결제를 마치고 돌아오면 바로 반영돼요.');
}

async function clRefreshMe() {
  const r = await api.cloud.me();
  if (r.ok) {
    cloudState = { ...cloudState, user: r.user };
    if (clView === 'account') clRenderAccount();
    renderCloudSummary();
  }
}

async function clDevices() {
  const sub = $('#cl-sub');
  sub.replaceChildren(el('p', { class: 'hint', text: '불러오는 중…' }));
  const r = await api.cloud.sessions();
  if (!r.ok) return sub.replaceChildren(el('p', { class: 'cl-msg err', text: r.error }));
  const ago = (t) => {
    const m = Math.round((Date.now() - t) / 60000);
    return m < 2 ? '방금' : m < 60 ? `${m}분 전` : m < 1440 ? `${Math.round(m / 60)}시간 전` : clFmtDate(t);
  };
  sub.replaceChildren(
    el('p', { class: 'hint', text: '이 계정으로 로그인한 기기예요. 잃어버린 기기는 로그아웃시키세요.' }),
    ...r.sessions.map((x) =>
      el('div', { class: 'cl-dev' },
        el('span', {}, x.device || '이름 없는 기기', ' ', el('small', { text: x.current ? '· 이 기기' : `· ${ago(x.lastSeen)}` })),
        el('span', { class: 'spacer' }),
        x.current ? null : el('button', {
          type: 'button', class: 'ghost-btn', text: '로그아웃',
          onclick: async (e) => {
            e.target.disabled = true;
            const rr = await api.cloud.revoke(x.id);
            if (!rr.ok) clMsg(rr.error, true);
            clDevices();
          },
        })))
  );
}

function clPwForm() {
  const f = (id, label, ac) => el('label', {}, label, el('input', { id, type: 'password', autocomplete: ac }));
  const sub = $('#cl-sub');
  sub.replaceChildren(
    el('div', { class: 'cl-fields' }, f('cl-cur', '현재 비밀번호', 'current-password'), f('cl-new', '새 비밀번호 (8자 이상)', 'new-password'), f('cl-new2', '새 비밀번호 확인', 'new-password')),
    el('p', { class: 'hint', text: '바꾸면 다른 기기는 로그아웃돼요. 복구 코드는 그대로 쓸 수 있어요.' }),
    el('button', {
      type: 'button', class: 'primary-btn', text: '비밀번호 바꾸기',
      onclick: () => {
        const cur = $('#cl-cur').value, nw = $('#cl-new').value;
        if (nw.length < 8) return clMsg('새 비밀번호는 8자 이상으로 해 주세요.', true);
        if (nw !== $('#cl-new2').value) return clMsg('새 비밀번호 확인이 맞지 않아요.', true);
        clBusyRun('바꾸는 중…', async () => {
          const r = await api.cloud.password({ current: cur, password: nw });
          if (!r.ok) throw new Error(r.error);
          sub.replaceChildren();
          clMsg('비밀번호를 바꿨어요. 다른 기기에서는 새 비밀번호로 다시 로그인하세요.');
        });
      },
    })
  );
  $('#cl-cur').focus();
}

function clDeleteForm() {
  const sub = $('#cl-sub');
  sub.replaceChildren(
    el('p', { class: 'cl-msg err', text: '계정과 클라우드에 있는 모든 메모 · 할 일 · 이미지가 지워지고 되돌릴 수 없어요.\n각 컴퓨터에 저장된 메모는 그대로 남아요.' }),
    el('div', { class: 'cl-fields' },
      el('label', {}, '비밀번호', el('input', { id: 'cl-del-pw', type: 'password', autocomplete: 'current-password' })),
      el('label', {}, '확인을 위해 "삭제" 라고 입력', el('input', { id: 'cl-del-confirm', autocomplete: 'off' }))),
    el('button', {
      type: 'button', class: 'ghost-btn danger', text: '계정 영구 삭제',
      onclick: () => {
        if ($('#cl-del-confirm').value.trim() !== '삭제') return clMsg('"삭제" 라고 입력해 주세요.', true);
        clBusyRun('삭제하는 중…', async () => {
          const r = await api.cloud.remove({ password: $('#cl-del-pw').value });
          if (!r.ok) throw new Error(r.error);
          settings = r.settings;
          renderSync();
          clShow('auth');
          clMsg('계정을 삭제했어요. 이 컴퓨터의 메모는 그대로예요.');
        });
      },
    })
  );
}

async function clLogout() {
  if (!confirm('이 기기에서 로그아웃할까요?\n메모는 이 컴퓨터에 그대로 남고, 다른 기기와 맞추는 것만 멈춰요.')) return;
  clBusyRun('로그아웃하는 중…', async () => {
    const r = await api.cloud.logout();
    if (!r.ok) throw new Error(r.error);
    settings = r.settings;
    renderSync();
    clShow('auth');
    clMsg('로그아웃했어요.');
  });
}

// ---------------------------------------------------------------- 연결
function bindCloud() {
  for (const b of $$('#cl-mode button')) b.addEventListener('click', () => clSetMode(b.dataset.v));
  $('#cl-go').addEventListener('click', () => {
    if (clView === 'auth') clSubmit();
    else if (clView === 'code') clShow('account');
    else closeCloud();
  });
  $('#cl-x').addEventListener('click', closeCloud);
  $('#cloud-dlg').addEventListener('cancel', (e) => {
    e.preventDefault();
    closeCloud();
  });
  for (const id of ['cl-server', 'cl-email', 'cl-pw', 'cl-pw2', 'cl-code']) {
    $('#' + id).addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !isImeKey(e)) {
        e.preventDefault();
        clSubmit();
      }
    });
  }
  $('#cl-code-ok').addEventListener('change', (e) => ($('#cl-go').disabled = !e.target.checked));
  $('#cl-code-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(clRecovery);
      clMsg('복사했어요. 메모장 등 안전한 곳에 붙여넣어 보관하세요.');
    } catch {
      clMsg('복사하지 못했어요. 코드를 직접 적어 두세요.', true);
    }
  });
  $('#cl-code-save').addEventListener('click', async () => {
    if (await api.cloud.saveCode({ code: clRecovery, email: settings.cloud.email })) clMsg('파일로 저장했어요. 이 컴퓨터가 아닌 곳에도 한 부 보관하세요.');
  });
  $('#cl-devices').addEventListener('click', clDevices);
  $('#cl-subscribe').addEventListener('click', clSubscribe);
  // 결제 페이지에서 돌아오면 구독 기간 · 결제 상태 새로고침
  window.addEventListener('focus', () => {
    if (clView === 'account' && $('#cloud-dlg').open) {
      if (/^브라우저에서 결제/.test($('#cl-msg').textContent)) clMsg('');
      clRefreshMe();
      clRefreshBilling();
    }
  });
  $('#cl-pwchange').addEventListener('click', clPwForm);
  $('#cl-logout').addEventListener('click', clLogout);
  $('#cl-delete').addEventListener('click', clDeleteForm);
  $('#set-cloud-open').addEventListener('click', openCloud);
  $('#cl-server-toggle').addEventListener('click', () => {
    const on = $('#cl-server-row').hidden;
    if (on) $('#cl-server').value = '';
    clShowServer(on);
    if (on) $('#cl-server').focus();
  });

  api.cloud.onStatus((s) => {
    const was = cloudState.state;
    cloudState = { ...s, user: s.user || cloudState.user };
    renderSync();
    renderCloudSummary();
    if (clView === 'account' && $('#cloud-dlg').open) clRenderAccount();
    if (s.state === 'loggedout' && was !== 'loggedout') toast('클라우드에서 로그아웃되었어요. 다시 로그인해 주세요.');
    if (s.state === 'readonly' && was !== 'readonly') toast('클라우드 구독이 끝나 읽기 전용이 됐어요. 메모는 이 컴퓨터에 그대로 저장돼요.');
  });
  api.onSettingsChanged((s) => {
    settings = s;
    renderSync();
    renderCloudSummary();
  });
}

async function initCloud() {
  bindCloud();
  cloudState = await api.cloud.status();
  renderSync();
}
