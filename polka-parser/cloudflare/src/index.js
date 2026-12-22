// Точка входа Cloudflare Worker «Полка».
import { createWorker } from './worker.js';

const worker = createWorker();

export default worker;
export { createWorker };
