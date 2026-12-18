// 휴대폰 앱 시작점: 데스크톱 화면(src/app.js 등)보다 먼저 실행되어 window.api 를 만든다
import { api, debug } from './backend.js';
import './ui.js';

window.api = api;
if (!api.platform || api.platform === 'web') window.__dm = debug; // 브라우저 시험용
