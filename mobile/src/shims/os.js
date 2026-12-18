// Node 의 os 대신 (lib/sync.js 의 클라우드 폴더 찾기는 휴대폰에서 쓰지 않는다)
export const homedir = () => '/';
export const hostname = () => 'mobile';
export const tmpdir = () => '/tmp';
export const platform = () => 'linux';
export default { homedir, hostname, tmpdir, platform };
