// node --test tests/sync.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

const launcher = `
import json
import sqlite3
import sys
from pathlib import Path
from http.server import ThreadingHTTPServer
from server.sync_server import COOKIE, Handler, Store

root = Path(sys.argv[1])
Handler.sticker_dir = root / "stickers"
Handler.sticker_dir.mkdir()
(Handler.sticker_dir / "sample.png").write_bytes(b"sample")
database = root / "records.sqlite3"
with sqlite3.connect(database) as db:
    db.execute("CREATE TABLE snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, body TEXT NOT NULL)")
    db.execute("INSERT INTO snapshot VALUES (1, 47, ?)", ((root / "fixture.json").read_text(),))
with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
    server.store = Store(database)
    server.origin = "http://127.0.0.1:" + str(server.server_port)
    token = server.store.issue_session("")
    print(json.dumps({"origin": server.origin, "cookie": COOKIE + "=" + token}), flush=True)
    server.serve_forever()
`;

test('shared sync applies changes across two devices on an existing database', { timeout: 20_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'shixian-sync-test-'));
  const nativeFetch = globalThis.fetch;
  const timestamp = '2026-11-16T02:00:00.000Z';
  const fileBytes = Buffer.alloc(1_125_824, 23);
  const legacy = {
    app: 'shixian',
    version: 2,
    threads: [{ id: 1, title: '老事项', status: 'active', parent_id: null, created_at: timestamp }],
    entries: [{ id: 1, content: '原始进展', occurred_at: timestamp, created_at: timestamp }],
    links: [{ thread_id: 1, entry_id: 1 }],
    todos: [{ id: 1, title: '老待办', thread_id: 1, done: false, created_at: timestamp }],
    attachments: [{
      id: 1, thread_id: 1, entry_id: 1, file_name: '旧附件.bin', mime_type: 'application/octet-stream',
      size_bytes: fileBytes.length, data_base64: fileBytes.toString('base64'), created_at: timestamp,
    }],
    sequences: { threads: 1, entries: 1, todos: 1, attachments: 1 },
  };
  let server;
  t.after(async () => {
    globalThis.fetch = nativeFetch;
    delete globalThis.document;
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit');
      server.kill();
      await exited;
    }
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(join(root, 'fixture.json'), JSON.stringify(legacy));
  server = spawn('python3', ['-u', '-c', launcher, root], { stdio: ['ignore', 'pipe', 'inherit'] });
  const lines = createInterface({ input: server.stdout });
  const [line] = await Promise.race([
    once(lines, 'line'),
    once(server, 'exit').then(([code]) => { throw new Error(`Sync fixture exited with code ${code}`); }),
  ]);
  const { origin, cookie } = JSON.parse(line);
  const snapshotUrl = '/api/shixian/snapshot';
  function request(url, options = {}) {
    const headers = new Headers(options.headers);
    headers.set('Cookie', cookie);
    if (options.method && options.method !== 'GET') headers.set('Origin', origin);
    return nativeFetch(new URL(url, origin), { ...options, headers });
  }
  function write(method, payload) {
    return request(snapshotUrl, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
  }
  const requests = [];
  let loseNextSaveResponse = false;
  globalThis.fetch = async (url, options) => {
    const method = options.method || 'GET';
    const response = await request(url, options);
    requests.push({
      url, method, status: response.status,
      sent: Buffer.byteLength(options.body || ''), received: Number(response.headers.get('Content-Length') || 0),
      payload: options.body ? JSON.parse(options.body) : null,
    });
    if (loseNextSaveResponse && method === 'PATCH' && response.ok) {
      loseNextSaveResponse = false;
      await response.arrayBuffer();
      return new Response('{"revision":', { status: 200 });
    }
    return response;
  };
  globalThis.document = { querySelector: () => ({ content: 'server' }) };
  const oldBroadcastChannel = globalThis.BroadcastChannel;
  globalThis.BroadcastChannel = undefined;
  const [desktop, phone] = await Promise.all([
    import('../src/repo.js?desktop'), import('../src/repo.js?phone'),
  ]);
  globalThis.BroadcastChannel = oldBroadcastChannel;

  await t.test('optional companion images are available only after sign-in', async () => {
    const path = '/api/shixian/assistant/stickers/';
    assert.equal((await nativeFetch(new URL(path + 'sample.png', origin))).status, 401);
    const response = await request(path + 'sample.png');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'image/png');
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(await response.text(), 'sample');
    assert.equal((await request(path + 'absent.png')).status, 404);
  });

  await t.test('both devices keep the old file and exchange only the checked todo', async (step) => {
    const baseline = await (await request(snapshotUrl + '?since=46')).json();
    assert.deepEqual(baseline, { revision: 47, snapshot: { ...legacy, schedules: [] } });
    await Promise.all([desktop.load(), phone.load()]);
    const oldFile = phone.entriesOfThread(1)[0].attachments[0].blob;
    assert.deepEqual(Buffer.from(await oldFile.arrayBuffer()), fileBytes);

    requests.length = 0;
    await desktop.updateTodo(1, { done: true });
    assert.deepEqual(requests.map(({ method, status }) => [method, status]), [['PATCH', 200]]);
    const save = requests[0];
    assert.deepEqual(Object.keys(save.payload.changes), ['todos']);
    assert.ok(save.sent < 1024);
    await phone.load();
    const pull = requests[1];
    assert.equal(pull.url, snapshotUrl + '?since=47');
    assert.ok(pull.received < 1024);
    assert.equal(phone.todosOfThread(1)[0].done, true);
    assert.equal(phone.entriesOfThread(1)[0].attachments[0].blob, oldFile);
    await phone.load();
    assert.equal(requests[2].status, 304);
    step.diagnostic(`Todo save sent ${save.sent} B. The other device pulled ${pull.received} B.`);
  });

  await t.test('concurrent changes and a retried save preserve every record', async () => {
    requests.length = 0;
    await Promise.all([desktop.addTodo(1, '电脑新增'), phone.addTodo(1, '手机新增')]);
    assert.ok(requests.some(({ status }) => status === 409));
    assert.ok(requests.some(({ url }) => url.includes('?since=')));
    assert.ok(requests.every(({ sent, received }) => sent < 1024 && received < 1024));
    await Promise.all([desktop.load(), phone.load()]);
    assert.deepEqual(desktop.todosOfThread(1), phone.todosOfThread(1));
    assert.equal(new Set(phone.todosOfThread(1).map((row) => row.id)).size, 3);

    requests.length = 0;
    loseNextSaveResponse = true;
    await desktop.addTodo(1, '重试只存一条');
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0].payload, requests[1].payload);
    await phone.load();
    assert.equal(phone.todosOfThread(1).filter(({ title }) => title === '重试只存一条').length, 1);
  });

  await t.test('attachment changes transfer once and deletions transfer only keys', async () => {
    requests.length = 0;
    const entry = await desktop.recordEntry({ content: '电脑新增附件', threadIds: [1],
      attachments: [{ name: '新文件.txt', blob: new Blob(['新附件内容'], { type: 'text/plain' }) }] });
    const [newFile] = requests[0].payload.changes.attachments.put;
    assert.equal(newFile.data_base64, Buffer.from('新附件内容').toString('base64'));
    await phone.load();
    const updated = phone.entriesOfThread(1).find((row) => row.id === entry.id);
    assert.equal(await updated.attachments[0].blob.text(), '新附件内容');

    requests.length = 0;
    await desktop.deleteEntry(entry.id);
    assert.deepEqual(requests[0].payload.changes.attachments, { put: [], remove: [newFile.id] });
    assert.deepEqual(requests[0].payload.changes.links, { put: [], remove: [[1, entry.id]] });
    await phone.load();
    assert.equal(phone.entriesOfThread(1).length, 1);

    requests.length = 0;
    const oldFile = phone.entriesOfThread(1)[0].attachments[0].blob;
    await desktop.deleteThread(1);
    const [moved] = requests[0].payload.changes.attachments.put;
    assert.equal(moved.thread_id, null);
    assert.ok(!Object.hasOwn(moved, 'data_base64'));
    await phone.load();
    assert.equal(phone.inboxEntries()[0].attachments[0].blob, oldFile);
    assert.ok(requests[1].received < 1024);
  });

  await t.test('older tabs still sync, and invalid changes do not advance the revision', async () => {
    const { revision, snapshot } = await (await request(snapshotUrl)).json();
    snapshot.entries[0].content = '旧版标签页也能保存';
    const saved = await write('PUT', { revision, requestId: crypto.randomUUID(), snapshot });
    assert.equal(saved.status, 200);
    await phone.load();
    assert.equal(phone.inboxEntries()[0].content, '旧版标签页也能保存');
    assert.ok(requests.at(-1).received < 1024);

    requests.length = 0;
    await desktop.load();
    await desktop.restore(snapshot, { expectedRevision: desktop.revision() });
    assert.ok(!Object.hasOwn(requests.at(-1).payload.changes, 'attachments'));
    const before = await (await request(snapshotUrl)).json();
    const invalid = await write('PATCH', {
      revision: before.revision, requestId: crypto.randomUUID(),
      changes: {
        entries: { put: [{ ...before.snapshot.entries[0], content: '不应保存' }], remove: [] },
        attachments: { put: [{ ...before.snapshot.attachments[0], data_base64: 'abc' }], remove: [] },
      },
    });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await (await request(snapshotUrl)).json(), before);
    assert.equal((await nativeFetch(origin + snapshotUrl + '?since=47')).status, 401);
  });

  await t.test('confirmed schedules sync incrementally and survive a legacy full save', async () => {
    await desktop.load();
    const before = desktop.revision();
    await desktop.saveSchedule({ date: '2026-12-08', title: '同步安排', items: [{ time: '上午', text: '检查同步' }] });
    const delta = await (await request(snapshotUrl + '?since=' + before)).json();
    assert.deepEqual(Object.keys(delta.changes), ['schedules']);
    await phone.load();
    assert.equal(phone.scheduleOn('2026-12-08').items[0].text, '检查同步');
    const baseline = await (await request(snapshotUrl)).json();
    const legacySnapshot = { ...baseline.snapshot };
    delete legacySnapshot.schedules;
    legacySnapshot.sequences = { ...legacySnapshot.sequences };
    delete legacySnapshot.sequences.schedules;
    const response = await write('PUT', { revision: baseline.revision, requestId: crypto.randomUUID(), snapshot: legacySnapshot });
    assert.equal(response.status, 200);
    await phone.load();
    assert.equal(phone.listSchedules().length, 1);
    assert.equal(await phone.dump({ includeBlobs: true }).attachments.find((file) => file.id === 1).blob.text(), fileBytes.toString());
  });

  await t.test('清单与多天安排共用完成状态，旧窗口不能覆盖，批量改期遇到冲突整批不写', async () => {
    await desktop.load();
    const owner = await desktop.createThread({ title: '样例项目', todos: ['准备提纲', '核对材料'] });
    const [first, second] = desktop.todosOfThread(owner.id);
    const slots = ['2030-02-04', '2030-02-05'];
    const draft = { title: '样例安排', items: [{ time: '09:00–09:45', text: '第一段', todo_id: first.id }] };
    const saved = await desktop.saveSchedule({ ...draft, date: slots[0] });
    await desktop.saveSchedule({ ...draft, date: slots[1] });
    await phone.load();
    await phone.updateTodo(first.id, { done: true });
    await desktop.load();
    await assert.rejects(desktop.saveSchedule({ ...draft, date: slots[0] }, {
      expectedScheduleVersion: saved.updated_at, manual: true,
    }), /有更新/);
    for (const day of slots) assert.equal(desktop.scheduleOn(day).items[0].done, true);
    await desktop.setScheduleItemDone(saved.id, 0, false);
    await phone.load();
    assert.equal(phone.getTodo(first.id).done, false);
    assert.equal(phone.scheduleOn(slots[1]).items[0].done, false);
    const batch = [first, second].map(({ id, title }) => ({ id, title, from: null, to: slots[0] }));
    const undo = await phone.changeDueDates(batch);
    await desktop.load();
    await desktop.updateTodo(second.id, { due_date: slots[1] });
    await phone.load();
    await assert.rejects(phone.changeDueDates(undo), /已有变化/);
    assert.equal(phone.getTodo(first.id).due_date, slots[0]);
    assert.equal(phone.getTodo(second.id).due_date, slots[1]);
    await phone.updateTodo(first.id, { thread_id: null });
    await desktop.load();
    assert.equal(desktop.scheduleOn(slots[0]).items[0].thread_id, null);
  });

  await t.test('跨设备批量完结只提交一次，旧列表和撤销都不能覆盖后续修改', async () => {
    await desktop.load();
    const project = await desktop.createThread({ title: '周末活动' });
    const branch = await desktop.createThread({ title: '确认场地', parent_id: project.id, status: 'waiting' });
    const other = await desktop.createThread({ title: '活动手册', todos: ['校对'] });
    const ids = [project.id, other.id];
    await phone.load();
    await desktop.updateThread(other.id, { title: '修订手册' });
    await assert.rejects(phone.completeThreads(ids, { expectedRevision: phone.revision() }), /有更新/);
    await phone.load();
    assert.equal(phone.getThread(branch.id).status, 'waiting');
    assert.equal(phone.getThread(other.id).title, '修订手册');
    const revision = phone.revision();
    const undo = await phone.completeThreads(ids, { expectedRevision: revision });
    assert.equal(phone.revision(), revision + 1);
    await desktop.load();
    assert.deepEqual([...ids, branch.id].map(id => desktop.getThread(id).status), ['done', 'done', 'done']);
    assert.equal(desktop.todosOfThread(other.id)[0].done, false);
    await desktop.undoCompleteThread(undo);
    await phone.load();
    assert.equal(phone.getThread(branch.id).waiting_since, branch.waiting_since);
    assert.equal(phone.getThread(project.id).status, 'waiting');
    const again = await phone.completeThreads(ids);
    await desktop.load();
    await desktop.updateThread(other.id, { status: 'waiting' });
    await assert.rejects(phone.undoCompleteThread(again), /未撤销完结/);
    await phone.load();
    assert.equal(phone.getThread(project.id).status, 'done');
    assert.equal(phone.getThread(other.id).status, 'waiting');
  });

  await t.test('commit notifications deliver the latest readable revision and catch up after reconnect', async () => {
    const eventsUrl = '/api/shixian/events';
    assert.equal((await nativeFetch(origin + eventsUrl)).status, 401);

    async function connectEvents() {
      const abort = new AbortController();
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(4000)]);
      const response = await request(eventsUrl, { signal });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /^text\/event-stream/);
      assert.equal(response.headers.get('x-accel-buffering'), 'no');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      return {
        close: () => abort.abort(),
        async nextRevision() {
          while (true) {
            const separator = buffer.indexOf('\n\n');
            if (separator !== -1) {
              const event = buffer.slice(0, separator);
              buffer = buffer.slice(separator + 2);
              if (event.startsWith('data: ')) return Number(event.slice(6));
            } else {
              const { value, done } = await reader.read();
              assert.ok(!done, 'Event stream ended before announcing a revision');
              buffer += decoder.decode(value, { stream: true });
            }
          }
        },
      };
    }

    await phone.load();
    const before = phone.revision();
    const connected = await connectEvents();
    try {
      assert.equal(await connected.nextRevision(), before);
      const delivered = connected.nextRevision().then(async (revision) => {
        await phone.load();
        assert.equal(phone.revision(), revision);
        assert.ok(phone.todosOfThread(null).some(({ title }) => title === '收到保存通知'));
        return revision;
      });
      const [, revision] = await Promise.all([desktop.addTodo(null, '收到保存通知'), delivered]);
      assert.equal(revision, before + 1);
    } finally {
      connected.close();
    }

    await desktop.addTodo(null, '重连后收到更新');
    const reconnected = await connectEvents();
    try {
      assert.equal(await reconnected.nextRevision(), desktop.revision());
      await phone.load();
      assert.ok(phone.todosOfThread(null).some(({ title }) => title === '重连后收到更新'));
    } finally {
      reconnected.close();
    }
  });
});
