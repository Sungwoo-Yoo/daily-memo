// 휴대폰 앱 시작점: 데스크톱 화면(src/app.js 등)보다 먼저 실행되어 window.api 를 만든다
import { api, debug } from './backend.js';
import './ui.js';
import './launch.js';
import './web.js'; // 웹 버전에서만 동작 (__WEB__)

window.api = api;
window.__dm = debug; // 시험용 (저장소 상태 · 동기화 기록)
