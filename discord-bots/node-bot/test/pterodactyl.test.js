import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { PteroClient, PteroError } from '../src/pterodactyl.js';

function mockPanel() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body && JSON.parse(body) });
      const send = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(obj ? JSON.stringify(obj) : '');
      };
      const page = new URL(req.url, 'http://x').searchParams.get('page');
      if (req.url.startsWith('/api/client?')) {
        const item = (id, name) => ({ attributes: { identifier: id, uuid: id + '-uuid', name, limits: { memory: 1024 } } });
        return send(200, {
          data: page === '1' ? [item('aaaa1111', 'Survival')] : [item('bbbb2222', 'Creative')],
          meta: { pagination: { total_pages: 2 } },
        });
      }
      if (req.url.endsWith('/resources')) {
        return send(200, { attributes: { current_state: 'running', is_suspended: false, resources: { memory_bytes: 5, cpu_absolute: 1.5 } } });
      }
      if (req.url.endsWith('/power') || req.url.endsWith('/command')) return send(204);
      if (req.url.endsWith('/backups') && req.method === 'POST') return send(200, { attributes: { name: 'b1' } });
      send(404, { errors: [{ code: 'NotFoundHttpException', detail: 'The requested resource could not be found.' }] });
    });
  });
  return new Promise((resolve) => server.listen(0, () => resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}` })));
}

test('pagination, resolve, power, command, errors', async () => {
  const { server, calls, url } = await mockPanel();
  try {
    const ptero = new PteroClient(url, 'ptlc_test');

    const all = await ptero.listServers();
    assert.deepEqual(all.map((s) => s.name), ['Survival', 'Creative']);
    assert.equal(calls[0].auth, 'Bearer ptlc_test');

    assert.equal((await ptero.resolveServer('creative')).identifier, 'bbbb2222');
    await assert.rejects(ptero.resolveServer('nope'), PteroError);

    const res = await ptero.getResources('aaaa1111');
    assert.equal(res.state, 'running');
    assert.equal(res.cpu_absolute, 1.5);

    assert.equal(await ptero.power('aaaa1111', 'restart'), null);
    assert.deepEqual(calls.at(-1).body, { signal: 'restart' });
    assert.throws(() => ptero.power('aaaa1111', 'explode'), PteroError);

    await ptero.sendCommand('aaaa1111', 'say hi');
    assert.deepEqual(calls.at(-1).body, { command: 'say hi' });

    assert.equal((await ptero.createBackup('aaaa1111', 'b1')).name, 'b1');

    await assert.rejects(ptero.request('GET', '/servers/zzz'), (e) => e.status === 404 && /could not be found/.test(e.message));
  } finally {
    server.close();
  }
});

test('unreachable panel gives a friendly error', async () => {
  const ptero = new PteroClient('http://127.0.0.1:1', 'k', { timeoutMs: 1000 });
  await assert.rejects(ptero.listServers(), (e) => e.code === 'unreachable');
});
