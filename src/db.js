/**
 * 本地数据层：IndexedDB 封装。
 *
 * 只负责存取，不含任何业务语义 —— 业务规则都在 repo.js。
 * 以后要换成自己的服务器：把 repo.js 里对 idb.* 的调用换成 fetch 即可，
 * 页面层完全不用动。
 */

const DB_NAME = 'shixian';
const DB_VERSION = 2;

let opening = null;

function open() {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(new Error('这个浏览器不允许本地存储，可能开着无痕模式'));
      return;
    }

    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('schedules')) d.createObjectStore('schedules', { keyPath: 'id' });

      if (!d.objectStoreNames.contains('threads')) {
        const s = d.createObjectStore('threads', { keyPath: 'id', autoIncrement: true });
        s.createIndex('status', 'status');
        s.createIndex('last_activity_at', 'last_activity_at');
      }
      if (!d.objectStoreNames.contains('entries')) {
        const s = d.createObjectStore('entries', { keyPath: 'id', autoIncrement: true });
        s.createIndex('occurred_at', 'occurred_at');
        s.createIndex('is_inbox', 'is_inbox');
      }
      if (!d.objectStoreNames.contains('links')) {
        const s = d.createObjectStore('links', { keyPath: ['thread_id', 'entry_id'] });
        s.createIndex('thread_id', 'thread_id');
        s.createIndex('entry_id', 'entry_id');
      }
      if (!d.objectStoreNames.contains('todos')) {
        const s = d.createObjectStore('todos', { keyPath: 'id', autoIncrement: true });
        s.createIndex('thread_id', 'thread_id');
      }
      if (!d.objectStoreNames.contains('attachments')) {
        const s = d.createObjectStore('attachments', { keyPath: 'id', autoIncrement: true });
        s.createIndex('thread_id', 'thread_id');
        s.createIndex('entry_id', 'entry_id');
      }
      if (!d.objectStoreNames.contains('meta')) {
        d.createObjectStore('meta', { keyPath: 'key' });
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      // 浏览器可能因为长时间闲置回收连接；关掉时清掉缓存，下次重开
      db.onclose = () => {
        opening = null;
      };
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('本地数据库打不开'));
    req.onblocked = () => reject(new Error('数据库被另一个标签页占用，请关掉其他页面再试'));
  });

  // 失败一次之后不能让 opening 一直卡在 rejected 状态，否则后续所有写入都会静默失败
  const p = opening;
  p.catch(() => {
    if (opening === p) opening = null;
  });
  return p;
}

/**
 * 取一个事务。连接失效（被浏览器回收）时重开一次再试，
 * 这是页面开着很久之后写不进去的常见原因。
 */
export const TABLES = ['threads', 'entries', 'links', 'todos', 'attachments', 'schedules'];

/** 请求成功还不等于事务提交成功；只有 complete 后才能向界面报成功。 */
async function transaction(names, mode, work) {
  let db = await open();
  let t;
  try { t = db.transaction(names, mode); }
  catch {
    opening = null;
    db = await open();
    t = db.transaction(names, mode);
  }
  return new Promise((resolve, reject) => {
    let result;
    let failure;
    const fail = (error) => { failure = error; t.abort(); };
    t.oncomplete = () => resolve(result);
    t.onabort = () => reject(failure || t.error || new Error('保存没有完成，请再试一次'));
    try { work(t, (value) => { result = value; }, fail); }
    catch (error) { fail(error); }
  });
}

function readTables(t, done, fail) {
  const data = {};
  let remaining = TABLES.length + 2;
  const finish = () => {
    if (--remaining === 0) {
      try { done(data); } catch (error) { fail(error); }
    }
  };
  for (const name of TABLES) {
    const request = t.objectStore(name).getAll();
    request.onsuccess = () => { data[name] = request.result; finish(); };
  }
  const revision = t.objectStore('meta').get('revision');
  revision.onsuccess = () => { data.revision = revision.result?.value || null; finish(); };
  const sequences = t.objectStore('meta').get('sequences');
  sequences.onsuccess = () => { data.sequences = sequences.result?.value || {}; finish(); };
}

export function readSnapshot() {
  return transaction([...TABLES, 'meta'], 'readonly', (t, done, fail) => readTables(t, done, fail));
}

/**
 * 一次业务修改只用一个读写事务，跨标签页也按顺序执行。
 * change 必须同步执行，并以新对象替换被修改的行。只写实际变动的行。
 */
export function updateSnapshot(change) {
  return transaction([...TABLES, 'meta'], 'readwrite', (t, done, fail) => {
    readTables(t, (data) => {
      const previous = Object.fromEntries(TABLES.map((name) => [name, data[name]]));
      const result = change(data);
      if (result?.then) throw new Error('事务中的修改必须同步完成');
      // 部分 WebKit 窗口拒绝存 Blob。若附件前后还排了其他写入，
      // 失败后事务可能一直不结束。先写附件，成功后再在同一事务内写其余表。
      const originalFiles = new Set(previous.attachments);
      const files = data.attachments.filter(row => !originalFiles.has(row) && row.blob);
      const finish = () => {
        try {
          for (const name of TABLES) writeRows(t.objectStore(name), previous[name], data[name]);
          // 修订号只比较是否相同，getRandomValues 在 HTTP 页面也可用。
          const revision = crypto.getRandomValues(new Uint8Array(16));
          data.revision = Array.from(revision, (byte) => byte.toString(16).padStart(2, '0')).join('');
          t.objectStore('meta').put({ key: 'revision', value: data.revision });
          t.objectStore('meta').put({ key: 'sequences', value: data.sequences });
          done({ data, result });
        } catch (error) { fail(error); }
      };
      if (!files.length) return finish();
      let pending = files.length;
      for (const row of files) {
        const request = t.objectStore('attachments').put(row);
        request.onsuccess = () => { if (--pending === 0) finish(); };
      }
    }, fail);
  });
}

function writeRows(store, before, after) {
  const key = row => Array.isArray(store.keyPath)
    ? store.keyPath.map(part => row[part]) : row[store.keyPath];
  const old = new Map(before.map(row => [JSON.stringify(key(row)), row]));
  for (const row of after) {
    const id = JSON.stringify(key(row));
    const fileWritten = store.name === 'attachments' && row.blob;
    if (old.get(id) !== row && !fileWritten) store.put(row);
    old.delete(id);
  }
  for (const row of old.values()) store.delete(key(row));
}

function request(name, mode, work) {
  return transaction(name, mode, (t, done) => {
    const r = work(t.objectStore(name));
    r.onsuccess = () => done(r.result);
  });
}

export const getAll = (name) => request(name, 'readonly', (s) => s.getAll());
export const get = (name, key) => request(name, 'readonly', (s) => s.get(key));
export const put = (name, value) => request(name, 'readwrite', (s) => s.put(value));
export const add = (name, value) => request(name, 'readwrite', (s) => s.add(value));
export const remove = (name, key) => request(name, 'readwrite', (s) => s.delete(key));
export const clear = (name) => request(name, 'readwrite', (s) => s.clear());
export function putMany(name, values) {
  return transaction(name, 'readwrite', (t, done) => {
    for (const value of values) t.objectStore(name).put(value);
    done(true);
  });
}
export function removeByIndex(name, index, value) {
  return transaction(name, 'readwrite', (t, done) => {
    const store = t.objectStore(name);
    const r = store.index(index).getAllKeys(value);
    r.onsuccess = () => { for (const key of r.result) store.delete(key); done(r.result.length); };
  });
}
export function clearAll() {
  return updateSnapshot((data) => { for (const name of TABLES) data[name] = []; });
}
