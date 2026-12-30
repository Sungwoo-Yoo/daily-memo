// 시험을 함께 돌리고 모아서 보여 준다: node test/pc/run.cjs [이름…]   (이름이 없으면 모두, 발행한 프로그램 시험 release 는 빼고)
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const names = process.argv.slice(2).length
  ? process.argv.slice(2)
  : fs
      .readdirSync(__dirname)
      .filter((f) => f.endsWith('.cjs') && !['h.cjs', 'run.cjs', 'release.cjs'].includes(f))
      .map((f) => f.slice(0, -4));
const one = (name) =>
  new Promise((done) => {
    let out = '';
    const t0 = Date.now();
    const p = spawn(process.execPath, [path.join(__dirname, name + '.cjs')], { env: process.env });
    const timer = setTimeout(() => {
      out += '\n  ✗ 3분이 지나도 끝나지 않음\n';
      p.kill('SIGKILL');
    }, 180000);
    for (const s of [p.stdout, p.stderr]) s.setEncoding('utf8').on('data', (d) => (out += d));
    p.on('close', (code) => {
      clearTimeout(timer);
      const lines = out.split('\n').filter((l) => /^ {2}(✗|화면 오류 |주 프로세스)/.test(l));
      const good = (out.match(/^ {2}✓/gm) || []).length;
      const fail = (out.match(/^ {2}✗/gm) || []).length;
      console.log(`\n=== ${name} (${Math.round((Date.now() - t0) / 1000)}초)\n${out.trim()}`);
      for (const l of lines) console.log(`::error title=pc-${process.platform}-${name}::${l.trim().slice(0, 900)}`);
      done({ name, good, fail: fail || (code ? 1 : 0) });
    });
  });
(async () => {
  require('../../node_modules/electron'); // 처음 쓸 때 프로그램을 내려받는다 → 여럿이 함께 받다가 엉키지 않게 먼저
  const left = [...names];
  const res = [];
  // 한꺼번에 셋씩
  await Promise.all(
    [0, 1, 2].map(async () => {
      while (left.length) res.push(await one(left.shift()));
    }),
  );
  const good = res.reduce((a, r) => a + r.good, 0);
  const fail = res.reduce((a, r) => a + r.fail, 0);
  const line = `${good} passed, ${fail} failed (${res.map((r) => `${r.name} ${r.good}/${r.good + r.fail}`).join(', ')})`;
  console.log(`\n${line}\n::notice title=pc-${process.platform}::${line}`);
  process.exit(fail ? 1 : 0);
})();
