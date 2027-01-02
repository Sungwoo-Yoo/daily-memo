// 휴대폰 화면(src/phone.js)의 아래 메뉴를 차례로 눌러 보며 잰다. 화면 안에서 돈다:
// 아이폰(ios-selftest.js)은 그대로 부르고 (build.mjs 가 앞에 붙인다), 안드로이드(device.cjs)는 화면에 넣어 돌린다.
// 돌려주는 것: [[맞는지, 설명]]
/* global todayStr, addDays, openDaily, pullTodos, renderTodos, renderTree, current, dailyDates:writable, pinned:writable */
async function phoneTour() {
  const $ = (s) => document.querySelector(s);
  const Z = (ms) => new Promise((r) => setTimeout(r, ms));
  const till = async (fn) => {
    for (let i = 0; i < 60 && !fn(); i++) await Z(100);
    return !!fn();
  };
  const out = [];
  const ok = (v, text) => out.push([!!v, text]);
  const shown = (s) => !!($(s) && $(s).offsetWidth && $(s).offsetHeight);
  const go = (t) => $(`#tabs [data-to="${t}"]`).click();
  const fits = () => {
    const over = [...document.querySelectorAll('#app *')].filter((n) => n.offsetWidth && !n.closest('#toolbar, .nt-row, .chips') && n.getBoundingClientRect().right > innerWidth + 1);
    return over.length ? `넘침 ${over[0].id || over[0].className}` : '';
  };
  const t = todayStr();
  const old = addDays(t, -40);
  const day = window.api.daily;
  const pin = window.api.pinned;
  const mine = [`d${t}-tour1`, `d${old}-tour2`, 'ptour3'];
  try {
    await day.write(old, '<p>둘러보기 예전 메모 #둘러보기</p>', 'html', { flush: false });
    await pin.write({ id: mine[0], title: '둘러보기 회의록', format: 'html', content: '<p>둘러보기 오늘 글</p>' });
    await pin.write({ id: mine[1], title: '둘러보기 통화', format: 'html', content: '<p>둘러보기 그날 글</p>' });
    await pin.write({ id: mine[2], title: '둘러보기 안내', format: 'html', content: '<p>둘러보기 늘 보는 글</p>' });
    await window.api.todos.set([...Array(12)].map((_, i) => ({ id: 'tour' + i, text: `둘러보기 할 일 ${i + 1}`, done: i > 9, date: t, created: Date.now() + i })));
    await pullTodos(window.api.todos.ensure(t));
    renderTodos();
    dailyDates = new Set(await day.list());
    pinned = await pin.list();
    go('today');
    await openDaily(t);
    renderTree();
    await till(() => shown('#note-tabs'));
    const seen = () => [...document.querySelectorAll('.todo')].filter((n) => n.offsetHeight).length;
    ok(shown('#day-head') && $('#dh-no').textContent === String(Number(t.slice(8))) && !shown('#sidebar') && !fits(), `오늘: 큰 날짜 ${$('#dh-no').textContent} ${$('#dh-label').textContent} ${fits()}`);
    const few = seen();
    const label = $('#todo-more').textContent;
    $('#todo-more').click();
    const all = seen();
    $('#todo-more').click();
    const max = innerWidth > innerHeight ? 2 : 3; // 눕히면 2개
    ok(few === max && /^\d+개 더$/.test(label) && all >= 12 && seen() === max, `할 일: ${few}개와 "${label}", 펼치면 ${all}개, 접으면 ${seen()}개`);
    const names = [...document.querySelectorAll('.nt-row button')];
    const sub = names.find((b) => b.textContent === '둘러보기 회의록');
    sub.click();
    ok((await till(() => current.id === mine[0])) && $('#editor').textContent.includes('오늘 글') && shown('#todo-bar'), `그날의 메모 여러 개: ${names.map((b) => b.textContent).join(' | ')}`);
    await till(() => $('#dh-prev').textContent);
    $('#dh-prev').click();
    ok(await till(() => current.kind === 'daily' && current.date === addDays(t, -1) && $('#dh-no').textContent === String(Number(addDays(t, -1).slice(8)))), '흐린 숫자를 누르면 전날');

    go('cal');
    await till(() => shown('#cal-body .cg-d'));
    ok(shown('#pg-cal') && !shown('#main') && !fits(), `달력: ${$('#cal-big').textContent} 날짜 ${document.querySelectorAll('.cg-d').length}개 ${fits()}`);
    $('#cal-mode [data-v="year"]').click();
    ok((await till(() => document.querySelectorAll('.cy').length === 12)) && !fits(), `달력: 한 해 ${fits()}`);
    $('#cal-mode [data-v="week"]').click();
    ok((await till(() => document.querySelectorAll('#cal-body .dr').length === 7)) && !fits(), `달력: 한 주 ${$('#cal-big').textContent} ${fits()}`);

    go('list');
    await till(() => document.querySelectorAll('#list-body .mon').length);
    const months = [...document.querySelectorAll('#list-body .mon')].map((b) => b.dataset.m);
    ok(shown('#pg-list') && months.includes(t.slice(0, 7)) && months.includes(old.slice(0, 7)) && [...months].sort().reverse().join() === months.join() && !fits(), `메모: ${$('#list-count').textContent}, ${months.join(' ')} ${fits()}`);
    $('#find-q').value = '둘러보기';
    $('#find-q').dispatchEvent(new Event('input', { bubbles: true }));
    const hit = () => [...document.querySelectorAll('.dr-sub')].find((b) => b.textContent.includes('둘러보기 통화'));
    ok((await till(() => /찾음/.test($('#list-count').textContent) && hit())) && $('#list-body mark'), `찾기: ${$('#list-count').textContent}`);
    hit().click();
    ok(await till(() => current.id === mine[1] && shown('#main') && $('#dh-no').textContent === String(Number(old.slice(8)))), '찾은 메모를 누르면 그날로');
    go('list');
    $('#find-x').click();
    await till(() => !/찾음/.test($('#list-count').textContent));
    [...document.querySelectorAll('#list-chips button')][1].click();
    const card = () => [...document.querySelectorAll('.pin')].find((b) => b.textContent.includes('둘러보기 안내'));
    await till(card);
    card().click();
    ok((await till(() => current.id === mine[2] && shown('#dh-back'))) && !shown('#todo-bar') && shown('#pinned-title'), '자주 보는 메모: 카드 → 글');
    $('#dh-back').click();
    ok(await till(() => shown('#pg-list')), '"메모" 단추로 목록에 돌아옴');

    go('more');
    await till(() => document.querySelectorAll('.set-row').length > 4);
    const rows = [...document.querySelectorAll('#more-body .set-row')];
    ok(!fits() && rows.length >= 7, `설정: ${rows.map((r) => r.querySelector('b').textContent).join(', ')} ${fits()}`);
    rows.find((r) => r.textContent.startsWith('글꼴과')).click();
    ok(await till(() => $('#settings').open && shown('#settings fieldset[data-tab="look"]')), '설정 줄을 누르면 그 구역이 열림');
    const size = settings.fontSize;
    $('#set-size').value = '18';
    $('#set-back').click();
    ok(await till(() => !$('#settings').open && settings.fontSize === 18), '저장 단추 없이 "설정" 으로 나가면 저장됨');
    settings = await api.settings.set({ fontSize: size });
    applyEditorDefaults();
    const find = (t) => [...document.querySelectorAll('#more-body .set-row')].find((r) => r.textContent.startsWith(t));
    find('앱 잠금').click();
    $('#set-lock-on').click();
    ok(shown('#set-lock-pin') && shown('#set-pin-go'), '앱 잠금: 켜면 PIN 칸이 나옴');
    $('#set-back').click();
    ok((await till(() => !$('#settings').open)) && !settings.lock.enabled, 'PIN 을 안 적고 나가면 잠기지 않음');
    const titles = () => [...document.querySelectorAll('#more-body .set-row b')].map((b) => b.textContent).join();
    const was = rows.map((r) => r.querySelector('b').textContent).join();
    document.querySelector('.set-theme .on').click(); // 다시 그리게
    await Z(500);
    ok(titles() === was, '설정을 열었다 닫고 다시 그려도 줄이 그대로: ' + titles());
    for (const [t, d] of [['휴지통', '#trash-dlg'], ['도움말', '#help-dlg']]) {
      find(t).click();
      ok((await till(() => $(d).open)) && $(d).offsetHeight >= innerHeight - 1 && $(d).scrollWidth <= innerWidth, t + ': 한 화면으로 열림');
      $(d + ' .pg-back').click();
      ok(await till(() => !$(d).open), t + ': "설정" 으로 돌아옴');
    }
    const gone = { id: uid('p'), title: '복원 시험', format: 'html', content: '<p>글</p>' };
    await api.pinned.write(gone);
    await api.pinned.remove(gone.id);
    find('휴지통').click();
    const back = () => [...document.querySelectorAll('.trash-item')].find((x) => x.textContent.includes('복원 시험'));
    await till(back);
    back().querySelector('button').click();
    ok(await till(() => current.id === gone.id && shown('#editor-wrap') && !$('#trash-dlg').open), '휴지통에서 복원하면 그 메모가 보임');
    await api.pinned.remove(gone.id);
    pinned = await api.pinned.list();
  } catch (e) {
    ok(false, '둘러보다 멈춤: ' + ((e && e.stack) || e));
  }
  if ($('#find-q').value) $('#find-x').click();
  const all = $('#list-chips button');
  if (all && !all.classList.contains('on')) all.click();
  go('today');
  await openDaily(t);
  await Z(300);
  for (const id of mine) await pin.remove(id).catch(() => {});
  return out;
}
if (typeof module !== 'undefined') module.exports = { phoneTour };
