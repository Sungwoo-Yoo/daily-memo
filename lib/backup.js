'use strict';
// 자동 백업: 데이터 폴더 전체를 zip 하나로 묶어 백업 폴더에 둔다 (최근 N개 유지)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const NAME_RE = /^DailyMemo-backup-\d{4}-\d{2}-\d{2}-\d{4}(-\d+)?\.zip$/;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

// files: [{ name: 'daily/2026-12-01.md', data: Buffer, mtime: Date }]
function makeZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const raw = f.data;
    const deflated = zlib.deflateRawSync(raw);
    const useDeflate = deflated.length < raw.length;
    const body = useDeflate ? deflated : raw;
    const crc = crc32(raw);
    const { time, date } = dosTime(f.mtime || new Date());
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 파일 이름
    local.writeUInt16LE(useDeflate ? 8 : 0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, body);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(useDeflate ? 8 : 0, 10);
    cen.writeUInt16LE(time, 12);
    cen.writeUInt16LE(date, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(raw.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += local.length + name.length + body.length;
  }
  const cenSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cenSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
}

function collect(dataDir) {
  const out = [];
  const walk = (rel) => {
    const abs = path.join(dataDir, rel);
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(r);
      else if (ent.isFile() && !/\.tmp-\d+$/.test(ent.name)) {
        const p = path.join(abs, ent.name);
        out.push({ name: r, data: fs.readFileSync(p), mtime: fs.statSync(p).mtime });
      }
    }
  };
  walk('');
  return out;
}

const p2 = (n) => String(n).padStart(2, '0');

function runBackup({ dataDir, backupDir, keep = 30, now = new Date() }) {
  if (!backupDir) throw new Error('백업 폴더를 골라주세요');
  if (path.resolve(backupDir).startsWith(path.resolve(dataDir) + path.sep) || path.resolve(backupDir) === path.resolve(dataDir)) {
    throw new Error('백업 폴더는 메모 폴더 밖이어야 해요');
  }
  fs.mkdirSync(backupDir, { recursive: true });
  const files = collect(dataDir);
  const zip = makeZip(files);
  const stamp = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}-${p2(now.getHours())}${p2(now.getMinutes())}`;
  let name = `DailyMemo-backup-${stamp}.zip`;
  for (let i = 2; fs.existsSync(path.join(backupDir, name)); i++) name = `DailyMemo-backup-${stamp}-${i}.zip`;
  const tmp = path.join(backupDir, name + '.part');
  fs.writeFileSync(tmp, zip);
  fs.renameSync(tmp, path.join(backupDir, name));
  // 오래된 백업 정리 (이 앱이 만든 파일만)
  const old = fs
    .readdirSync(backupDir)
    .filter((f) => NAME_RE.test(f))
    .sort()
    .reverse()
    .slice(Math.max(1, keep));
  for (const f of old) fs.rmSync(path.join(backupDir, f), { force: true });
  return { file: path.join(backupDir, name), files: files.length, bytes: zip.length, removed: old.length };
}

module.exports = { runBackup, makeZip, crc32 };
