// Speaks the same line protocol as scripts/hands.ps1, for tests. Like the real helper it
// answers one command at a time, in order. --mute: never says it is ready.
import { createInterface } from 'node:readline';

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function handle(line) {
  const req = JSON.parse(line);
  const { id, cmd, args = {} } = req;
  if (cmd === 'crash') process.exit(3);
  if (cmd === 'boom') return send({ id, ok: false, error: 'boom failed' });
  if (cmd === 'slow') {
    await sleep(Number(args.ms) || 5000);
    return send({ id, ok: true, result: {} });
  }
  const result = cmd === 'cursor' ? { x: 1, y: 2 } : cmd === 'echo' ? { raw: line, text: args.text } : cmd === 'pid' ? { pid: process.pid } : {};
  return send({ id, ok: true, result });
}

if (!process.argv.includes('--mute')) process.stdout.write('{"ready":true}\n');
let line = Promise.resolve();
const rl = createInterface({ input: process.stdin });
rl.on('line', (text) => {
  line = line.then(() => handle(text));
});
