/** 设置：备份、恢复、清空。 */

import { el, isComposing } from '../dom.js';
import { toast, confirmDialog, sheet } from '../ui.js';
import { go, replaceRouteQuery } from '../router.js';
import { readableSize } from '../media.js';
import { inspectBackup, prepareBackup, serializeBackup } from '../backup.js';
import * as repo from '../repo.js';
import { topbar, bindStickyTopbar } from '../components/topbar.js';
import { sharedMode, signOut } from '../sync.js';

export async function render({ query = new URLSearchParams() } = {}) {
  const page = el('div');
  const body = el('div');

  const actions = sharedMode ? [el('button', {
    class: 'btn btn--sm', text: '退出登录', onClick: async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try { await signOut(); }
      catch (error) { toast(error.message); button.disabled = false; }
    },
  })] : [];
  page.append(topbar({ back: true, title: '设置与备份', actions }), body);
  bindStickyTopbar(page);

  const s = await repo.stats();
  if (sharedMode) body.append(connections(query.get('codex')));

  body.append(
    statStrip(s),
    section('备份', [
      row('导出备份文件', '含事线、记录、待办和附件，可恢复到另一台设备。', '导出', exportBackup),
      row('从备份恢复', '先检查文件，再由你确认是否覆盖。支持旧版备份。', '导入', importBackup),
    ]),
    section('数据存在哪', [
      el('p', {
        class: 'small muted',
        style: { lineHeight: '1.85', paddingTop: '12px', maxWidth: '36em' },
        text: sharedMode
          ? `服务器同步，${s.attachments} 个附件，占 ${readableSize(s.attachmentBytes)}。`
          : `仅保存在当前浏览器和网址，${s.attachments} 个附件，占 ${readableSize(s.attachmentBytes)}。`,
      }),
      !sharedMode ? el('p', {
        class: 'tiny faint',
        style: { lineHeight: '1.8', marginTop: '10px', maxWidth: '36em' },
        text: '清除浏览器数据会删除本地记录，请先备份。',
      }) : null,
      s.missingAttachments ? el('p', {
        class: 'tiny faint',
        style: { lineHeight: '1.8', marginTop: '10px', maxWidth: '36em' },
        text: `有 ${s.missingAttachments} 个附件来自旧版备份，只有文件名，原文件需要另外找回。`,
      }) : null,
    ]),
    section('危险操作', [
      row('清空所有数据', sharedMode ? '将清空所有设备共享的记录。' : '不可恢复。', '清空', wipe, true),
    ]),
    el('div', { class: 'tiny faint', style: { padding: '34px 0 10px' }, text: sharedMode ? '事线' : '事线 · 本地版 v0.5.1' })
  );

  return page;
}

function connections(code) {
  const node = el('div');
  const endpoint = '/api/shixian/codex/devices';
  const message = el('p', { role: 'status' });
  const valid = /^[a-f0-9]{16}$/.test(code || '');
  const describe = (id) => id.slice(0, 4).toUpperCase() + ' ' + id.slice(4, 8).toUpperCase();
  let busy = false;
  async function request(method, data) {
    const response = await fetch(endpoint, {
      method, credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    if (!response.ok) {
      const details = await response.json().catch(() => ({}));
      throw new Error(response.status === 401 ? '请重新登录事线。' : details.error || '暂时无法更新连接。');
    }
    if (method === 'GET') return (await response.json()).devices;
  }
  async function update(method, data) {
    if (busy) return;
    busy = true;
    try {
      await request(method, data);
      if (method === 'POST' && node.isConnected) replaceRouteQuery({ codex: null });
      node.replaceChildren(message);
      message.textContent = method === 'POST' ? 'Codex 已连接。' : '已断开连接。';
      await list();
    } catch (err) {
      message.textContent = err instanceof TypeError ? '暂时无法连接事线。' : err.message;
      node.append(message);
    } finally { busy = false; }
  }
  async function list() {
    const devices = await request('GET');
    if (!devices.length) return;
    node.append(section('已连接的设备', devices.map(device => row(
      'Codex · ' + describe(device.id), (device.mode === 'write' ? '可读写' : '只读') + ' · ' + new Date(device.created * 1000).toLocaleDateString(),
      '断开', async () => {
        if (await confirmDialog({ title: '断开这个 Codex 连接？', message: '这台设备将不能再访问事线。已有记录会保留。', confirmText: '断开' })) {
          update('DELETE', { id: device.id });
        }
      }
    ))));
  }
  if (valid) {
    const approve = mode => update('POST', { code, mode });
    node.append(section('连接 Codex · ' + describe(code), [
      el('p', { text: '请核对电脑上显示的编号。只允许你刚刚发起的连接。' }),
      el('p', { text: '可访问事项、待办、进展和安排表。写入日程时会核对课表。不能删除记录、读取附件原文或修改账号设置。' }),
      el('div', { class: 'row wrap', style: { gap: '18px' } }, [
        el('button', { class: 'btn action', text: '允许读写', onClick: () => approve('write') }),
        el('button', { class: 'btn', text: '只允许读取', onClick: () => approve('read') }),
        el('button', { class: 'btn', text: '取消', onClick: () => go('/settings', { replace: true }) }),
      ]),
    ]));
  } else {
    list().catch(() => { node.textContent = '暂时无法读取 Codex 连接。'; });
  }
  return node;
}

function statStrip(s) {
  const item = (label, value) => el('span', { text: `${label} ${value}` });
  return el('div', { class: 'row wrap', style: { gap: '6px 22px', paddingTop: '18px' } }, [
    item('在办', s.active),
    item('记录', s.entries),
    item('收件箱', s.inbox),
    item('未完成待办', s.todos),
  ]);
}

function section(title, children) {
  return el('section', { class: 'section' }, [
    el('div', { class: 'section__head' }, [el('span', { class: 'section__title', text: title })]),
    ...children,
  ]);
}

function row(title, desc, actionText, onClick, danger = false) {
  return el('div', {
    class: 'row',
    style: { padding: '12px 0', gap: '14px' },
  }, [
    el('div', { class: 'grow' }, [
      el('div', { text: title }),
      el('div', { class: 'tiny faint', style: { lineHeight: '1.6', marginTop: '1px' }, text: desc }),
    ]),
    el('button', {
      class: `btn btn--sm ${danger ? 'btn--danger' : ''}`,
      text: actionText,
      onClick,
    }),
  ]);
}

async function exportBackup(event) {
  const button = event.currentTarget;
  if (button.disabled) return;
  button.disabled = true; button.textContent = '导出中…';
  try {
  await repo.load();
  const data = await serializeBackup(repo.dump({ includeBlobs: true }));
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const d = new Date();
  const name = `事线备份-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
  const a = el('a', { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast(`已导出 ${data.threads.length} 条事线、${data.entries.length} 条记录和 ${data.attachments.filter((a) => !a.missing).length} 个附件`);
  } catch (error) { toast(error.message || '导出失败，请重试'); }
  finally { button.disabled = false; button.textContent = '导出'; }
}

function importBackup() {
  const input = el('input', { type: 'file', accept: 'application/json,.json', style: { display: 'none' } });
  document.body.appendChild(input);

  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) { input.remove(); return; }
    try {
      let payload;
      try { payload = JSON.parse(await file.text()); }
      catch { throw new Error('备份文件读不了，请重新选择事线导出的 JSON 文件。'); }
      const summary = inspectBackup(payload);
      await prepareBackup(payload);
      if (sharedMode) await repo.load();
      const expectedRevision = repo.revision();
      const target = sharedMode ? '所有设备共享的记录' : '当前数据';
      const ok = await confirmDialog({
        title: `用这份备份覆盖${target}？`,
        message: `文件：${file.name}\n含 ${summary.threads} 条事线、${summary.entries} 条记录、${payload.todos?.length || 0} 项待办和 ${summary.attachments - summary.missing} 个附件文件。${summary.missing ? `另有 ${summary.missing} 个旧附件缺少原文件。` : ''}\n${target}将被替换，请确认已备份。`,
        confirmText: '覆盖恢复',
        danger: true,
      });
      if (!ok) return;
      await repo.restore(payload, { expectedRevision });
      toast('恢复完成');
      go('/');
    } catch (err) {
      toast(err.message || '这个文件读不了');
    } finally {
      input.remove();
    }
  });

  input.addEventListener('cancel', () => input.remove(), { once: true });
  input.click();
}

function wipe() {
  const expectedRevision = repo.revision();
  const input = el('input', { class: 'field', 'aria-label': '输入清空确认', placeholder: '输入「清空」' });
  const error = el('p', { class: 'form-error', role: 'alert' });
  let saving = false;
  const button = el('button', { class: 'btn btn--danger grow', text: '确认清空', disabled: true, onClick: submit });
  const dialog = sheet({
    title: '清空所有数据？',
    canDismiss: () => !saving,
    description: sharedMode ? '将删除手机和电脑共享的全部记录。输入「清空」确认。'
      : '将删除当前网址下的事线、记录、待办和附件。输入「清空」确认。',
    footer: ({ close }) => el('div', { class: 'row' }, [el('button', { class: 'btn grow', text: '取消', onClick: () => { if (!saving) close(); } }), button]),
  });
  dialog.body.append(input, error);
  input.addEventListener('input', () => { button.disabled = saving || input.value.trim() !== '清空'; });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !isComposing(event)) { event.preventDefault(); submit(); }
  });
  async function submit() {
    if (saving || input.value.trim() !== '清空') return;
    saving = true; button.disabled = true; input.disabled = true;
    try {
      await repo.restore({ app: 'shixian', threads: [], entries: [], links: [], todos: [], attachments: [] }, { expectedRevision });
      dialog.close(); toast('已清空'); go('/');
    } catch (err) { error.textContent = err.message; }
    finally { saving = false; button.disabled = input.value.trim() !== '清空'; input.disabled = false; }
  }
}
