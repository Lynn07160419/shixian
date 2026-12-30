import { execFileSync } from 'node:child_process';
import { chmod, copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const home = homedir();
const source = fileURLToPath(new URL('.', import.meta.url));
const folder = join(home, '.local', 'share', 'shixian', 'codex');
const bin = join(home, '.local', 'bin');
const cli = join(bin, 'shixian');
const skill = join(process.env.CODEX_HOME || join(home, '.codex'), 'skills', 'shixian');
const run = (name, args, options = {}) => execFileSync(name, args, { stdio: 'inherit', ...options });
const quote = word => "'" + word.replaceAll("'", "'\\''") + "'";
const executable = process.execPath;
const input = process.argv[2];
if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('安装事线连接需要 Node.js 22 或更新版本。');
if (!input) throw new Error('请提供站点地址。用法为 node integrations/codex/install.mjs https://你的事线站点');
const url = new URL(input);
if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) {
  throw new Error('请提供事线的 HTTPS 站点地址。');
}

const servers = JSON.parse(run('codex', ['mcp', 'list', '--json'], { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' }));
const old = servers.find(s => s.name === 'shixian');
if (old && (old.transport.command !== cli || old.transport.args?.join(' ') !== 'mcp')) {
  throw new Error('已有同名的自定义 MCP 服务，保留原设置。');
}
for (const [path, marker] of [[cli, '# shixian-codex'], [join(skill, 'SKILL.md'), 'name: shixian']]) {
  const text = await readFile(path, 'utf8').catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (text !== undefined && !text.includes(marker)) throw new Error('保留已有文件，请先核对 ' + path);
}
for (const path of [folder, bin, skill]) await mkdir(path, { recursive: true, mode: 0o700 });
for (const name of ['package.json', 'package-lock.json']) await copyFile(join(source, name), join(folder, name));
run('npm', ['ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund'], { cwd: folder });
await copyFile(join(source, 'shixian.mjs'), join(folder, 'shixian.mjs'));
await writeFile(cli + '.new', '#!/bin/sh\n# shixian-codex\nexec ' + quote(executable) + ' ' + quote(join(folder, 'shixian.mjs')) + ' "$@"\n');
await chmod(cli + '.new', 0o700);
await rename(cli + '.new', cli);
await copyFile(join(source, 'SKILL.md'), join(skill, 'SKILL.md'));
if (!old) run('codex', ['mcp', 'add', 'shixian', '--', cli, 'mcp']);
run(cli, ['connect', url.origin]);
