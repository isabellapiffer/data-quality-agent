import { spawn } from 'node:child_process';

const server = spawn('node', ['--env-file=.env', 'server.js'], { stdio: ['pipe', 'pipe', 'inherit'] });
const send = (message) => server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const call = (id, args) => send({ id, method: 'tools/call', params: { name: 'check_table', arguments: args } });
const total = { table: 'restaurant_sales' };

let buffer = '';
let answers = 0;
server.stdout.on('data', (chunk) => {
  buffer += chunk;
  const lines = buffer.split('\n');
  buffer = lines.pop();
  for (const line of lines) {
    console.log(line.slice(0, 300));
    if (++answers === 4) server.kill();
  }
});

send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
send({ method: 'notifications/initialized' });
send({ id: 2, method: 'tools/list' });
call(3, { ...total, table: 'other_table' });
call(4, total);
setTimeout(() => server.kill(), 20000);
