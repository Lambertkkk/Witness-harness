import { buildTools } from './src/tools/index.js';
import { loadConfig } from './src/core/config.js';
import { makeToolContext } from './src/tools/helpers.js';

const cfg = loadConfig({ apiKey: 'test', cwd: process.cwd(), workspaceRoot: process.cwd() });
const tools = buildTools(cfg);
const bash = tools.find(t => t.name === 'bash')!;
const ctx = makeToolContext(cfg, new AbortController().signal, async () => true);

const start = Date.now();
const r = await bash.execute({ command: 'echo hello' }, ctx);
console.log(`echo took ${Date.now() - start}ms: ${r.content.slice(0, 100)}`);

const start2 = Date.now();
const r2 = await bash.execute({ command: 'npm install foo' }, ctx);
console.log(`npm took ${Date.now() - start2}ms: ${r2.content.slice(0, 100)}`);
