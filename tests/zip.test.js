const test = require('node:test');
const assert = require('node:assert/strict');
const zip = require('../zip.js');

test('CSV 防止公式注入并正确转义', () => {
  const csv = zip.csv(['title', 'text'], [['=SUM(1,2)', 'A,"B"']]);
  assert.ok(csv.startsWith('\ufeff'));
  assert.match(csv, /"'=SUM\(1,2\)"/);
  assert.match(csv, /"A,""B"""/);
});

test('ZIP 包含有效的头部、目录和 CRC32', async () => {
  assert.equal(zip.crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const bytes = new Uint8Array(await zip.create([{ name: 'hello.txt', data: 'hello' }]).arrayBuffer());
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(bytes.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(bytes.length - 14, true), 1);
});
