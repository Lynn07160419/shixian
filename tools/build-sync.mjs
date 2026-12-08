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
const local = await readFile(join(source, 'index.html'), 'utf8');
await writeFile(join(output, 'index.html'), local.replace('<head>', '<head>\n<meta name="shixian-storage" content="server">'));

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
