import { startup } from './startup.js';

const { code } = await startup();
if (code !== 0) process.exitCode = code;
