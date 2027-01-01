// 켤 때 로고가 커지거나 튀지 않는지 (진짜 안드로이드 에뮬레이터, CI: .github/workflows/mobile.yml)
//  node mobile/test/launch.cjs <이름> [--report]   이미 깔린 앱을 켜며 화면을 녹화해 로고의 크기 · 자리를 장면마다 잰다
//  --report: 재기만 하고 실패로 치지 않는다 (예전 버전과 견줄 때)
const { execFileSync, spawn } = require('child_process');
const [name, flag] = process.argv.slice(2);
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PKG = 'org.dailymemo.app';
const FPS = 30, W = 360;

(async () => {
  adb('shell', 'cmd uimode night no');
  // 첫 실행은 준비가 길다 → 한 번 켰다 끄고 잰다
  adb('shell', `am start -W -n ${PKG}/.MainActivity`);
  await sleep(12000);
  adb('shell', 'input keyevent KEYCODE_HOME');
  await sleep(1500);
  adb('shell', `am force-stop ${PKG}`);
  await sleep(2000);
  adb('logcat', '-c');
  const rec = spawn('adb', ['shell', 'screenrecord --time-limit 12 --bit-rate 12000000 /sdcard/l.mp4'], { stdio: 'inherit' });
  await sleep(2000);
  // 첫 화면의 아이콘을 누른 것처럼 (그래야 안드로이드 12 도 로고를 보여 준다)
  adb('shell', `am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${PKG}/.MainActivity`);
  await new Promise((r) => rec.on('exit', r));
  adb('pull', '/sdcard/l.mp4', `${name}.mp4`);
  console.log(adb('logcat', '-d', '-s', 'DMLaunch'));
  const [w, h] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', `${name}.mp4`], { encoding: 'utf8' }).split(',').map(Number);
  const H = Math.round((h * W) / w / 2) * 2;
  const px = execFileSync('ffmpeg', ['-v', 'error', '-i', `${name}.mp4`, '-vf', `fps=${FPS},scale=${W}:${H}:flags=area,format=rgb24`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 30 });
  const one = W * H * 3;
  const seen = [];
  for (let f = 0; (f + 1) * one <= px.length; f++) {
    let l = W, r = -1, t = H, b = -1, n = 0, bg = 0;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = f * one + (y * W + x) * 3;
        const R = px[i], G = px[i + 1], B = px[i + 2];
        if (R > 238 && G > 236 && B > 232) bg++;
        if (y < H * 0.3 || y > H * 0.7 || x < W * 0.2 || x > W * 0.8) continue;
        // 앞 종이의 주황 (#D0542A). 흐려지는 동안은 세지 않는다
        if (Math.abs(R - 208) < 22 && Math.abs(G - 84) < 30 && Math.abs(B - 42) < 34) {
          n++;
          if (x < l) l = x;
          if (x > r) r = x;
          if (y < t) t = y;
          if (y > b) b = y;
        }
      }
    if (n > 60 && bg / (W * H) > 0.8) seen.push({ s: f / FPS, h: b - t + 1, w: r - l + 1, x: (l + r) / 2, y: (t + b) / 2 });
  }
  let last = null;
  for (const o of seen) {
    const k = `너비 ${o.w} 높이 ${o.h} 가운데 ${o.x},${o.y}`;
    if (k !== last) console.log(`  ${o.s.toFixed(2)}s ${k}`);
    last = k;
  }
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', `${name}.mp4`, '-vf', 'fps=10,scale=120:-2,tile=16x6', '-frames:v', '1', `device-${name}.png`]);
  const range = (g) => Math.max(...seen.map(g)) - Math.min(...seen.map(g));
  // 360 폭에서 2칸 = 폰 폭의 0.6% (눈에 띄지 않는 만큼)
  const ok = seen.length > 10 && range((o) => o.h) <= 2 && range((o) => o.w) <= 2 && range((o) => o.x) <= 1.5 && range((o) => o.y) <= 1.5;
  const msg = `${name}: 로고 ${seen.length}장면, 크기 차이 ${range((o) => o.h)}, 자리 차이 ${range((o) => o.x)},${range((o) => o.y)}`;
  console.log(`${ok ? '✓' : '✗'} ${msg}`);
  console.log(`::${ok || flag ? 'notice' : 'error'} title=launch::${ok ? '✓' : '✗'} ${msg}`);
  if ((!ok && !flag) || seen.length <= 10) process.exitCode = 1; // 로고가 아예 안 보이면 켜지지 않은 것
})();
