/** 进展时间线：按天分组，倒序。 */

import { el } from '../dom.js';
import { sheet, objectUrl } from '../ui.js';
import { dayLabel, relative, hm, ymd, fileSize, momentLabel, isBackfilled, truncate } from '../format.js';
import { kindOf, downloadName } from '../media.js';
import * as repo from '../repo.js';
import { editRecord } from './entry-actions.js';

export function renderTimeline(entries, { editing = false, onChange, currentThreadId = null, empty = true, branchTitles = null, filteredBranchId = null } = {}) {
  if (!entries.length) {
    if (!empty) return el('div');
    return el('div', { class: 'empty' }, [
      el('div', { class: 'empty__title', text: '这条线上还没有记录' }),
    ]);
  }

  const wrap = el('div', { class: 'timeline' });
  let lastDay = null;

  // 只有一天、而且是今天的记录时，「今天」这个分组标题是多余的（每条自己带时间）
  const days = new Set(entries.map((e) => dayOf(e.occurred_at)));
  const showDays = days.size > 1 || !days.has(dayOf(new Date().toISOString()));

  for (const entry of entries) {
    const day = dayOf(entry.occurred_at);
    if (showDays && day !== lastDay) {
      wrap.appendChild(
        el('div', { class: 'tl-day' }, [
          el('span', { class: 'tl-day__label', text: dayLabel(entry.occurred_at) }),
        ])
      );
      lastDay = day;
    }
    wrap.appendChild(renderEntry(entry, { editing, onChange, currentThreadId, branchTitles, filteredBranchId }));
  }

  return wrap;
}

function dayOf(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** 分组标题已经写了日期，条目里只留时刻；今天的条目给相对时间 */
function entryTime(iso) {
  const d = new Date(iso);
  const isToday = ymd(d) === ymd();
  return isToday ? relative(iso) : hm(iso);
}

function renderEntry(entry, { editing, onChange, currentThreadId, branchTitles, filteredBranchId }) {
  // 父线的时间线里混着分支记的事，用文字标出所属分支。
  const branchIds = branchTitles
    ? [...new Set(entry.thread_ids)].filter((id) => id !== filteredBranchId && branchTitles.has(id))
    : [];
  const shownBranches = new Set(branchIds);

  // 已经在「属于哪一路」里说过的，就别再在「也挂在」里重复一遍
  const others = currentThreadId
    ? entry.threads.filter((t) => t.id !== Number(currentThreadId) && t.id !== filteredBranchId && !shownBranches.has(t.id))
    : [];

  const foot = el('div', { class: 'tl-item__foot' });

  const sourceLabel = entry.source === 'ocr' ? '图片识字' : entry.source === 'voice' ? '语音' : null;
  if (sourceLabel) foot.appendChild(el('span', { class: 'tag', text: sourceLabel }));
  if (entry.edited) {
    foot.appendChild(el('span', { class: 'tag', text: '改过' }));
  }
  if (others.length) {
    foot.appendChild(
      el('span', { class: 'tiny faint', text: `也挂在：${others.map((t) => t.title).join('、')}` })
    );
  }

  const node = el('div', { class: 'tl-item', dataset: { entryId: String(entry.id) } }, [
    el('div', { class: 'tl-item__head' }, [
      el('span', { class: 'tl-item__time', text: entryTime(entry.occurred_at) }),
      // 补记：事情发生在过去的某天，但那天之后才记下来。标一下，
      // 免得日后回看时误以为这条是当时当场记的。
      isBackfilled(entry)
        ? el('span', {
            class: 'tag tag--backfill',
            text: '补记',
            title: `记于 ${momentLabel(entry.created_at)}`,
          })
        : null,
      ...branchIds.map((id) => el('span', {
        class: 'tag tag--branch',
        text: branchTitles.get(id),
        title: `这条记在「${branchTitles.get(id)}」那一路`,
      })),
      editing ? el('button', {
        class: 'btn btn--sm record-edit tl-item__edit', text: '编辑记录',
        'aria-label': `编辑记录：${truncate(repo.entryPreview(entry), 48)}`, 'aria-haspopup': 'dialog',
        onClick: () => editRecord(entry, {
          removableFrom: entry.threads.filter((thread) => thread.id === Number(currentThreadId) || branchTitles?.has(thread.id)),
          onChange,
        }),
      }) : null,
    ]),
    el('div', { class: 'tl-item__body', text: entry.content || (!entry.attachments.length ? '这条记录的附件已移除' : '') }),
  ]);

  if (entry.attachments?.length) {
    node.appendChild(renderAttachments(entry.attachments));
  }

  // 只有带标签时这一行才需要存在，否则它会白白占掉一条记录的高度
  if (foot.firstChild) node.appendChild(foot);
  return node;
}

export function renderAttachments(list) {
  const strip = el('div', { class: 'atts' });

  for (const a of list) {
    const url = a.blob ? objectUrl(a.blob) : null;
    const isImg = (a.mime_type || '').startsWith('image/');

    const body = isImg && url
      ? el('button', { class: 'att__preview', 'aria-label': `查看图片：${a.file_name}`, onClick: () => previewImage(url, a.file_name) }, [el('img', { class: 'att__img', src: url, alt: a.file_name, loading: 'lazy' })])
      : el('a', {
          class: 'att__file',
          href: url || null,
          'aria-disabled': url ? null : 'true',
          title: url ? a.file_name : '旧备份中没有这个附件文件',
          download: downloadName(a.file_name),
          onClick: (e) => { if (!url) e.preventDefault(); },
        }, [
          el('span', { class: 'att__kind', text: kindOf(a.mime_type) }),
          el('span', { class: 'att__name', text: a.file_name }),
          el('span', { class: 'att__size', text: url ? fileSize(a.size_bytes) : '缺原文件' }),
        ]);

    strip.appendChild(
      el('div', { class: `att${isImg ? ' att--img' : ''}`, dataset: { attachmentId: String(a.id) } }, [body])
    );
  }
  return strip;
}

/** 页内看大图，不开新窗口（移动端弹窗常被拦） */
function previewImage(url, name) {
  const s = sheet({ title: name });
  s.body.appendChild(
    el('img', {
      src: url,
      alt: name,
      style: { width: '100%', height: 'auto', borderRadius: '4px', display: 'block' },
    })
  );
  s.body.appendChild(el('div', { style: { height: '10px' } }));
  s.body.appendChild(
    el('a', {
      class: 'btn btn--block',
      href: url,
      download: downloadName(name),
      text: '下载图片',
    })
  );
}
