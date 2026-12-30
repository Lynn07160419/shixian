// Run with node --test integrations/codex/test.mjs. All data stays in a temporary HOME and database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const launcher = `
import json, sys
from pathlib import Path
from server.sync_server import Handler, Store, Devices, ThreadingHTTPServer, COOKIE
folder = Path(sys.argv[1])
with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
    server.store = Store(folder / 'records.sqlite3')
    server.origin = 'http://127.0.0.1:' + str(server.server_port)
    server.devices = Devices(folder / 'codex-devices.json')
    print(json.dumps([server.origin, COOKIE + '=' + server.store.issue_session('')]), flush=True)
    server.serve_forever()
`;
test('Codex stdio and CLI use separate revocable access and the same web revision', { timeout: 25000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'shixian-tool-'));
  const service = spawn('python3', ['-u', '-c', launcher, home], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)), stdio: ['ignore', 'pipe', 'inherit'],
  });
  const client = new Client({ name: 'test-client', version: '1' });
  t.after(async () => {
    await client.close();
    if (service.exitCode === null) { service.kill(); await once(service, 'exit'); }
    await rm(home, { recursive: true, force: true });
  });
  const [line] = await once(createInterface({ input: service.stdout }), 'line');
  const [origin, cookie] = JSON.parse(line);
  const path = fileURLToPath(new URL('./shixian.mjs', import.meta.url));
  const env = { HOME: home, PATH: process.env.PATH };
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [path, ...args], { env, encoding: 'utf8' }));
  const web = (route, method = 'GET', data) => fetch(origin + '/api/shixian/' + route, {
    method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const begin = () => {
    const result = cli('connect', origin);
    assert.ok(!('token' in result));
    return new URLSearchParams(new URL(result.url).hash.split('?')[1]).get('codex');
  };
  const first = begin();
  assert.equal((await stat(join(home, '.config', 'shixian', 'shixian-connection.json'))).mode & 0o777, 0o600);
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path, 'mcp'], env }));
  const invoke = (name, args = {}) => client.callTool({ name: 'shixian_' + name, arguments: args });
  const call = async (name, args) => {
    const response = await invoke(name, args);
    assert.ok(!response.isError, response.content[0].text);
    return response.structuredContent;
  };
  const { tools } = await client.listTools();
  assert.equal(tools.length, 10);
  assert.deepEqual(tools.filter(x => x.annotations.readOnlyHint).map(x => x.name), ['shixian_status', 'shixian_list']);
  assert.ok((await invoke('status')).isError);
  const grant = (code, mode) => web('codex/devices', 'POST', { code, mode });
  assert.equal((await grant(first, 'read')).status, 204);
  assert.equal((await grant(first, 'write')).status, 410);
  assert.equal((await call('status')).mode, 'read');
  assert.ok((await invoke('add_todo', { title: '样例' })).isError);
  assert.equal((await web('codex/devices', 'DELETE', { id: first })).status, 204);
  assert.ok((await invoke('status')).isError);
  const second = begin();
  assert.equal((await grant(second, 'write')).status, 204);
  assert.ok(cli('connect', origin).connected);
  const project = await call('create_thread', { title: '样例事项' });
  const owner = project.record.id;
  await call('update_thread', { id: owner, revision: project.revision, status: 'waiting' });
  const todo = await call('add_todo', { title: '核对样稿', thread_id: owner, due_date: '2030-02-06' });
  const entry = await call('record_entry', { content: '已收到样稿' });
  await call('update_entry', { id: entry.record.id, revision: entry.revision, content: '收到新版样稿', thread_ids: [owner] });
  assert.equal((await call('list', { kind: 'entries', thread_id: owner, keyword: '新版' })).total, 1);
  assert.match((await invoke('update_todo', { id: todo.record.id, revision: todo.revision, done: true })).content[0].text, /重新查询/);
  const slot = await call('add_slot', { date: '2030-02-06', time: '10:00–11:00', todo_id: todo.record.id });
  assert.ok((await invoke('add_slot', { date: '2030-02-06', time: '10:30–12:00', text: '冲突项' })).isError);
  const edit = await call('update_slot', { revision: slot.revision, date: '2030-02-06', slot: 1, time: '11:00–12:00', done: true });
  const completed = cli('list', '{"kind":"todos","done":true}');
  assert.equal(completed.total, 1);
  assert.equal(completed.revision, edit.revision);
  await call('update_todo', { id: todo.record.id, revision: edit.revision, due_date: null, done: false });
  const { snapshot } = await (await web('snapshot')).json();
  assert.equal(snapshot.todos[0].done, false);
  assert.equal(snapshot.schedules[0].items[0].done, false);
  assert.equal(snapshot.schedules[0].items[0].time, '11:00–12:00');
  assert.equal(snapshot.entries[0].content, '收到新版样稿');
  assert.equal(snapshot.threads[0].status, 'waiting');
  assert.equal(snapshot.links.length, 1);
  assert.equal((await web('codex/devices', 'DELETE', { id: second })).status, 204);
  assert.ok((await invoke('list', { kind: 'threads' })).isError);
});
