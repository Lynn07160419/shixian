#!/usr/bin/env node
// 把源码复制到临时目录，并使用独立数据库。回归检验不会碰预览站的数据。
import { mkdtemp, cp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
const target = await mkdtemp(join(tmpdir(), 'shixian-regression-'));
for (const name of ['src', 'assets', 'tests', 'server', 'dev-server.py']) await cp(resolve(name), join(target, name), { recursive: true });
const databaseFile = join(target, 'src/db.js');
const source = await readFile(databaseFile, 'utf8');
await writeFile(databaseFile, source.replace("const DB_NAME = 'shixian';", `const DB_NAME = 'shixian-test-${randomUUID()}';`));
console.log(`Test copy: ${target}`);
console.log('Regression: http://127.0.0.1:5189/tests/regression.html');
const server = spawn('python3', ['-u', 'dev-server.py', '5189'], { cwd: target, stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { server.kill(signal); });
server.on('exit', (code) => process.exit(code || 0));
