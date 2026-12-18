// Node 의 process 대신 (lib/*.js 가 쓰는 만큼만)
const process = {
  platform: 'linux',
  pid: 1,
  env: {},
  versions: {},
  argv: [],
  cwd: () => '/',
  nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)),
};
export default process;
