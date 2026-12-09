import { createInterface, emitKeypressEvents } from "node:readline";
import { Readable, Writable } from "node:stream";

const input = new Readable({ read() {} });
input.isTTY = true;
input.setRawMode = () => {};
const sink = new Writable({ write(_c, _e, cb) { cb(); } });
sink.isTTY = true; sink.columns = 80; sink.rows = 24;

const rl = createInterface({ input, output: sink, terminal: true, prompt: "> " });
emitKeypressEvents(input, rl);

console.log("own line desc:", JSON.stringify(Object.getOwnPropertyDescriptor(rl, "line")));
console.log("proto line desc:", JSON.stringify(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(rl), "line"), (k,v)=> typeof v === "function" ? "fn" : v));
console.log("own cursor desc:", JSON.stringify(Object.getOwnPropertyDescriptor(rl, "cursor")));
console.log("proto cursor desc:", JSON.stringify(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(rl), "cursor"), (k,v)=> typeof v === "function" ? "fn" : v));
console.log("has _ttyWrite own:", typeof rl._ttyWrite);
console.log("own _ttyWrite:", Object.prototype.hasOwnProperty.call(rl, "_ttyWrite"));
console.log("proto _ttyWrite:", typeof Object.getPrototypeOf(rl)._ttyWrite);

const keys = [];
input.on("keypress", (s, k) => keys.push({ s, name: k?.name, seq: k?.sequence }));

let overrideCalls = 0;
const orig = rl._ttyWrite;
rl._ttyWrite = function (s, key) { overrideCalls++; return orig.call(this, s, key); };

const feed = (str) => new Promise((res) => { input.push(str); setTimeout(res, 30); });
await feed("a");
await feed("\t");
await feed("\x1b[200~he");
await feed("llo\x1b[201~");
await feed("\r");
console.log("overrideCalls:", overrideCalls);
console.log("keys:", JSON.stringify(keys));
console.log("rl.line after:", JSON.stringify(rl.line), "cursor:", rl.cursor);
