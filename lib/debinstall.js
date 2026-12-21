'use strict';
// .deb 업데이트 설치 (리눅스).
//  1) pkexec: 데스크톱 환경(GNOME · KDE …)의 관리자 비밀번호 창으로 dpkg 실행
//  2) pkexec 이 없거나 비밀번호 창 프로그램(polkit 인증 에이전트)이 없으면 (i3 · sway 같은 창 관리자만 쓰는 경우)
//     → 앱이 직접 비밀번호를 물어 sudo -S 로 실행. 비밀번호는 sudo 의 입력으로만 넘기고 저장하지 않는다.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const DIRS = ['/usr/bin', '/bin', '/usr/local/bin', '/usr/sbin', '/sbin'];
function findBin(name) {
  for (const d of DIRS) {
    const f = path.join(d, name);
    try {
      fs.accessSync(f, fs.constants.X_OK);
      return f;
    } catch {
      /* 다음 */
    }
  }
  return null;
}

const tail = (s) => String(s || '').trim().split('\n').pop();

// 결과: { ok } | { cancelled } | { askPassword } | { error, detail }
function installDeb(file, { password, log = { info() {}, warn() {}, error() {} }, bins = {} } = {}) {
  const dpkg = bins.dpkg || findBin('dpkg') || '/usr/bin/dpkg';
  const sudo = bins.sudo === undefined ? findBin('sudo') : bins.sudo;
  const pkexec = bins.pkexec === undefined ? findBin('pkexec') : bins.pkexec;
  const env = { ...process.env, LANG: 'C', LC_ALL: 'C' };

  return new Promise((resolve) => {
    // 2) 앱이 받은 비밀번호로 sudo
    if (password != null) {
      if (!sudo) return resolve({ error: 'nosudo' });
      log.info('설치(sudo):', sudo, dpkg, '-i', file);
      // -S: 비밀번호를 표준 입력에서, -k: 저장된 인증 무시(항상 이 비밀번호로), -p '': 안내 글자 없이
      const child = execFile(sudo, ['-S', '-k', '-p', '', dpkg, '-i', file], { timeout: 10 * 60 * 1000, env }, (err, stdout, stderr) => {
        if (stdout) log.info(stdout.trim());
        if (stderr) log.warn(stderr.trim());
        if (!err) return resolve({ ok: true });
        log.error('설치 실패(sudo)', err.code, err.message);
        if (/incorrect password|try again|authentication failure/i.test(stderr || '')) return resolve({ askPassword: true, error: 'badpw' });
        if (/not in the sudoers|not allowed to (run|execute)|may not run sudo/i.test(stderr || '')) return resolve({ error: 'nosudoers' });
        if (/lock/i.test(stderr || '')) return resolve({ error: 'locked' });
        resolve({ error: 'dpkg', detail: tail(stderr || err.message) });
      });
      child.stdin.on('error', () => {}); // 비밀번호가 필요 없는 설정(NOPASSWD)이면 sudo 가 입력을 안 읽고 끝날 수 있다
      child.stdin.end(String(password) + '\n');
      return;
    }
    // 1) pkexec (시스템 비밀번호 창)
    if (!pkexec) {
      log.warn('pkexec 없음');
      return resolve(sudo ? { askPassword: true } : { error: 'nopkexec' });
    }
    log.info('설치(pkexec):', pkexec, dpkg, '-i', file);
    execFile(pkexec, [dpkg, '-i', file], { timeout: 10 * 60 * 1000, env }, (err, stdout, stderr) => {
      if (stdout) log.info(stdout.trim());
      if (stderr) log.warn(stderr.trim());
      if (!err) return resolve({ ok: true });
      const code = typeof err.code === 'number' ? err.code : null;
      log.error('설치 실패(pkexec), 종료 코드', code, err.message);
      // 비밀번호 창을 띄울 수 없음: "No authentication agent found" / "Error creating textual authentication agent" / "Error getting authority"(polkit 서비스 없음)
      if (code === 127 && /authentication agent|error getting authority/i.test(stderr || '')) return resolve(sudo ? { askPassword: true } : { error: 'noagent' });
      // 126 = 비밀번호 창을 닫음/취소, 127 = 인증 실패
      if (code === 126 || code === 127) return resolve({ cancelled: true });
      if (/lock/i.test(stderr || '')) return resolve({ error: 'locked' });
      resolve({ error: 'dpkg', detail: tail(stderr || err.message) });
    });
  });
}

module.exports = { installDeb, findBin };
