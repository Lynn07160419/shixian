import { cp, mkdir, readFile, writeFile, chmod, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('..', import.meta.url));
if (!process.argv[2]) throw new Error('Usage: node tools/build-sync.mjs NEW_OUTPUT_DIRECTORY');
const output = resolve(process.argv[2]);
await mkdir(output);
for (const name of ['assets', 'src', 'login', 'local-records', 'manifest.webmanifest']) {
  await cp(join(source, name), join(output, name), { recursive: true });
}
for (const name of ['db.js', 'backup.js', 'schedule-data.js', 'styles/base.css', 'styles/access.css']) {
  await cp(join(source, 'src', name), join(output, 'local-records', name.split('/').at(-1)));
}
let html = await readFile(join(source, 'index.html'), 'utf8');
html = html.replace('<head>', '<head>\n<meta name="shixian-storage" content="server">');

// 仅将可选表情的短文件名写到入口，图片本身由同步服务在登录后提供。
const stickers = await readdir(join(source, 'server/stickers'), { withFileTypes: true }).catch(error => {
  if (error.code === 'ENOENT') return [];
  throw error;
});
const names = stickers.filter(entry => entry.isFile() && /^[a-z][a-z0-9_-]{0,31}\.(png|jpg|webp)$/.test(entry.name))
  .map(entry => entry.name).sort();
if (names.length) html = html.replace('</head>', `<meta name="shixian-stickers" content="${names.join(',')}">\n</head>`);

// 正式站禁用文件缓存。将应用入口及其依赖合为一份脚本和一份样式，避免首次打开串行请求几十个模块。
// 直接预览源码、登录和旧记录导出仍使用独立文件，未安装构建依赖时沿用原发布方式。
const bundler = await import('esbuild').catch(error => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  console.warn('未安装 esbuild，保留独立模块。运行 npm ci 可启用打包。');
  return null;
});
if (bundler) {
  const pattern = /<link rel="stylesheet" href="(\.\/src\/styles\/[\w-]+\.css)">\s*/g;
  const styles = [...html.matchAll(pattern)].map(match => `import "${match[1]}";`);
  if (!styles.length) throw new Error('没有找到首页样式文件。');
  await bundler.build({
    stdin: { contents: [...styles, 'import "./src/main.js";'].join('\n'), resolveDir: source },
    outfile: join(output, 'src/main.js'), bundle: true, minify: true, format: 'esm', charset: 'utf8',
    target: ['es2022', 'safari16.4'],
  });
  html = html.replace(pattern, '').replace('</head>', '<link rel="stylesheet" href="./src/main.css">\n</head>');
}
await writeFile(join(output, 'index.html'), html);

// Source files may be private on a developer's machine. The static output
// must be readable by the web server, independently of those source modes.
async function setStaticPermissions(directory) {
  await chmod(directory, 0o755);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await setStaticPermissions(path);
    else if (entry.isFile()) await chmod(path, 0o644);
  }
}
await setStaticPermissions(output);
