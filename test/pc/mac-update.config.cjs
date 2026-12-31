// 맥 자동 업데이트 시험용으로 만드는 앱: 새 버전을 GitHub 대신 이 컴퓨터에서 찾는다 (release.cjs mac-update)
const { build } = require('../../package.json');
module.exports = {
  ...build,
  directories: { ...build.directories, output: process.env.OUT || 'dist-test' },
  publish: { provider: 'generic', url: 'http://127.0.0.1:18791/' },
};
