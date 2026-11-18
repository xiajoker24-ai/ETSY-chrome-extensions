import { copyFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const output = new URL('../dist/', import.meta.url);
const files = [
  'manifest.json', 'background.js', 'extractors.js', 'content.js',
  'storage.js', 'zip.js', 'sidepanel.html', 'sidepanel.css', 'sidepanel.js',
];
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const file of files) await copyFile(new URL(file, root), new URL(file, output));
console.log(`扩展已打包到 ${join(fileURLToPath(root), 'dist')}`);
