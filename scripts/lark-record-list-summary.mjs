import { readFile } from 'node:fs/promises';

const inputPath = process.argv[2];
const input = inputPath ? decodeTextBuffer(await readFile(inputPath)) : await readStdin();

function decodeTextBuffer(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.toString('utf16le');
  if (buffer[0] === 0xfe && buffer[1] === 0xff) throw new Error(`unsupported UTF-16BE text file: ${inputPath}`);
  if (buffer[1] === 0x00 || buffer[3] === 0x00) return buffer.toString('utf16le');
  return buffer.toString('utf8');
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      text += chunk;
    });
    process.stdin.on('end', () => resolve(text));
    process.stdin.on('error', reject);
  });
}

function parseMarkdownTable(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().startsWith('|'));
  if (lines.length < 3) return [];
  const headers = splitRow(lines[0]);
  return lines.slice(2).map((line) => {
    const cells = splitRow(line);
    return Object.fromEntries(headers.map((header, index) => [header, cells[index] || '']));
  });
}

function splitRow(line) {
  return line.split('|').slice(1, -1).map((cell) => cleanCell(cell));
}

function cleanCell(cell) {
  return cell
    .replace(/<br>/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim();
}

function isUsefulOriginalId(originalId) {
  return originalId && originalId !== '找不到' && originalId !== '重复';
}

const records = parseMarkdownTable(input);
const pendingRows = records
  .filter((record) => record['账号id'] && !record['原博主id'])
  .map((record) => ({
    recordId: record._record_id,
    sourceAccountId: record['账号id'],
  }));
const existingOriginalIds = [...new Set(records.map((record) => record['原博主id']).filter(isUsefulOriginalId))];

console.log(JSON.stringify({ pendingRows, existingOriginalIds }, null, 2));
