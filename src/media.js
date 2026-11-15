/**
 * 附件处理：图片压缩 + 类型判断。
 *
 * 为什么必须压缩：IndexedDB 的配额是「整个源共享，通常几百 MB」，
 * 一张手机照片 4MB，存一百张就写不进去了。压到长边 1600、JPEG 0.82，
 * 一般落到 200–400KB，看截图和文档够清楚。
 */

export const MAX_FILE_BYTES = 25 * 1024 * 1024; // 单文件硬上限
const MAX_EDGE = 1600;
const QUALITY = 0.82;

export function isImage(file) {
  return (file.type || '').startsWith('image/');
}

/** 文件类型 → 一个短标签，用于列表展示 */
export function kindOf(mime = '') {
  if (mime.startsWith('image/')) return '图片';
  if (mime === 'application/pdf') return 'PDF';
  if (mime.startsWith('video/')) return '视频';
  if (mime.startsWith('audio/')) return '音频';
  if (mime.includes('word')) return 'Word';
  if (mime.includes('sheet') || mime.includes('excel') || mime === 'text/csv') return '表格';
  if (mime.startsWith('text/')) return '文本';
  return '文件';
}

export function readableSize(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 把 File 读成 Blob；图片顺带压到合理尺寸 */
export async function prepareFile(file) {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`「${file.name}」超过 25MB，换小一点的或者先压缩`);
  }

  if (!isImage(file)) {
    return { blob: file, name: file.name, mime: file.type || 'application/octet-stream', size: file.size };
  }

  // 小于 300KB 的图通常已经是压缩过的截图，再压一次反而糊
  if (file.size < 300 * 1024) {
    return { blob: file, name: file.name, mime: file.type || 'image/jpeg', size: file.size };
  }

  try {
    const bitmap = await loadBitmap(file);
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY));
    if (!blob) return { blob: file, name: file.name, mime: file.type, size: file.size };

    // 压完更大就保留原图（小尺寸 PNG 截图常见）
    if (blob.size >= file.size) {
      return { blob: file, name: file.name, mime: file.type || 'image/jpeg', size: file.size };
    }

    return { blob, name: replaceExt(file.name, 'jpg'), mime: 'image/jpeg', size: blob.size };
  } catch {
    // 解不开（比如 HEIC）就原样存，至少能下载回来
    return { blob: file, name: file.name, mime: file.type || 'application/octet-stream', size: file.size };
  }
}

async function loadBitmap(file) {
  // createImageBitmap 带 imageOrientation 会按 EXIF 摆正，手机竖拍才不会躺倒
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      try {
        return await createImageBitmap(file);
      } catch {
        /* 落到下面的 img 方案 */
      }
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('图片解不开'));
      img.src = url;
    });
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
}

function replaceExt(name, ext) {
  const i = name.lastIndexOf('.');
  return `${i > 0 ? name.slice(0, i) : name}.${ext}`;
}

/** 从附件行生成可下载的链接地址 */
export function downloadName(name = 'file') {
  return name.replace(/[/\\:*?"<>|]/g, '_');
}
