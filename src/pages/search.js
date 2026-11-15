/** 搜索：事线名 + 进展正文一起搜。 */

import { el, debounce, isComposing } from '../dom.js';
import { go, entryPath, replaceRouteQuery } from '../router.js';
import { emptyState } from '../ui.js';
import { relative, truncate } from '../format.js';
import * as repo from '../repo.js';
import { topbar, bindStickyTopbar } from '../components/topbar.js';

export async function render({ query = new URLSearchParams() } = {}) {
  const page = el('div');
  const results = el('div', { class: 'search-results' });

  const input = el('input', {
    class: 'field',
    type: 'search',
    placeholder: '搜事线、相关人、记录或附件', 'aria-label': '搜索事线、记录或附件',
    autocomplete: 'off', value: query.get('q') || '', dataset: { initialFocus: 'true', navKey: 'search-input' },
  });

  page.append(
    topbar({ back: true, title: '搜索' }),
    el('div', { style: { padding: '8px 0 4px' } }, [input]),
    results
  );
  bindStickyTopbar(page);
  let persisted = input.value;
  let shown = input.value;
  let composing = false;

  function keepQuery() {
    if (!page.isConnected || persisted === input.value) return;
    replaceRouteQuery({ q: input.value });
    persisted = input.value;
  }
  const keepQueryLater = debounce(keepQuery, 160);
  function open(path, event) {
    keepQuery();
    go(path, { from: event.currentTarget });
  }

  function paint() {
    const q = input.value.trim();
    results.replaceChildren();

    if (!q) {
      const threads = repo.listThreads({ includeDone: true }).sort((a, b) => b.last_activity_at.localeCompare(a.last_activity_at)).slice(0, 8);
      if (!threads.length) {
        results.appendChild(emptyState({
          title: '还没有事线',
          hint: '回首页建一条，之后就能在这儿搜。',
        }));
        return;
      }
      results.appendChild(section('最近的事', [threadList(threads)]));
      return;
    }

    const threads = repo.searchThreads(q, 100, { includeDone: true });
    const entries = repo.searchEntries(q, 100);

    if (!threads.length && !entries.length) {
      const waiting = repo.inboxCount();
      const empty = emptyState({ title: '没找到', hint: '换个词试试。' });
      if (waiting) empty.appendChild(el('button', {
        class: 'btn', style: { marginTop: '14px' }, text: `去收件箱看看（${waiting} 条待归类）`,
        onClick: (event) => open('/inbox', event),
      }));
      results.appendChild(empty);
      return;
    }

    if (threads.length) {
      const matchingRecordIds = new Set(entries.map((entry) => entry.id));
      results.appendChild(section(`事线 ${threads.length}`, [threadList(threads, q, matchingRecordIds)]));
    }

    if (entries.length) {
      const list = el('div', { class: 'threads' });
      for (const e of entries) {
        const first = e.threads[0];
        const file = e.attachments.find((a) => a.file_name.toLowerCase().includes(q.toLowerCase()));
        const text = e.content?.trim() || (file ? '' : repo.entryPreview(e));
        const hit = text.toLowerCase().indexOf(q.toLowerCase());
        const start = Math.max(0, hit - 36);
        list.appendChild(el('button', {
          class: 'thread search-result',
          dataset: { navKey: `entry:${e.id}` },
          onClick: (event) => open(entryPath(e.id, first?.id, file?.id), event),
        }, [
          text ? el('div', { class: 'inbox-text' }, highlight(`${start ? '…' : ''}${truncate(text.slice(start), 200)}`, q)) : null,
          file ? el('div', { class: text ? 'tiny muted search-hit__file' : 'inbox-text search-hit__file' }, ['附件 · ', ...highlight(file.file_name, q)]) : null,
          el('div', { class: 'thread__sub' }, [
            el('span', { class: 'thread__last', text: first ? e.threads.map((t) => t.title).join('、') : '在收件箱里，还没归类' }),
            el('span', { class: 'thread__meta', text: relative(e.occurred_at) }),
            returnNote(),
          ]),
        ]));
      }
      results.appendChild(section(`记录 ${entries.length}`, [list]));
    }
  }

  function threadList(threads, q = '', matchingRecordIds = new Set()) {
    return el('div', { class: 'threads' }, threads.map((t) => threadRow(t, q, !matchingRecordIds.has(t.last_entry?.id))));
  }

  function section(title, children) {
    return el('section', { class: 'section' }, [
      el('div', { class: 'section__head' }, [el('span', { class: 'section__title', text: title })]),
      ...children,
    ]);
  }

  function threadRow(t, q, showPreview) {
    const latest = t.last_entry;
    const related = q && t.counterpart?.toLowerCase().includes(q.toLowerCase());
    return el('button', { class: 'thread search-result', dataset: { status: t.status, navKey: `thread:${t.id}` }, onClick: (event) => open(`/thread/${t.id}`, event) }, [
      el('div', { class: 'thread__top' }, [el('span', { class: 'thread__title' }, highlight(t.title, q)), t.status === 'done' ? el('span', {class: 'tag', text: '已完结'}) : null]),
      related ? el('div', { class: 'tiny muted search-hit__file' }, ['相关人 · ', ...highlight(t.counterpart, q)]) : null,
      el('div', { class: 'thread__sub' }, [
        showPreview ? el('span', { class: 'thread__last', text: latest ? truncate(repo.entryPreview(latest), 60) : '还没有记录' }) : null,
        showPreview && latest ? el('span', { class: 'thread__meta', text: relative(latest.occurred_at) }) : null,
        returnNote(),
      ]),
    ]);
  }

  function updateResults() {
    results.inert = false;
    if (shown !== input.value) { shown = input.value; paint(); }
    keepQueryLater();
  }
  input.addEventListener('compositionstart', () => { composing = true; results.inert = true; });
  input.addEventListener('compositionend', () => { composing = false; updateResults(); });
  input.addEventListener('input', (event) => {
    if (composing || isComposing(event)) { results.inert = true; return; }
    updateResults();
  });
  paint();

  return page;
}

function returnNote() { return el('span', { class: 'search-return-note', text: '刚查看' }); }

function highlight(text, query) {
  if (!query) return [text];
  const start = text.toLowerCase().indexOf(query.toLowerCase());
  if (start < 0) return [text];
  return [text.slice(0, start), el('mark', { class: 'search-match', text: text.slice(start, start + query.length) }), text.slice(start + query.length)];
}
