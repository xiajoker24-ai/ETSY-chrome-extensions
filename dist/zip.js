/* ZIP store method: JPEG/WebP/PNG are already compressed, so no second compression is needed. */
(() => {
  const encoder = new TextEncoder();
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let value = n;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[n] = value >>> 0;
  }

  function crc32(bytes) {
    let value = 0xffffffff;
    for (const byte of bytes) value = table[(value ^ byte) & 255] ^ (value >>> 8);
    return (value ^ 0xffffffff) >>> 0;
  }

  function dataView(size) {
    const bytes = new Uint8Array(size);
    return { bytes, view: new DataView(bytes.buffer) };
  }

  function dosTime(date) {
    const year = Math.max(1980, date.getFullYear());
    return {
      time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
      date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    };
  }

  function create(entries) {
    if (entries.length > 65535) throw new Error('单个 ZIP 的文件数超过上限');
    const now = dosTime(new Date());
    const parts = [];
    const directory = [];
    let offset = 0;
    for (const entry of entries) {
      const name = encoder.encode(entry.name);
      const content = typeof entry.data === 'string' ? encoder.encode(entry.data) : new Uint8Array(entry.data);
      if (content.length > 0xffffffff || name.length > 65535) throw new Error('ZIP 文件过大');
      const checksum = crc32(content);
      const local = dataView(30);
      local.view.setUint32(0, 0x04034b50, true);
      local.view.setUint16(4, 20, true);
      local.view.setUint16(6, 0x0800, true);
      local.view.setUint16(10, now.time, true);
      local.view.setUint16(12, now.date, true);
      local.view.setUint32(14, checksum, true);
      local.view.setUint32(18, content.length, true);
      local.view.setUint32(22, content.length, true);
      local.view.setUint16(26, name.length, true);
      parts.push(local.bytes, name, content);

      const central = dataView(46);
      central.view.setUint32(0, 0x02014b50, true);
      central.view.setUint16(4, 20, true);
      central.view.setUint16(6, 20, true);
      central.view.setUint16(8, 0x0800, true);
      central.view.setUint16(12, now.time, true);
      central.view.setUint16(14, now.date, true);
      central.view.setUint32(16, checksum, true);
      central.view.setUint32(20, content.length, true);
      central.view.setUint32(24, content.length, true);
      central.view.setUint16(28, name.length, true);
      central.view.setUint32(42, offset, true);
      directory.push(central.bytes, name);
      offset += local.bytes.length + name.length + content.length;
    }
    const centralSize = directory.reduce((sum, part) => sum + part.length, 0);
    if (offset + centralSize > 0xffffffff) throw new Error('单个 ZIP 超过 4 GB 上限');
    const end = dataView(22);
    end.view.setUint32(0, 0x06054b50, true);
    end.view.setUint16(8, entries.length, true);
    end.view.setUint16(10, entries.length, true);
    end.view.setUint32(12, centralSize, true);
    end.view.setUint32(16, offset, true);
    return new Blob([...parts, ...directory, end.bytes], { type: 'application/zip' });
  }

  function csv(headers, rows) {
    const safe = value => {
      let text = String(value ?? '');
      if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
      return `"${text.replaceAll('"', '""')}"`;
    };
    return '\ufeff' + [headers, ...rows].map(row => row.map(safe).join(',')).join('\r\n') + '\r\n';
  }

  const api = { create, csv, crc32 };
  globalThis.EtsyZip = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
