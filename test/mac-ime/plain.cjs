// 비교용: 앱 코드 없이 Electron 에 contenteditable 하나만 띄운다 (크롬과 같은 기본 동작)
const { app, BrowserWindow } = require('electron');
app.whenReady().then(() => {
  const w = new BrowserWindow({
    width: 900, height: 700, x: 100, y: 80,
    webPreferences: { contextIsolation: true, sandbox: true, spellcheck: false },
  });
  w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
    '<!doctype html><meta charset="utf-8"><style>body{font:16px -apple-system;margin:40px}#editor{min-height:400px;outline:1px solid #ccc;padding:10px}</style>' +
    '<div id="editor" contenteditable="true" spellcheck="false"></div>'));
});
app.on('window-all-closed', () => app.quit());
