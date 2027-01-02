// iOS 시뮬레이터 시험 (CI 전용 묶음에만 들어간다: DM_SELFTEST=1 node build.mjs)
// 앱 안에서 직접 시험하고, 결과는 Mac 쪽 test/ios-run.cjs 로 보낸다 (시뮬레이터는 Mac 의 localhost 를 같이 쓴다)
(async () => {
  const HOST = 'http://localhost:18081';
  const DAV = 'http://localhost:18080/';
  const results = [];
  const ok = (c, m) => results.push((c ? '✓ ' : '✗ ') + m);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms) => {
    const t = performance.now(); // 시계를 옮기는 시험이 있다
    while (performance.now() - t < ms) {
      try { if (await fn()) return true; } catch {}
      await sleep(250);
    }
    return false;
  };
  const T0 = Date.now();
  // 어디서 오래 걸리는지 알 수 있게 단계마다 Mac 쪽에 알린다
  const step = (m) => fetch(HOST + '/log', { method: 'POST', body: `[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}` }).catch(() => {});
  window.addEventListener('error', (e) => { results.push('pageerror: ' + e.message); step('pageerror: ' + e.message); });
  // 결과 보내기: 받았다는 답이 올 때까지 몇 번 더
  const send = async (phase, extra = {}) => {
    for (let i = 0; i < 5; i++) {
      try {
        const r = await fetch(HOST + '/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phase, results, ...extra }) });
        if (r.status < 300) return;
      } catch {}
      await sleep(2000);
    }
  };

  let phase = '';
  for (let i = 0; i < 5 && !phase; i++) {
    try { phase = (await (await fetch(HOST + '/phase')).text()).trim(); } catch (e) { await sleep(2000); }
  }
  if (!phase) { phase = '1'; results.push('✗ 시험 서버에 연결 못 함'); }
  step('phase ' + phase + ' 시작');
  try {
    await waitFor(() => window.api && /일/.test((document.querySelector('#note-title') || {}).textContent || ''), 60000);
    if (phase === '1') {
      step('화면 준비됨');
      ok(window.api.platform === 'ios' && document.body.classList.contains('is-mobile'), '앱 시작 (ios)');
      ok(!!window.MEMO_ASSET_BASE && window.MEMO_ASSET_BASE.includes('_capacitor_file_'), '이미지 주소: ' + window.MEMO_ASSET_BASE);
      // 웹뷰는 viewport 설정을 적용하기 전에 잠깐 폭을 980 으로 알려 준다 → 실제 화면 폭이 될 때까지 기다렸다 잰다
      await waitFor(() => innerWidth === screen.width, 10000);
      // 화면 배치: 761px 이상(아이패드)은 사이드바와 편집기가 나란히, 그보다 좁으면 아래 메뉴
      const wide = innerWidth > 760;
      const sb = document.querySelector('#sidebar').getBoundingClientRect();
      const edr = document.querySelector('#editor').getBoundingClientRect();
      const nav = document.querySelector('#tabs').getBoundingClientRect();
      ok(wide ? !nav.height && sb.width > 150 && sb.left >= 0 && edr.left >= sb.right - 1 : !sb.width && nav.height > 40 && nav.bottom <= innerHeight + 1,
        `화면 배치 ${innerWidth}×${innerHeight}: ${wide ? '사이드바 나란히' : '아래 메뉴'}`);
      ok(document.documentElement.scrollWidth <= innerWidth + 1, '가로로 넘치는 화면 없음 (' + document.documentElement.scrollWidth + ')');

      const ed = document.querySelector('#editor');
      ed.focus();
      const range = document.createRange();
      range.selectNodeContents(ed);
      range.collapse(false);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      document.execCommand('insertText', false, '시뮬레이터에서 쓴 메모');
      ok(await waitFor(() => /저장됨/.test(document.querySelector('#save-state').textContent), 8000), '자동 저장');

      step('자동 저장 확인');
      const c = document.createElement('canvas');
      c.width = 40; c.height = 30;
      const g = c.getContext('2d');
      g.fillStyle = '#d0542a';
      g.fillRect(0, 0, 40, 30);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const name = await window.api.saveAsset(new Uint8Array(await blob.arrayBuffer()), 'png');
      const w = await new Promise((res) => { const i = new Image(); i.onload = () => res(i.naturalWidth); i.onerror = () => res(-1); i.src = window.MEMO_ASSET_BASE + name; });
      ok(w === 40, '첨부 이미지 표시 (' + w + ')');

      step('이미지 확인');
      // 사진 줄이기: 세로로 찍은(회전 정보 6) 4032×3024 사진 → 긴 변 2560, 바로 선 JPEG
      {
        const pc = document.createElement('canvas');
        pc.width = 4032; pc.height = 3024;
        const pg = pc.getContext('2d');
        const gr = pg.createLinearGradient(0, 0, 4032, 3024);
        gr.addColorStop(0, '#7fb2e5'); gr.addColorStop(1, '#3a5f2a');
        pg.fillStyle = gr;
        pg.fillRect(0, 0, 4032, 3024);
        for (let k = 0; k < 30000; k++) {
          pg.fillStyle = `hsl(${(k * 37) % 360} 40% ${30 + (k % 40)}%)`;
          pg.fillRect((k * 7919) % 4032, (k * 6151) % 3024, 14, 9);
        }
        pg.fillStyle = '#f00';
        pg.fillRect(0, 0, 800, 600); // 왼쪽 위 → 바로 세우면 오른쪽 위
        const raw = new Uint8Array(await (await new Promise((r) => pc.toBlob(r, 'image/jpeg', 0.95))).arrayBuffer());
        const exif = [0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
        const photo = new File([raw.subarray(0, 2), new Uint8Array(exif), raw.subarray(2)], 'p.jpg', { type: 'image/jpeg' });
        const small = await compressImage(photo); // eslint-disable-line no-undef
        const si = new Image();
        si.src = URL.createObjectURL(new Blob([small.bytes], { type: 'image/' + small.ext }));
        await new Promise((r) => { si.onload = si.onerror = r; });
        const sc = document.createElement('canvas');
        sc.width = 100; sc.height = 100;
        const sg = sc.getContext('2d');
        if (si.naturalWidth) sg.drawImage(si, 0, 0, 100, 100);
        const px = sg.getImageData(95, 5, 1, 1).data;
        ok(si.naturalWidth === 1920 && si.naturalHeight === 2560 && px[0] > 200 && px[1] < 60 && small.bytes.length < photo.size * 0.7,
          `사진 줄이기 ${Math.round(photo.size / 1024)}KB → ${Math.round(small.bytes.length / 1024)}KB ${small.ext} ${si.naturalWidth}×${si.naturalHeight}`);
      }
      step('사진 줄이기 확인');
      const cfg = { enabled: true, type: 'webdav', webdav: { url: DAV, username: 'me', password: 'pw-secret' }, encryption: { enabled: true, passphrase: '같은비번' }, intervalMin: 5 };
      const r = await new Promise((res) => {
        window.api.sync.onStatus((s) => s.state !== 'syncing' && res(s));
        window.api.settings.set({ sync: cfg });
        setTimeout(() => res({ error: 'timeout' }), 60000);
      });
      // 시뮬레이터가 멈춰 앱을 다시 띄운 경우 앞 시도에서 이미 올라간 파일은 다시 올리지 않으므로 1개 이상이면 통과
      ok(r && !r.error && r.pushed >= 1, 'WebDAV 동기화 (기기 HTTP) ' + JSON.stringify(r && { pushed: r.pushed, pulled: r.pulled, error: r.error }));
      step('동기화 끝 ' + JSON.stringify(r));
      const t = await window.api.sync.test({ type: 'webdav', webdav: { url: DAV, username: 'me', password: 'wrong' } });
      ok(t && !t.ok && /인증|401|비밀번호가 맞지/.test(t.error || ''), '틀린 비밀번호는 거절: ' + (t && t.error));
      step('틀린 비밀번호 확인');
      await window.api.sync.now();
      await sleep(1500);
      await send('1', { next: 'restart' });
    } else if (phase === '3') {
      const seen = () => document.querySelector('#editor').textContent.split('시뮬레이터 빠른 메모').length - 1;
      await waitFor(() => seen() > 0, 60000);
      step('빠른 메모 ' + seen());
      await sleep(1500);
      const date = document.querySelector('#editor').textContent.includes('시뮬레이터에서 쓴 메모');
      ok(seen() === 1 && date, '빠른 메모가 오늘 메모에 한 번 추가됨 (' + seen() + ')');
      const line = (/\d\d:\d\d · \S+ 시뮬레이터 빠른 메모/.exec(document.querySelector('#editor').textContent) || [''])[0];
      ok(/· (아이폰|아이패드) /.test(line), '적은 시각 · 기기: ' + line);
      await send('3', { done: true });
    } else if (phase === 'kb' || phase === 'kbl') {
      // 진짜 자판: 켤 때 저절로 올라오지 않고, 로그인 칸 · 단추와 쓰는 줄이 자판 위에 보이고, 단추로 내려간다 (src/ui.js)
      /* global openCloud, clProv:writable, clSetMode, clMsg, CLOUD_SERVER, pullTodos, renderTodos, todayStr, typing */
      const $ = (s) => document.querySelector(s);
      const kb = () => document.body.classList.contains('kb');
      const land = phase === 'kbl', name = land ? 'land' : 'port';
      // 화면이 실제로 그려진 뒤에 찍는다 (느린 가상 맥에서는 배치가 끝나도 화면은 늦게 바뀐다)
      const drawn = () => Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), sleep(8000)]);
      const shot = async (n) => {
        const t = Date.now();
        await drawn();
        if (Date.now() - t > 400) step(`화면이 ${Date.now() - t}ms 늦게 그려짐 (${n})`);
        await fetch(HOST + '/shot', { method: 'POST', body: `${name}-${n}` }).catch(() => {});
      };
      // 기기가 알려 주는 자판 높이. 아이패드는 자판이 웹 화면을 덮는 높이를 주어서, 웹 화면이 자판 위에서 끝나면 0 이다
      let kh = 0, shown = false;
      window.addEventListener('keyboardDidShow', (e) => { kh = e.keyboardHeight; shown = true; });
      window.addEventListener('keyboardDidHide', () => { kh = 0; shown = false; });
      if (land) ok(await waitFor(() => innerWidth > innerHeight, 15000), `눕힘 ${innerWidth}×${innerHeight}`);
      await sleep(3000);
      const H = innerHeight, side = Math[land ? 'min' : 'max'](screen.width, screen.height);
      const kt = () => (kh ? H - kh : innerHeight); // 자판의 위 끝
      ok(!shown && !kb() && !typing() && H > side * 0.9, `켤 때 자판이 올라오지 않음 (${name} ${innerWidth}×${H}, 화면 ${side})`);
      const up = async () => { const r = await waitFor(() => shown && kb() && kt() < H - 140, 8000); await sleep(700); return r; };
      const down = async () => { const r = await waitFor(() => !shown && !kb() && innerHeight === H, 6000); await sleep(400); return r; };
      const box = (s) => (typeof s === 'string' ? $(s) : s).getBoundingClientRect();
      const above = (s) => { const r = box(s); return r.height > 0 && r.top >= -1 && r.bottom <= kt() + 1; };
      const where = (...list) => list.map((s) => `${s} ${Math.round(box(s).top)}~${Math.round(box(s).bottom)}`).join(', ') + ` · 자판 위 끝 ${Math.round(kt())} · 웹 화면 ${innerHeight}`;

      const isPhone = Math.min(screen.width, screen.height) <= 500;
      if (isPhone && !land) { // 아래 메뉴를 모두 눌러 본다 (test/phone-tour.cjs)
        step('둘러보기');
        for (const [good, text] of await phoneTour()) ok(good, text);
        for (const t of ['cal', 'list', 'more', 'today']) {
          $(`#tabs [data-to="${t}"]`).click();
          await sleep(900);
          if (t !== 'today') await shot('0' + t);
        }
      }

      // 할 일이 많아도 메모가 보인다
      await window.api.todos.set([...Array(12)].map((_, i) => ({ id: 'kb' + i, text: `할 일 ${i + 1}`, done: i % 5 === 4, date: todayStr(), created: Date.now() + i })));
      await pullTodos(window.api.todos.ensure(todayStr()));
      renderTodos();
      await sleep(500);
      const room = Math.min(box('#editor-wrap').bottom, box('#main').bottom) - box('#editor-wrap').top; // 화면에 보이는 높이
      ok(room > H * (isPhone ? (land ? 0.25 : 0.38) : land ? 0.35 : 0.45), `할 일 12개일 때 보이는 메모 자리 ${Math.round(room)}/${H}`);
      await shot('1main');

      step('로그인 창');
      clProv = { server: CLOUD_SERVER, providers: [{ id: 'kakao', name: '카카오' }, { id: 'google', name: 'Google' }, { id: 'apple', name: 'Apple' }], verifyEmail: true }; // 서버에 묻지 않게
      openCloud();
      await sleep(1500);
      ok(!shown && !kb(), '로그인 창을 열어도 자판이 저절로 올라오지 않음');
      await shot('2login');
      for (const f of ['#cl-email', '#cl-pw']) {
        $(f).focus();
        const need = land ? [f, '#cl-go'] : ['#cl-email', '#cl-pw', '#cl-go'];
        ok((await up()) && need.every(above), `로그인 ${f}: ` + where(...need));
        await shot('3login' + f.slice(3));
      }
      // 가입은 적을 것이 많아 화면보다 길다: 안내 글과 단추는 늘 자판 위에
      clSetMode('register');
      clMsg('시험 안내 글이에요. 자판 위에 보여야 해요.', true);
      $('#cl-ecode').focus();
      await sleep(900);
      ok(kb() && ['#cl-msg', '#cl-go'].every(above) && box('#cl-ecode').top >= 0, '가입 안내: ' + where('#cl-ecode', '#cl-msg', '#cl-go'));
      await shot('3signup');
      clMsg('');
      clSetMode('login');
      document.activeElement.blur();
      ok(await down(), `자판을 내리면 원래 높이 ${innerHeight}/${H}`);
      $('#cloud-dlg').close();

      step('쓰기');
      const ed = $('#editor');
      ed.focus();
      const s = getSelection(), r = document.createRange();
      r.selectNodeContents(ed);
      r.collapse(false);
      s.removeAllRanges();
      s.addRange(r);
      for (let i = 1; i <= 25; i++) document.execCommand(i % 2 ? 'insertText' : 'insertParagraph', false, i % 2 ? `자판 위에서 쓰는 줄 ${i}` : null);
      // 아이폰이 밀어 놓은 창이 제자리로 오는 데 잠깐 걸릴 수 있다
      ok((await up()) && (await waitFor(() => above('#btn-kb-hide') && above('#toolbar'), 2000)), '쓸 때: ' + where('#toolbar', '#btn-kb-hide'));
      const c = s.getRangeAt(0).getClientRects()[0] || s.anchorNode.parentElement.getBoundingClientRect();
      const w = box('#editor-wrap');
      ok(c.top >= w.top - 1 && c.bottom <= Math.min(w.bottom, kt()) + 1, `쓰는 줄이 보임 ${Math.round(c.top)}~${Math.round(c.bottom)} (칸 ${Math.round(w.top)}~${Math.round(w.bottom)})`);
      await shot('4edit');
      $('#btn-kb-hide').click();
      ok(await down(), `단추로 자판 내리기 ${innerHeight}/${H}`);

      /* global mdOpen, mdLook, mdLine, mdClose, mdGood, phoneTour */
      step('마크다운');
      const views = await mdOpen(), looks = [];
      for (const v of ['edit', 'split', 'preview']) {
        looks.push(await mdLook(v));
        await shot('6md-' + v);
      }
      ok(mdGood(Math.min(screen.width, screen.height) <= 500, views, looks), `마크다운 (${views}): ` + JSON.stringify(looks));
      $('#md-view [data-v="edit"]').click();
      await sleep(500);
      const src = $('#md-src');
      src.focus();
      src.setSelectionRange(src.value.length, src.value.length);
      const opened = await up(), at = mdLine();
      ok(opened && at.top >= at.from - 2 && at.bottom <= Math.min(at.to, kt()) + 2, '마크다운 끝에 쓸 때 그 줄이 보임 ' + JSON.stringify(at));
      await shot('6md-keys');
      $('#btn-kb-hide').click();
      await down();
      await mdClose();

      // 휴대폰은 밝고 앱만 어둡게: 상태 표시줄 글자와 자판도 어두운 바탕에 맞게
      step('밝기');
      const pick = async (t) => { for (let i = 0; i < 3 && (await window.api.settings.get()).theme !== t; i++) { $('#btn-theme').click(); await sleep(500); } };
      const dark = () => matchMedia('(prefers-color-scheme: dark)').matches;
      const was = dark();
      await pick(was ? 'light' : 'dark');
      ok(await waitFor(() => dark() !== was, 5000), `앱에서 고른 밝기를 기기도 따름 (${was ? '어두운' : '밝은'} 휴대폰)`);
      ed.focus();
      await up();
      await shot('5theme');
      ed.blur();
      await window.api.settings.set({ theme: 'system' });
      ok(await waitFor(() => dark() === was, 5000), "'시스템 따라' 로 되돌림");
      await down();

      // 내려 두었다가 다음 날 다시 열면 바로 새 날의 메모 (화면의 시계만 하루 앞으로). 앱이 잠드는 때가 그때그때 달라 세 번
      if (!land) {
        /* global lastToday, opening, composing, current */
        step('다음 날');
        const D = Date, now = D.now.bind(D), seen = [];
        let off = 0, next = 0, back = 0;
        window.Date = class Date extends D {
          constructor(...a) { if (a.length) super(...a); else super(now() + off); }
          static now() { return now() + off; }
        };
        // 앱이 잠드는 사이 밀린 소식은 돌아올 때 한꺼번에 오는데, 그때는 "가려졌다" 는 소식도 이미 보이는 상태로 읽힌다
        // → 어느 소식이든 오면 앱보다 먼저(capture) 시계를 옮긴다
        window.addEventListener('visibilitychange', () => {
          off = next;
          seen.push(document.hidden ? '가려짐' : '보임');
          if (!document.hidden) back = performance.now();
        }, true);
        for (let i = 1; i <= 3; i++) {
          const day = $('#note-title').textContent;
          next = i * 864e5;
          back = seen.length = 0;
          fetch(HOST + '/home', { method: 'POST' }).catch(() => {});
          const came = await waitFor(() => back > 0, 60000);
          const moved = await waitFor(() => $('#note-title').textContent !== day, 4000), ms = Math.round(performance.now() - back);
          const good = came && moved && /오늘/.test($('#note-kicker').textContent);
          ok(good, `내려 두었다가 다음 날 열면 새 날의 메모 ${i}: ${came ? '' : '다시 올라온 소식 없음 · '}${day} → ${$('#note-title').textContent} (소식 ${seen}, ${ms}ms 안)`
            + (good ? '' : ' ' + JSON.stringify({ kicker: $('#note-kicker').textContent, today: new Date().toString().slice(0, 24), lastToday, opening, composing, current, toast: $('#toast')?.textContent })));
          await sleep(1000);
        }
      }
      await send(phase, { done: true });
    } else if (phase === 'login') {
      // 로그인 단추를 누르면 사파리가 열린다 (ios-run.cjs 가 사파리가 연 것을 확인하고 앱을 끈다)
      document.querySelector('#cl-server').value = 'http://127.0.0.1:18082';
      openCloud();
      await waitFor(() => document.querySelector('.cl-social-btn.google'), 15000);
      await send('login', { done: true });
      document.querySelector('.cl-social-btn.google').click();
    } else if (phase === 'login2') {
      /* global clSocial, closeCloud */
      const back = await waitFor(() => clSocial && clSocial.step === 'new' && document.querySelector('#cloud-dlg').open, 30000);
      await sleep(1200);
      await fetch(HOST + '/shot', { method: 'POST', body: 'login2' }).catch(() => {});
      ok(back, '사파리에 가 있는 사이 앱이 꺼져도 돌아오면 이어짐 (' + document.querySelector('#cl-sv-text').textContent + ')');
      await closeCloud();
      ok(!localStorage.getItem('dm-oauth') && !document.querySelector('#cloud-dlg').open, '그만두면 남는 것 없음');
      await send('login2', { done: true });
    } else if (phase === '4' || phase === '5') {
      // 쓰는 도중에 꺼짐 (안드로이드 시험 device.cjs 와 같다): 앞에서 쓰다 꺼진 메모를 보고, 4 면 다시 쉬지 않고 쓴다
      const N = 12, got = [];
      for (let i = 0; i < N; i++) {
        const c = ((await window.api.pinned.read('kill' + i).catch(() => null)) || {}).content || '';
        const m = /^V(\d+)_[^_]*_E(\d+)$/.exec(c);
        got.push(!c ? '없음' : m && m[1] === m[2] && c.split('가나다라 마바사 ').length === 801 + i * 60 ? m[1] : `깨짐(${c.length})`);
      }
      await step('꺼진 뒤 ' + [...new Set(got)].join(','));
      if (phase === '5') await send('5', { done: true });
      else {
        await window.api.settings.set({ sync: { enabled: false } });
        let v = (Date.now() % 1e6) * 1000; // 뒤의 세 자리가 몇 번째 고친 것인지
        const go = (v) => {
          for (let i = 0; i < N; i++) window.api.pinned.write({ id: 'kill' + i, title: '꺼짐 ' + i, format: 'md', content: `V${v}_` + '가나다라 마바사 '.repeat(800 + i * 60) + `_E${v}` });
        };
        go(v); // 첫 판은 저장이 끝난 것을 확인하고 시작한다
        await sleep(100);
        if (!(await window.__dm.vfs.flush())) await step('꺼진 뒤 저장 실패');
        setInterval(() => go(++v), 250);
        await step('쓰는 중');
      }
    } else {
      await waitFor(() => /시뮬레이터에서 쓴 메모/.test(document.querySelector('#editor').textContent), 20000);
      ok(document.querySelector('#editor').textContent.includes('시뮬레이터에서 쓴 메모'), '앱을 다시 켜도 메모 유지');
      step('메모 확인');
      const s = await window.api.settings.get();
      ok(s.sync.enabled && s.sync.webdav.password === 'pw-secret' && s.sync.encryption.passphrase === '같은비번', '키체인의 비밀번호 유지');
      await waitFor(() => window.__dm && window.__dm.syncHistory.length > 0, 60000);
      step('다시 켠 뒤 동기화 기록 ' + (window.__dm && window.__dm.syncHistory.length));
      const r2 = window.__dm.syncHistory[0];
      ok(r2 && !r2.error && r2.pushed === 0 && r2.pulled === 0, '다시 켠 뒤 동기화: 바뀐 것 없음 ' + JSON.stringify(r2 && { pushed: r2.pushed, pulled: r2.pulled, error: r2.error }));
      // 캡처에 키보드가 덮이지 않게
      if (document.activeElement) document.activeElement.blur();
      await sleep(800);
      await send('2', { done: true });
    }
  } catch (e) {
    results.push('✗ 시험 중 오류: ' + ((e && e.stack) || e));
    await send(phase, { crashed: true });
  }
})();
