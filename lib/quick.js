// 빠른 메모 한 건을 메모에 넣을 모양으로 (컴퓨터 · 휴대폰 공통)
// 기기는 종류만 적는다: 컴퓨터 이름에는 사람 이름이 들어 있기도 한데, 메모를 링크로 공유하면 그대로 보인다
const DEVICES = { darwin: '맥', win32: '윈도우', linux: '리눅스', android: '안드로이드', iphone: '아이폰', ipad: '아이패드' };

function quickEntry({ time, text, device }) {
  const head = DEVICES[device] ? `${time} · ${DEVICES[device]}` : time;
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
  return {
    html: `<div><b>${head}</b> ${esc}</div>`,
    md: `- **${head}** ${text.replace(/\n/g, '  \n  ')}\n`,
  };
}

module.exports = { quickEntry };
