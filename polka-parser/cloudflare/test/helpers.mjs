// Общие помощники тестов (только Node-API, в src/ не используется).
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { crc32 } from '../src/zip.js';

const FIXTURES_DIR = new URL('../../tests/fixtures/', import.meta.url);
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

/** Прочитать HTML-фикстуру из tests/fixtures исходного Python-проекта. */
export function fixture(name) {
  return readFileSync(new URL(name, FIXTURES_DIR), 'utf8');
}

export { PUBLIC_DIR };

export function htmlResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

/**
 * Разобрать ZIP, собранный src/zip.js (метод stored).
 * Заодно проверяет сигнатуры, CRC и размеры.
 */
export function readZip(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('readZip expects Uint8Array');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('ZIP: EOCD not found');
  const total = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (centralOffset + centralSize !== eocd) throw new Error('ZIP: bad central directory bounds');

  const entries = new Map();
  const names = [];
  let pointer = centralOffset;
  for (let i = 0; i < total; i += 1) {
    if (view.getUint32(pointer, true) !== 0x02014b50) throw new Error('ZIP: bad central signature');
    const flags = view.getUint16(pointer + 8, true);
    const method = view.getUint16(pointer + 10, true);
    const crc = view.getUint32(pointer + 16, true);
    const compressedSize = view.getUint32(pointer + 20, true);
    const size = view.getUint32(pointer + 24, true);
    const nameLength = view.getUint16(pointer + 28, true);
    const extraLength = view.getUint16(pointer + 30, true);
    const commentLength = view.getUint16(pointer + 32, true);
    const localOffset = view.getUint32(pointer + 42, true);
    const name = decoder.decode(bytes.subarray(pointer + 46, pointer + 46 + nameLength));
    if (view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`ZIP: bad local signature for ${name}`);
    }
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const localName = decoder.decode(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength));
    if (localName !== name) throw new Error(`ZIP: local/central name mismatch for ${name}`);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = bytes.subarray(dataStart, dataStart + compressedSize);
    if (method !== 0) throw new Error(`ZIP: unsupported method ${method} for ${name}`);
    if (compressedSize !== size) throw new Error(`ZIP: size mismatch for ${name}`);
    if (crc32(data) !== crc) throw new Error(`ZIP: CRC mismatch for ${name}`);
    entries.set(name, {
      name,
      flags,
      method,
      crc,
      size,
      data,
      text: decoder.decode(data),
    });
    names.push(name);
    pointer += 46 + nameLength + extraLength + commentLength;
  }
  if (pointer !== eocd) throw new Error('ZIP: trailing bytes after central directory');
  return { names, entries, total };
}

/** Заглушка статики: читает файлы из cloudflare/public и ведёт журнал запросов. */
export function createFakeAssets(publicDir = PUBLIC_DIR) {
  const root = path.resolve(publicDir);
  const calls = [];
  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8',
  };
  const assets = {
    calls,
    async fetch(request) {
      const url = new URL(request.url);
      calls.push({ url: url.href, method: request.method });
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return new Response('Not found', { status: 404 });
      }
      const filePath = path.resolve(root, `.${pathname}`);
      if (filePath !== root && !filePath.startsWith(root + path.sep)) {
        return new Response('Not found', { status: 404 });
      }
      let data;
      try {
        data = await readFile(filePath);
      } catch {
        return new Response('Not found', { status: 404 });
      }
      const type = mimeTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      return new Response(request.method === 'HEAD' ? null : data, {
        status: 200,
        headers: { 'content-type': type, etag: '"fixture-etag"' },
      });
    },
  };
  return assets;
}

/** Минимальный CSV-парсер RFC 4180 — для проверки round-trip выгрузки. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += char;
      i += 1;
      continue;
    }
    if (char === '"' && field === '') {
      inQuotes = true;
      i += 1;
    } else if (char === ',') {
      row.push(field);
      field = '';
      i += 1;
    } else if (char === '\r' && text[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 2;
    } else {
      field += char;
      i += 1;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
