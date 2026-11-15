import { serializeBackup } from './backup.js';
import { TABLES, readSnapshot } from './db.js';

const status = document.getElementById('status');
const download = document.getElementById('download');

async function boot() {
  const snapshot = await readSnapshot();
  if (TABLES.some((table) => snapshot[table].length)) {
    status.textContent = '备份包括事线、进展、待办和附件。';
    download.disabled = false;
  } else {
    status.textContent = '这个浏览器中没有旧记录。';
  }
}

download.addEventListener('click', async () => {
  download.disabled = true;
  try {
    const { revision: ignored, ...snapshot } = await readSnapshot();
    const exported_at = new Date().toISOString();
    const backup = await serializeBackup({ app: 'shixian', exported_at, ...snapshot });
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = '事线旧记录-' + exported_at.slice(0, 10) + '.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    status.textContent = '已导出 ' + backup.threads.length + ' 条事线、' + backup.entries.length
      + ' 条进展和 ' + backup.todos.length + ' 项待办。';
  } catch (error) {
    status.textContent = error.message || '暂时无法导出旧记录，请重试。';
  } finally {
    download.disabled = false;
  }
});

boot().catch((error) => { status.textContent = error.message || '暂时读不到旧记录。'; });
