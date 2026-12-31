'use strict';
// Daily Memo 클라우드: 로그인 · 가입 · 비밀번호 찾기 · 계정 관리 화면과 상태 표시
// (app.js 보다 먼저 읽힌다 — settings, openSettings 등은 호출 시점에 app.js 의 것을 쓴다)

let cloudState = { state: 'off' };
let clMode = 'login';
let clView = 'auth'; // auth | social | code | account
let clRecovery = '';
let clBusy = false;

const CL_STATE = {
  online: '클라우드 · 실시간',
  connecting: '클라우드 연결 중…',
  offline: '클라우드 · 오프라인',
  get readonly() { return isWeb() ? '구독 만료 · 읽기 전용' : '구독 만료 · 이 기기에 저장'; },
  loggedout: '클라우드 · 다시 로그인',
  error: '클라우드 오류',
  off: '클라우드',
};

// 웹은 구독이 끝나면 보기만 한다. 앱은 기기에 파일로 저장하므로 계속 쓸 수 있다
const isWeb = () => api.platform === 'web';
// 애플 · 구글 플레이 규칙: 스토어에서 받은 휴대폰 앱에는 구독 단추 · 요금 · 결제 페이지로 가는 길을 둘 수 없다 (구독은 컴퓨터 · 웹에서)
const noPay = api.platform === 'ios' || !!api.storeApp;
const canPay = () => !!(clBilling && clBilling.enabled) && !noPay;
const webExpired = () => isWeb() && cloudActive()
  && (cloudState.state === 'readonly' || (cloudState.state !== 'online' && !!cloudState.user && !cloudState.user.active)); // 만료된 채 연결이 끊긴 때도

const cloudActive = () => !!(settings && settings.cloud && settings.cloud.enabled);
const clFmtDate = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
};
const clFmtBytes = (n) => (n >= 1024 ** 3 ? +(n / 1024 ** 3).toFixed(1) + 'GB' : n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + 'KB' : (n / 1024 / 1024).toFixed(1) + 'MB');

function clPlanText(u) {
  if (!u) return '';
  const until = clFmtDate(u.planUntil);
  if (!u.active) return `만료됨 (${until})` + (isWeb() ? ' · 읽기 전용' : '');
  return `${u.plan === 'trial' ? '무료 체험' : '구독 중'} · ${until}까지`;
}

// 사이드바 아래 상태 칩 (app.js renderSync 에서 부름)
function cloudChip() {
  const s = cloudState;
  let text = CL_STATE[s.state] || '클라우드';
  if ((s.state === 'offline' || s.state === 'readonly') && s.pending) text += ` · 대기 ${s.pending}`;
  const lines = [`${settings.cloud.email} · ${settings.cloud.server}`];
  if (s.state === 'online') lines.push('모든 기기와 실시간으로 맞추는 중');
  if (s.state === 'offline') lines.push(isWeb()
    ? '연결이 끊겨 아직 클라우드에 올리지 못했어요. 다시 연결될 때까지 이 탭을 닫지 마세요.'
    : '연결이 끊겨 이 기기에만 저장 중이에요. 다시 연결되면 자동으로 올라가요.', '클릭: 지금 다시 연결');
  if (s.state === 'readonly') lines.push(isWeb()
    ? '구독이 끝나 웹에서는 보기만 할 수 있어요. 앱을 설치하면 계속 쓸 수 있어요.'
    : '구독이 끝나 다른 기기와 맞추지 않아요. 메모는 이 기기에 그대로 저장돼요.');
  if (s.state === 'loggedout' && !s.error) lines.push('다른 곳에서 로그아웃되었어요. 클릭해서 다시 로그인하세요.');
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
  $('#cl-social-view').hidden = view !== 'social';
  $('#cl-code-view').hidden = view !== 'code';
  $('#cl-account').hidden = view !== 'account';
  const go = $('#cl-go');
  if (view === 'auth') clSetMode(clMode);
  if (view === 'social') clRenderSocial();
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
// 이용약관 · 개인정보 처리방침은 기본 서버의 것이다
const clNeedTerms = () => $('#cl-server').value.trim().replace(/\/+$/, '') === CLOUD_SERVER;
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
  clRenderTerms();
  clRenderProviders();
  $('#cl-pw-label').textContent = m === 'login' ? '비밀번호' : m === 'register' ? '비밀번호 (8자 이상)' : '새 비밀번호 (8자 이상)';
  $('#cl-pw').autocomplete = m === 'login' ? 'current-password' : 'new-password';
  $('#cl-go').textContent = { login: '로그인', register: '가입하기', recover: '메모 되찾기' }[m];
  $('#cl-go').disabled = false;
  $('#cl-mode-hint').textContent = {
    login: '이미 가입했다면 같은 이메일 · 비밀번호로 로그인하세요. 이 기기의 메모와 클라우드의 메모가 합쳐져요.',
    register: '처음 가입하면 무료 체험이 바로 시작되고, 이 기기의 메모가 암호화되어 올라가요.',
    recover: '가입할 때 받은 복구 코드로 새 비밀번호를 정해요. 다른 기기는 모두 로그아웃돼요.',
  }[m];
  clMsg('');
}

function clRenderTerms() {
  const [mail, social] = $$('.cl-terms-row');
  mail.hidden = !(clMode === 'register' && clNeedTerms());
  social.hidden = !(clSocial && clSocial.step === 'new' && clNeedTerms());
}

// ---------------------------------------------------------------- 로그인 방법 (서버가 켠 것만)
// 각 회사가 안내하는 로그인 버튼 모양: 로고 + "…로 계속하기"
const CL_LOGOS = {
  kakao: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 3C6.48 3 2 6.54 2 10.9c0 2.8 1.86 5.27 4.66 6.67l-.95 3.5c-.08.31.27.56.54.38l4.18-2.77c.51.05 1.04.08 1.57.08 5.52 0 10-3.54 10-7.9S17.52 3 12 3z"/></svg>',
  google: '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>',
  microsoft: '<svg viewBox="0 0 21 21" aria-hidden="true"><path fill="#f25022" d="M1 1h9v9H1z"/><path fill="#7fba00" d="M11 1h9v9h-9z"/><path fill="#00a4ef" d="M1 11h9v9H1z"/><path fill="#ffb900" d="M11 11h9v9h-9z"/></svg>',
  apple: '<svg viewBox="0 0 17 20" aria-hidden="true"><path fill="currentColor" d="M14.1 10.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9-1.7 0-3.3 1-4.2 2.6-1.8 3.1-.5 7.7 1.3 10.2.9 1.2 1.9 2.6 3.2 2.6 1.3-.1 1.8-.8 3.3-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.1-2.5 1-1.4 1.4-2.8 1.4-2.9-.1 0-2.7-1-2.7-4.1zM11.6 3c.7-.9 1.2-2 1.1-3.2-1 0-2.3.7-3 1.6-.7.8-1.3 2-1.1 3.1 1.1.1 2.3-.6 3-1.5z"/></svg>',
};
let clProv = null; // { server, providers, verifyEmail }
async function clLoadProviders() {
  clRenderTerms();
  const server = $('#cl-server').value.trim();
  if (!server || !api.cloud.providers) return;
  if (clProv && clProv.server === server) return clRenderProviders();
  clProv = { server, providers: [], verifyEmail: false };
  clRenderProviders();
  const r = await api.cloud.providers({ server });
  if ($('#cl-server').value.trim() !== server) return;
  clProv = r.ok ? { server, providers: r.providers || [], verifyEmail: !!r.verifyEmail } : null;
  clRenderProviders();
  // 인터넷이 끊겨 있었으면 돌아왔을 때 단추가 나오게
  if (!r.ok) setTimeout(() => !clProv && $('#cloud-dlg').open && clView === 'auth' && clLoadProviders(), 3000);
}
function clRenderProviders() {
  const p = clProv || { providers: [], verifyEmail: false };
  const social = $('#cl-social');
  const show = p.providers.length > 0 && clMode !== 'recover';
  social.hidden = !show;
  $('#cl-or').hidden = !show;
  if (show && social.dataset.for !== p.providers.map((x) => x.id).join()) {
    social.dataset.for = p.providers.map((x) => x.id).join();
    social.replaceChildren(
      ...p.providers.map((x) => {
        const b = el('button', { type: 'button', class: 'cl-social-btn ' + x.id, 'data-provider': x.id });
        b.innerHTML = CL_LOGOS[x.id] || '';
        b.append(`${x.name}로 계속하기`);
        b.addEventListener('click', () => clOauthStart(x));
        return b;
      })
    );
  }
  $('#cl-ecode-row').hidden = !(clMode === 'register' && p.verifyEmail);
}

// 가입 인증 코드 받기 (30초에 한 번)
let clCodeWait = 0;
async function clSendCode() {
  const server = $('#cl-server').value.trim();
  const email = $('#cl-email').value.trim();
  if (!/^\S+@\S+\.\S+$/.test(email)) return clMsg('이메일을 먼저 입력하세요.', true);
  const btn = $('#cl-ecode-send');
  btn.disabled = true;
  clMsg('인증 메일을 보내는 중…');
  const r = await api.cloud.emailCode({ server, email });
  if (!r.ok) {
    btn.disabled = false;
    return clMsg(r.error, true);
  }
  clMsg(`${email} 로 인증 코드를 보냈어요. 메일이 안 보이면 스팸함도 확인해 주세요.`);
  $('#cl-ecode').focus();
  clCodeWait = 30;
  const tick = () => {
    btn.textContent = clCodeWait > 0 ? `다시 받기 (${clCodeWait})` : '다시 받기';
    btn.disabled = clCodeWait > 0;
    if (clCodeWait-- > 0) setTimeout(tick, 1000);
  };
  tick();
}

// ---------------------------------------------------------------- 소셜 로그인
// 브라우저에서 로그인 → 앱은 몇 초마다 결과를 묻는다 → 메모 잠금 비밀번호로 마무리
let clSocial = null; // { id, name, step: 'wait' | 'unlock' | 'new', email }
function clOauthStart(p) {
  const server = $('#cl-server').value.trim();
  clOauthWait(api.cloud.oauthStart({ server, provider: p.id }), p.name);
}
// 서버가 거절한 것이 아니라 묻고 답하는 길이 끊긴 것인지
const clLost = (r) => !r.ok && /^(network|internal|rate_limited|http_(5\d\d|429))$/.test(r.code || '');
// started: { ok, id } 를 주는 약속. 웹은 로그인하고 돌아온 뒤 여기서부터 이어진다 (mobile/src/web.js)
function clOauthWait(started, name, now) {
  clSocial = { name, step: 'wait' };
  const me = clSocial;
  clShow('social');
  clMsg('');
  started.then(async (r) => {
    if (clSocial !== me) return;
    if (!r.ok) return clOauthFail(r.error);
    me.id = r.id;
    const until = Date.now() + 14 * 60_000;
    let missed = 0;
    while (clSocial === me && me.step === 'wait') {
      if (!now) await new Promise((res) => setTimeout(res, 2000));
      now = false;
      if (clSocial !== me) return;
      if (Date.now() > until) return clOauthFail('로그인 시간이 지났어요. 다시 시도해 주세요.');
      const q = await api.cloud.oauthPoll({ id: me.id });
      if (clSocial !== me) return;
      // 브라우저로 넘어가 앱이 잠들거나 와이파이가 바뀌면 묻던 것이 끊긴다. 서버가 안 된다고 한 것이 아니면 계속 기다린다
      if (clLost(q)) {
        if (++missed === 3) clMsg(q.error, true);
        continue;
      }
      if (missed >= 3) clMsg('');
      missed = 0;
      if (!q.ok) return clOauthFail(q.error);
      if (q.status === 'expired') return clOauthFail('로그인 시간이 지났어요. 다시 시도해 주세요.');
      if (q.status === 'done') {
        Object.assign(me, { step: q.account === 'new' ? 'new' : 'unlock', email: q.email, name: q.name || me.name });
        clRenderSocial();
        setTimeout(() => $('#cl-lock').focus(), 30);
      }
    }
  });
}
function clOauthFail(text) {
  clSocial = null;
  if (api.cloud.oauthCancel) api.cloud.oauthCancel();
  clShow('auth');
  clMsg(text, true);
}
function clOauthBack() {
  clSocial = null;
  if (api.cloud.oauthCancel) api.cloud.oauthCancel();
  clShow('auth');
}
function clRenderSocial() {
  const x = clSocial;
  if (!x) return;
  const t = $('#cl-sv-text');
  const go = $('#cl-go');
  const isNew = x.step === 'new';
  $('#cl-sv-fields').hidden = x.step === 'wait';
  $('#cl-lock2-row').hidden = !isNew;
  $('#cl-lock-agree-row').hidden = !isNew;
  clRenderTerms();
  $('#cl-lock').autocomplete = isNew ? 'new-password' : 'current-password';
  $('#cl-lock-label').textContent = isNew ? '메모 잠금 비밀번호 (8자 이상)' : '메모 잠금 비밀번호';
  if (x.step === 'wait') {
    t.replaceChildren(`브라우저에서 ${x.name} 로그인을 마쳐 주세요.`, el('br'), el('small', { class: 'hint', text: '로그인이 끝나면 여기로 자동으로 이어져요.' }));
    $('#cl-sv-hint').textContent = '';
    go.textContent = '기다리는 중…';
    go.disabled = true;
    return;
  }
  t.replaceChildren(el('b', { text: x.email }), ` (${x.name})`, isNew ? '로 가입해요.' : ' 계정이에요.');
  $('#cl-sv-hint').textContent = isNew
    ? '메모는 이 비밀번호로 만든 열쇠로 암호화돼요. 그래서 서버(운영자 포함)도 메모를 볼 수 없어요. 새 기기에서 처음 로그인할 때 한 번 입력해요.'
    : '이 계정을 만들 때 정한 메모 잠금 비밀번호예요. 이메일로 가입했다면 그때의 비밀번호예요. 잊었다면 "다른 방법으로 로그인" → 비밀번호 찾기에서 복구 코드로 바꿀 수 있어요.';
  go.textContent = isNew ? '가입하기' : '잠금 풀기';
  go.disabled = false;
}
function clOauthFinish() {
  const x = clSocial;
  if (!x || x.step === 'wait') return;
  const password = $('#cl-lock').value;
  if (!password) return clMsg('메모 잠금 비밀번호를 입력하세요.', true);
  if (x.step === 'new') {
    if (password.length < 8) return clMsg('잠금 비밀번호는 8자 이상으로 해 주세요.', true);
    if (password !== $('#cl-lock2').value) return clMsg('잠금 비밀번호 확인이 맞지 않아요.', true);
    if (clNeedTerms() && !$('#cl-lock-terms').checked) return clMsg(CL_TERMS, true);
    if (!$('#cl-lock-agree').checked) return clMsg('안내를 읽고 확인란을 체크해 주세요.', true);
  }
  clBusyRun((x.step === 'new' ? '계정을 만드는 중…' : '잠금을 푸는 중…') + ' (암호 키를 만드느라 몇 초 걸릴 수 있어요)', async () => {
    const r = await api.cloud.oauthFinish({ id: x.id, password });
    if (!r.ok) {
      if (r.code === 'oauth_ticket') {
        clOauthFail(r.error);
        return;
      }
      throw new Error(r.error);
    }
    clSocial = null;
    $('#cl-lock').value = $('#cl-lock2').value = '';
    $('#cl-lock-agree').checked = $('#cl-lock-terms').checked = false;
    clSignedIn(r, '로그인했어요. 메모를 맞추는 중이에요.');
  });
}

function openCloud() {
  const d = $('#cloud-dlg');
  $('#cl-server').value = $('#cl-server').value || settings.cloud.server || CLOUD_SERVER;
  // 기본 서버가 아닌 주소를 쓰던 사람에게만 주소 칸을 보여 준다
  clShowServer($('#cl-server').value.replace(/\/+$/, '') !== CLOUD_SERVER);
  $('#cl-email').value = $('#cl-email').value || settings.cloud.email || '';
  for (const id of ['cl-pw', 'cl-pw2', 'cl-code']) $('#' + id).value = '';
  for (const id of ['cl-agree', 'cl-terms', 'cl-lock-agree', 'cl-lock-terms']) $('#' + id).checked = false;
  for (const id of ['cl-lock', 'cl-lock2', 'cl-ecode']) $('#' + id).value = '';
  if (clSocial) clOauthBack();
  clMsg('');
  // 이미 계정이 있는 상태(다시 로그인)면 로그인 화면부터
  if (cloudActive()) clMode = 'login';
  clShow(cloudActive() && cloudState.state !== 'loggedout' ? 'account' : 'auth');
  if (!d.open) d.showModal();
  clLoadProviders();
  setTimeout(() => {
    if (clView !== 'auth' || softKeys()) return;
    const first = ['cl-server', 'cl-email', 'cl-pw'].map((id) => $('#' + id)).find((i) => !i.value);
    (first || $('#cl-pw')).focus();
  }, 30);
}

async function closeCloud() {
  if (clView === 'code' && !$('#cl-code-ok').checked) {
    if (!(await ask({ title: '복구 코드를 보관하지 않고 닫을까요?', text: '이 코드는 다시 볼 수 없어요. 비밀번호를 잊으면 메모를 되찾을 수 없게 돼요.', ok: '그냥 닫기', cancel: '돌아가서 보관하기', danger: true }))) return;
  }
  if (clSocial) clOauthBack();
  clCodeSeen();
  clRecovery = '';
  $('#cl-code-text').textContent = '';
  $('#cloud-dlg').close();
  renderCloudSummary();
}

// 앱 잠금이 걸리면 열린 창을 모두 닫는다. 복구 코드는 다시 볼 수 없으니, 보관하기 전이었으면 풀었을 때 다시 띄운다.
// 소셜 로그인을 하러 다녀온 사이에 잠겼을 때도
function clResumeCode() {
  if (!(clRecovery || clSocial) || $('#cloud-dlg').open) return false;
  $('#cloud-dlg').showModal();
  return true;
}

// 복구 코드 보여 주기. 보관했다고 하기 전에 앱이 꺼지면 (휴대폰은 다른 앱에 가 있는 사이 끄기도 한다) 다음에 켤 때 또 보여 준다
function clShowCode(code) {
  clRecovery = code;
  $('#cl-code-text').textContent = code;
  $('#cl-code-ok').checked = false;
  clShow('code');
  clMsg('');
}
function clCodeSeen() {
  if (!settings.cloud.codeLeft) return;
  settings.cloud.codeLeft = false;
  api.cloud.codeSeen();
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

const CL_TERMS = '이용약관과 개인정보 처리방침을 보고 확인란을 체크해 주세요.';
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
  if (clMode === 'register' && clProv && clProv.verifyEmail && $('#cl-ecode').value.replace(/\D/g, '').length !== 6) {
    return clMsg('메일로 받은 인증 코드 6자리를 넣어 주세요. 아직 안 받았다면 "코드 받기" 를 누르세요.', true);
  }
  if (clMode === 'register' && clNeedTerms() && !$('#cl-terms').checked) return clMsg(CL_TERMS, true);
  if (clMode === 'register' && !$('#cl-agree').checked) return clMsg('안내를 읽고 확인란을 체크해 주세요.', true);
  const code = $('#cl-code').value.trim();
  if (clMode === 'recover' && code.replace(/[^0-9a-z]/gi, '').length !== 24) return clMsg('복구 코드 24자를 입력하세요.', true);

  const label = { login: '로그인하는 중…', register: '계정을 만드는 중…', recover: '메모를 되찾는 중…' }[clMode];
  clBusyRun(label + ' (암호 키를 만드느라 몇 초 걸릴 수 있어요)', async () => {
    const r = await api.cloud[clMode]({ server, email, password, code, emailCode: $('#cl-ecode').value.replace(/\D/g, '') });
    if (!r.ok) throw new Error(r.error);
    $('#cl-ecode').value = '';
    clSignedIn(r, clMode === 'recover' ? '새 비밀번호로 바꿨어요. 메모를 맞추는 중이에요.' : '로그인했어요. 메모를 맞추는 중이에요.');
  });
}

// 리눅스에서 키링이 없으면 로그인 정보를 저장할 수 없다 → 말없이 풀리지 않게 알려 준다
const clCantSave = () => !!settings.cloud && settings.cloud.canSave === false;
const CL_CANT_SAVE = '이 컴퓨터에서 키링(비밀번호 보관함)을 쓸 수 없어서, 앱을 끄면 다시 로그인해야 해요. gnome-keyring을 설치하고 켠 뒤 앱을 다시 실행해 주세요.';

// 로그인 · 가입이 끝난 뒤 (이메일 · 소셜 공통). 가입했으면 복구 코드부터
function clSignedIn(r, text) {
  {
    settings = r.settings;
    $('#cl-pw').value = $('#cl-pw2').value = $('#cl-code').value = '';
    if (typeof draft !== 'undefined' && draft) draft.sync.enabled = false;
    renderSync();
    renderCloudSummary();
    if (r.recoveryCode) return clShowCode(r.recoveryCode);
    clShow('account');
    clMsg(text);
  }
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
    let v = `${st} · ${per}` + (noPay ? '' : ` ${sub.amount.toLocaleString('ko-KR')}원`);
    if (sub.status !== 'canceled' && sub.nextCharge) v += ` · 다음 결제 ${clFmtDate(sub.nextCharge)}`;
    dl.append(el('dt', { text: '결제' }), el('dd', { text: v }));
  }
  if (clCantSave()) dl.append(el('dt', { text: '알림' }), el('dd', { text: CL_CANT_SAVE }));
  if (s.error && s.state !== 'online') dl.append(el('dt', { text: '알림' }), el('dd', { text: s.error }));
  clRenderPay();
  clRenderDeletePlan();
  // 서버가 관리자로 지정한 계정에만 (ADMIN_EMAILS)
  $('#cl-admin-row').hidden = !(u && u.admin && api.cloud.admin);
}

// ---------------------------------------------------------------- 끝나 감 안내 막대
// 체험 · 구독이 3일 안에 끝나면 (자동 결제 중이 아니면) 위에 안내. 자동 결제가 거절돼 다시 해 보는 중일 때도 (끝난 뒤 사흘까지 이어진다).
// 닫으면 그날은 다시 안 띄움
const PLAN_DISMISS = 'dm-plan-bar-closed';
let planBillingChecked = false;
function renderPlanBar() {
  const bar = $('#plan-bar');
  if (!bar) return;
  setReadOnly(webExpired());
  $('#plan-close').hidden = webExpired();
  const sub = clBilling && clBilling.subscription;
  const failed = !!sub && sub.status === 'past_due';
  const why = failed && sub.lastError ? ` (${sub.lastError})` : '';
  if (webExpired()) {
    if (!clBilling && !planBillingChecked && api.cloud.billing) {
      planBillingChecked = true; // "구독하기" 를 보일지 (결제를 받는 서버인지)
      clRefreshBilling().catch(() => {}).then(renderPlanBar);
    }
    bar.hidden = false;
    $('#plan-text').textContent = `${failed ? '구독 결제가 되지 않아' + why : '구독이 끝나'} 웹에서는 보기만 할 수 있어요. 컴퓨터 · 휴대폰 앱을 설치해 로그인하면 지금까지의 메모를 받아 계속 쓸 수 있어요.`;
    $('#plan-go').textContent = !canPay() ? '자세히' : failed ? '결제 관리' : '구독하기';
    return;
  }
  const u = cloudState.user;
  const auto = sub && sub.status === 'active';
  const left = u ? u.planUntil - Date.now() : 0;
  const key = u ? `${new Date().toDateString()}|${u.planUntil}` : '';
  let closed = '';
  try { closed = localStorage.getItem(PLAN_DISMISS) || ''; } catch {}
  const near = cloudActive() && u && u.planUntil && left <= 3 * 86400000 && left > -5 * 86400000 && closed !== key;
  // 띄우기 전에 한 번: 최신 만료일(다른 기기에서 구독했을 수도)과 자동 결제 여부를 물어 본다
  if (near && !planBillingChecked) {
    planBillingChecked = true;
    Promise.all([clRefreshMe(), api.cloud.billing ? clRefreshBilling() : null]).catch(() => {}).then(renderPlanBar);
    return;
  }
  // 연결이 끊겨 자동 결제 중인지 모르면 끝난다고 하지 않는다
  const show = near && (failed || (u.active && !auto && (u.plan === 'trial' || clBillingKnown)));
  bar.hidden = !show;
  if (!show) return;
  if (failed) {
    $('#plan-text').textContent = `구독 결제가 되지 않았어요${why}. `
      + (canPay() ? '결제 관리에서 카드를 바꾸면 바로 다시 결제돼요.' : '이메일로 보낸 안내를 확인해 주세요.');
    $('#plan-go').textContent = canPay() ? '결제 관리' : '자세히';
    return;
  }
  const days = Math.ceil(left / 86400000);
  const what = u.plan === 'trial' ? '무료 체험' : '구독';
  const when = days <= 1 ? '내일 안에' : `${days}일 뒤`;
  const tip = api.platform === 'web'
    ? '끝나면 웹에서는 보기만 할 수 있어요. 컴퓨터 · 휴대폰 앱을 설치해 로그인해 두면 메모가 그 기기에 저장돼요.'
    : '끝나도 메모는 이 기기에 그대로 있어요. 쓰는 기기마다 앱을 한 번씩 열어 동기화해 두세요.';
  $('#plan-text').textContent = `클라우드 ${what}이 ${when} 끝나요 (${clFmtDate(u.planUntil)}). ${tip}`;
  $('#plan-go').textContent = canPay() ? '구독하기' : '자세히';
}
function bindPlanBar() {
  $('#plan-go').addEventListener('click', () => openCloud());
  $('#plan-close').addEventListener('click', () => {
    const u = cloudState.user;
    try { localStorage.setItem(PLAN_DISMISS, `${new Date().toDateString()}|${u && u.planUntil}`); } catch {}
    $('#plan-bar').hidden = true;
  });
}

// ---------------------------------------------------------------- 구독 결제
// 서버가 결제를 받으면 (enabled) "구독하기" 버튼 → 결제 페이지를 브라우저로 연다.
// 돌아오면 (창에 다시 포커스) 구독 상태를 새로 가져온다.
let clBilling = null;
let clBillingKnown = false; // 서버의 답을 받았는지
function clRenderPay() {
  const b = clBilling;
  const box = $('#cl-pay');
  box.hidden = !canPay();
  if (box.hidden) return;
  const sub = b.subscription;
  const has = sub && sub.status !== 'canceled';
  const manage = has || (sub && sub.canResume);
  $('#cl-subscribe').textContent = manage ? '결제 관리' : '구독하기';
  $('#cl-subscribe').className = manage && sub.status !== 'past_due' ? 'ghost-btn' : 'primary-btn';
  const m = b.prices ? `월 ${b.prices.month.toLocaleString('ko-KR')}원 · 연 ${b.prices.year.toLocaleString('ko-KR')}원` : '';
  $('#cl-pay-note').textContent = has && sub.status === 'past_due'
    ? '카드를 바꾸면 바로 다시 결제돼요. 그대로 두면 하루에 한 번씩 다시 해 봐요.'
    : has
      ? '카드 바꾸기 · 자동 결제 멈추기 · 환불은 여기서 해요.'
      : manage
        ? '자동 결제 다시 켜기 · 환불은 여기서 해요.'
        : `${m} · 브라우저에서 카드를 등록해요.`;
}
async function clRefreshBilling() {
  if (!api.cloud.billing) return;
  const r = await api.cloud.billing();
  // 결제를 받지 않는 서버(직접 운영 등)는 404 → 버튼 숨김. 끊겼거나 서버가 잠깐 답하지 못하면 알던 것을 그대로 둔다
  if (r.ok || /404|not_found/.test(r.code)) {
    clBilling = r.ok ? r : null;
    clBillingKnown = true;
  }
  planBillingChecked = true;
  renderPlanBar();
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

async function clOpenAdmin() {
  const btn = $('#cl-admin');
  btn.disabled = true;
  clMsg('관리 화면을 여는 중…');
  const r = await api.cloud.admin();
  btn.disabled = false;
  if (!r.ok) return clMsg(r.error, true);
  clMsg('브라우저에서 관리 화면을 열었어요.');
}

async function clRefreshMe() {
  const r = await api.cloud.me();
  if (r.ok) {
    cloudState = { ...cloudState, user: r.user };
    if (clView === 'account') clRenderAccount();
    renderCloudSummary();
    if (planBillingChecked) renderPlanBar();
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

// 구독이 남은 채로 계정을 지우려 할 때: 사라지는 기간과 환불받는 길을 먼저 알려 준다
function clDeletePlan() {
  const u = cloudState.user;
  if (!u || !u.active || u.plan === 'trial') return [];
  const sub = clBilling && clBilling.subscription;
  const auto = sub && sub.status !== 'canceled';
  const out = [
    el('b', { text: `${clFmtDate(u.planUntil)}까지 쓸 수 있는 구독이 남아 있어요.` }),
    el('p', { text: `지금 삭제하면 남은 기간이 사라지고, 다시 가입해도 돌아오지 않아요.${auto ? ' 자동 결제는 바로 멈춰요.' : ''}` }),
  ];
  const paid = ((clBilling && clBilling.payments) || []).filter((p) => p.status === 'done' && (p.refunded || 0) < p.amount);
  if (!paid.length) return out;
  // refund: 서버가 환불 정책대로 계산한 것 { amount, why, self: 결제 관리에서 바로 환불받을 수 있는지 }
  const now = paid.find((p) => p.refund && p.refund.self);
  const last = paid[0];
  const won = (n) => n.toLocaleString('ko-KR') + '원';
  let text = '환불받을 금액이 있을 수 있어요. 삭제하기 전에 결제 관리에서 확인해 주세요.';
  if (now) text = `${now.refundUntil ? `${clFmtDate(now.refundUntil)}까지는 결제 관리에서 바로 전액` : `지금 결제 관리에서 바로 ${won(now.refund.amount)}을`} 환불받을 수 있어요. 환불받은 뒤에 삭제해 주세요.`;
  if (noPay && (now || !(last.refund && !last.refund.amount))) text = '환불받을 금액이 있을 수 있어요. 삭제하기 전에 웹 버전이나 컴퓨터 앱의 결제 관리에서 확인해 주세요.';
  else if (!now && last.refund && !last.refund.amount) text = last.period === 'year' ? '1년 구독은 쓴 개월 수만큼 빼고 환불하는데, 지금은 환불받을 금액이 없어요.' : last.refund.why;
  out.push(el('p', { text }));
  if ((now || !(last.refund && !last.refund.amount)) && canPay()) out.push(el('button', { type: 'button', class: 'ghost-btn', text: '결제 관리 열기', onclick: clSubscribe }));
  return out;
}
function clRenderDeletePlan() {
  const box = $('#cl-del-plan');
  if (!box) return;
  box.replaceChildren(...clDeletePlan());
  box.hidden = !box.childNodes.length;
}

function clDeleteForm() {
  // 결제 상태를 아직 못 받았으면 받아서 (다 받으면 clRenderAccount 가 다시 그린다)
  if (!clBilling) clRefreshBilling().catch(() => {});
  const sub = $('#cl-sub');
  sub.replaceChildren(
    el('div', { class: 'cl-del-plan', id: 'cl-del-plan', hidden: true }),
    el('p', { class: 'cl-msg err', text: '계정과 클라우드에 있는 모든 메모 · 할 일 · 이미지가 지워지고 되돌릴 수 없어요.\n각 기기에 저장된 메모는 그대로 남아요.' }),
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
          clMsg('계정을 삭제했어요. 이 기기의 메모는 그대로예요.');
        });
      },
    })
  );
  clRenderDeletePlan();
}

async function clLogout() {
  if (!(await ask({ title: '이 기기에서 로그아웃할까요?', text: '메모는 이 기기에 그대로 남고, 다른 기기와 맞추는 것만 멈춰요.', ok: '로그아웃' }))) return;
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
    else if (clView === 'social') clOauthFinish();
    else if (clView === 'code') clCodeSeen(), clShow('account');
    else closeCloud();
  });
  $('#cl-x').addEventListener('click', closeCloud);
  $('#cloud-dlg').addEventListener('cancel', (e) => {
    e.preventDefault();
    closeCloud();
  });
  for (const id of ['cl-server', 'cl-email', 'cl-ecode', 'cl-pw', 'cl-pw2', 'cl-code']) {
    $('#' + id).addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !isImeKey(e)) {
        e.preventDefault();
        clSubmit();
      }
    });
  }
  $('#cl-code-ok').addEventListener('change', (e) => ($('#cl-go').disabled = !e.target.checked));
  $('#cl-ecode-send').addEventListener('click', clSendCode);
  $('#cl-sv-back').addEventListener('click', clOauthBack);
  $('#cl-server').addEventListener('change', clLoadProviders);
  for (const id of ['cl-lock', 'cl-lock2']) {
    $('#' + id).addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !isImeKey(e)) {
        e.preventDefault();
        clOauthFinish();
      }
    });
  }
  $('#cl-code-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(clRecovery);
      clMsg('복사했어요. 메모장 등 안전한 곳에 붙여넣어 보관하세요.');
    } catch {
      clMsg('복사하지 못했어요. 코드를 직접 적어 두세요.', true);
    }
  });
  $('#cl-code-save').hidden = !!api.mobile && !isWeb(); // 휴대폰 앱은 복사만
  $('#cl-code-save').addEventListener('click', async () => {
    const text = `Daily Memo 클라우드 복구 코드\n\n계정: ${settings.cloud.email}\n복구 코드: ${clRecovery}\n\n비밀번호를 잊었을 때 이 코드로 메모를 되찾을 수 있습니다.\n이 코드와 비밀번호를 모두 잃으면 아무도(운영자 포함) 메모를 복구할 수 없습니다.\n`;
    try {
      if (await api.cloud.saveCode(text)) clMsg('파일로 저장했어요. 이 기기가 아닌 곳에도 한 부 보관하세요.');
    } catch {
      clMsg('파일로 저장하지 못했어요. 다른 곳에 저장하거나 코드를 직접 적어 두세요.', true);
    }
  });
  $('#cl-devices').addEventListener('click', clDevices);
  $('#cl-subscribe').addEventListener('click', clSubscribe);
  $('#cl-admin').addEventListener('click', clOpenAdmin);
  // 결제 페이지에서 돌아오면 구독 기간 · 결제 상태 새로고침
  window.addEventListener('focus', () => {
    if (cloudState.state === 'readonly' && !$('#cloud-dlg').open) clRefreshMe(); // 다시 구독하고 돌아왔을 때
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
    else clLoadProviders();
  });

  api.cloud.onStatus((s) => {
    const was = cloudState.state;
    if (s.email !== cloudState.email) {
      // 로그아웃했거나 다른 계정으로 로그인했다 → 앞 계정의 구독 · 결제를 보여 주지 않는다
      clBilling = null;
      clBillingKnown = planBillingChecked = false;
      cloudState = {};
    }
    if (s.state === 'online' && was !== 'online' && !clBillingKnown) planBillingChecked = false;
    cloudState = { ...s, user: s.user || cloudState.user };
    renderSync();
    renderCloudSummary();
    renderPlanBar();
    if (clView === 'account' && $('#cloud-dlg').open) clRenderAccount();
    if (s.state === 'loggedout' && was !== 'loggedout') toast(s.error || '클라우드에서 로그아웃되었어요. 다시 로그인해 주세요.');
    if (s.state === 'readonly' && was !== 'readonly') {
      toast(isWeb() ? '구독이 끝나 웹에서는 보기만 할 수 있어요.' : '클라우드 구독이 끝나 다른 기기와 맞추지 않아요. 메모는 이 기기에 그대로 저장돼요.');
    }
  });
  api.onSettingsChanged((s) => {
    settings = s;
    renderSync();
    renderCloudSummary();
  });
}

async function initCloud() {
  bindCloud();
  bindPlanBar();
  cloudState = await api.cloud.status();
  renderSync();
  renderPlanBar();
  if (settings.cloud.codeLeft) {
    clShowCode(await api.cloud.codeLeft());
    if (!locked) clResumeCode(); // 잠겨 있으면 풀었을 때 (tryUnlock)
  }
  // 켜 둔 채로 날이 바뀌는 경우
  setInterval(() => {
    const u = cloudState.user;
    if (cloudActive() && u && u.active && u.planUntil <= Date.now()) clRefreshMe(); // 켜 둔 사이에 끝났는지
    if (u && Math.abs(u.planUntil - Date.now()) < 3 * 86400000) planBillingChecked = false; // 자동 결제가 됐는지, 거절됐는지
    renderPlanBar();
  }, 3600_000);
}
