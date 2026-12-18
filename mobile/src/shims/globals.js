// esbuild inject: 데스크톱 코드가 전역으로 쓰는 Buffer / process
import { Buffer } from 'buffer';
import process from './process.js';
export { Buffer, process };
