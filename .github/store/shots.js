// App Store 스크린샷용: 앱 안에서 보기용 내용을 채우고 화면을 하나씩 연 다음, 찍어 달라고 Mac(run.cjs)에 알린다.
// 출시하는 앱에는 들어가지 않는다 (.github/workflows/store-shots.yml 이 시뮬레이터용 앱에만 넣는다)
(async () => {
  const HOST = 'http://localhost:18081';
  const Z = (ms) => new Promise((r) => setTimeout(r, ms));
  const tell = (p, b) => fetch(HOST + p, { method: 'POST', body: b }).catch(() => {});
  const q = (s) => document.querySelector(s);
  window.addEventListener('error', (e) => tell('/log', 'pageerror: ' + e.message));
  const shot = async (name) => {
    if (document.activeElement) document.activeElement.blur();
    await Z(900);
    await tell('/shot', name); // 다 찍은 뒤에 답이 온다
  };
  try {
    for (let i = 0; i < 200 && !(window.api && /일/.test((q('#note-title') || {}).textContent || '')); i++) await Z(200);
    const phase = (await (await fetch(HOST + '/phase')).text()).trim();
    const t = todayStr();
    const wide = innerWidth > 760;
    if (phase === 'seed') {
      // 직접 그린 풍경 (남의 사진을 쓰지 않는다)
      const c = document.createElement('canvas');
      c.width = 1600;
      c.height = 900;
      const g = c.getContext('2d');
      const sky = g.createLinearGradient(0, 0, 0, 900);
      for (const [k, v] of [[0, '#3f5f8a'], [0.45, '#e39a7b'], [0.75, '#f7d9a8']]) sky.addColorStop(k, v);
      g.fillStyle = sky;
      g.fillRect(0, 0, 1600, 900);
      g.fillStyle = '#fff1cf';
      g.beginPath();
      g.arc(1080, 430, 70, 0, 7);
      g.fill();
      for (const [y, a, col, s] of [[520, 90, '#a8748a', 1.3], [610, 80, '#74577d', 2.9], [710, 60, '#46415f', 5.2]]) {
        g.fillStyle = col;
        g.beginPath();
        g.moveTo(0, 900);
        for (let x = 0; x <= 1600; x += 4) g.lineTo(x, y - a * Math.sin(x / 210 + s) - a * 0.45 * Math.sin(x / 83 + s * 2) - 6 * Math.sin(x / 17));
        g.lineTo(1600, 900);
        g.fill();
      }
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
      const pic = await api.saveAsset(new Uint8Array(await blob.arrayBuffer()), 'jpg');
      const img = `<p><img src="memo://asset/${pic}"></p>`;
      const past = [
        '<p><b>주간 회의</b> #회의</p><ul><li>다음 주 일정 정하기</li><li>디자인 검토는 수요일 오전</li></ul>',
        `<p>퇴근길에 본 노을. 오랜만에 한 정거장 먼저 내려서 걸었다. #산책</p>${img}`,
        '<p><b>읽은 책</b> #책</p><p>짧은 글이라도 매일 쓰면 한 해가 남는다는 말이 좋았다.</p>',
        '<p>김치찌개 끓이는 법. 묵은지는 먼저 볶고, 물은 나중에. #요리</p>',
        '<p>아침 수영 40분. 어깨가 한결 가볍다. #운동</p>',
        '<p><b>여행 준비</b> #여행</p><ul><li>기차표 예매함</li><li>숙소는 역에서 걸어서 10분</li></ul><p></p>',
        '<p>부모님과 점심. 다음 달 생신 선물 이야기를 슬쩍 여쭤봤다. #가족</p>',
        '<p>첫눈. 창가에 앉아 한참을 구경했다.</p>',
        '<p><b>거래처 통화</b> #회의</p><p>견적은 금요일까지 보내기로.</p>',
        '<p>화분에 물 주기. 새잎이 두 장 났다.</p>',
        '<p>도서관에서 빌린 책 세 권. 반납은 월말까지. #책</p>',
        '<p>동생 생일. 케이크는 딸기로 골랐다. #가족</p>',
        '<p>저녁은 된장국과 두부구이. 간단해도 든든하다. #요리</p>',
        '<p>강변을 5km 뛰었다. 지난주보다 2분 빨라졌다. #운동</p>',
        '<p><b>새해 계획 초안</b></p><ul><li>아침에 30분 일찍 일어나기</li><li>한 달에 한 번 가까운 곳 다녀오기</li></ul><p></p>',
        '<p>오래된 사진을 정리했다. 십 년 전 여름이 생각났다.</p>',
        '<p>골목 끝 새 빵집. 소금빵이 맛있다. #산책</p>',
        '<p><b>송년 모임</b></p><p>토요일 저녁 7시, 역 앞에서 만나기.</p>',
        '<p>비가 와서 하루 종일 집에 있었다. 밀린 빨래를 끝냈다.</p>',
        '<p>치과 검진. 다음은 여섯 달 뒤.</p>',
      ];
      const rest = ['하루를 짧게 남긴다. ', '내일 할 일을 미리 적어 두니 마음이 편하다. ', '점심에는 새로 생긴 국숫집에 다녀왔다. ', '저녁에는 책을 조금 읽었다. '];
      const year = t.slice(0, 4);
      for (let k = 1; k < 330; k++) {
        const d = addDays(t, -k);
        if (d.slice(0, 4) !== year) break;
        if (k > 9 && (k * 7) % 11 < 4) continue;
        const body = k < 40 ? past[(k - 1) % past.length] : `<p>${rest.join('').repeat(1 + ((k * 13) % 9))}</p>`;
        await api.daily.write(d, body, 'html', { flush: false });
      }
      await api.daily.write(t, `<p><b>올해의 마지막 날</b> #일기</p><p>아침 일찍 일어나 동네 뒷산에 올랐다. 숨은 찼지만 해 뜨는 걸 보니 오길 잘했다.</p>${img}<p><b>새해에 하고 싶은 것</b></p><ul><li>하루에 한 줄이라도 적기</li><li>한 달에 책 두 권 읽기</li><li>봄에 부모님과 여행 가기</li></ul><p>저녁은 [[장보기]] 목록 보고 떡국 준비.</p>`, 'html');
      await api.pinned.write({ id: 'p1', title: '장보기', format: 'html', content: '<p>떡국떡, 소고기, 대파, 달걀, 김</p>' });
      await api.pinned.write({ id: 'p2', title: '읽을 책', format: 'html', content: '<p>올해 읽고 싶은 책 #책</p>' });
      await api.pinned.write({ id: 'p3', title: '여행 계획', format: 'md', content: '# 봄 여행\n\n부모님과 함께 가는 **2박 3일** #여행\n\n## 준비\n\n- [x] 기차표 예매\n- [x] 숙소 정하기\n- [ ] 맛집 찾아 두기\n- [ ] 우산 챙기기\n\n## 일정\n\n| 날 | 할 일 |\n|---|---|\n| 첫째 날 | 바닷가 산책, 시장 구경 |\n| 둘째 날 | 케이블카, 카페 |\n| 셋째 날 | 기념품 사고 돌아오기 |\n\n> 너무 빡빡하지 않게, 쉬엄쉬엄 다니기.' });
      const todo = [['가족 저녁 모임', '18:30'], ['떡국 재료 사기'], ['새해 인사 보내기'], ['책 반납하기', '', 1], ['아침 산책', '', 1]];
      await api.todos.set(todo.map(([text, time, done], i) => ({ id: 't' + i, text, done: !!done, date: t, ...(time ? { time } : {}), ...(done ? { doneDate: t, doneAt: Date.now() } : {}), created: 1000 + i })));
      await api.recurring.set([
        { id: 'r1', text: '물 여덟 잔 마시기', freq: 'daily', start: t },
        { id: 'r2', text: '분리수거', freq: 'weekly', days: [2, 5], start: t },
      ]);
      await api.settings.set({ theme: 'light', mdView: 'preview' });
      await Z(3000);
      return tell('/done', 'seed');
    }
    for (let i = 0; i < 50 && q('#launch'); i++) await Z(200);
    await Z(1500);
    await openDaily(t);
    await shot('1-today');
    if (wide) {
      const s = q('#search');
      s.value = '#여행';
      s.dispatchEvent(new Event('input', { bubbles: true }));
      await Z(900);
      await shot('2-find');
      s.value = '';
      s.dispatchEvent(new Event('input', { bubbles: true }));
      await Z(600);
    } else {
      // 휴대폰: 아래 메뉴 (mobile/src/phone.js)
      const tab = async (v) => {
        q(`#tabs [data-to="${v}"]`).click();
        await Z(1200);
      };
      await tab('list');
      await shot('2-find');
      await tab('cal');
      await shot('3-month');
      q('#cal-mode [data-v="year"]').click();
      await Z(900);
      await shot('4-year');
      await tab('today');
    }
    if (wide) {
      await openRange('month', t);
      await shot('3-month');
      await openRange('year', t);
      await shot('4-year');
      q('#range-dlg').close();
    }
    await openPinned('p3');
    await shot('5-plan');
    await openDaily(t);
    await Z(400);
    if (!wide) q('#todo-more').click();
    await shot('6-todo');
    if (!wide) q('#todo-more').click();
    q('#btn-theme').click();
    await Z(800);
    await shot('7-dark');
    await tell('/done', 'shots');
  } catch (e) {
    tell('/done', 'error ' + (e.stack || e));
  }
})();
