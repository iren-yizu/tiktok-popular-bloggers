import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { listRecords, readJsonFile, runLark, writeJsonFile } from './monitor-lark.mjs';

const config = await readJsonFile(process.argv[2] || 'config/monitor.config.json');
const summaryPaths = process.argv.slice(3);
if (summaryPaths.length === 0) throw new Error('Pass at least one summary.json path');

const seqFieldId = 'fld8E8Mzms';
const viral10kFieldId = 'fldAnSohmy';
const countsBySeq = new Map();
const resultPattern = /"seq"\s*:\s*(\d+)[\s\S]*?"viral20kCount"\s*:\s*(\d+)/g;

for (const summaryPath of summaryPaths) {
  const text = await readFile(summaryPath, 'utf8');
  for (const match of text.matchAll(resultPattern)) {
    const seq = Number(match[1]);
    if (seq >= 5 && seq <= 60) countsBySeq.set(seq, Number(match[2]));
  }
}

const records = await listRecords(config, [seqFieldId]);
const updateRecords = {};
for (const record of records) {
  const seq = Number(record.values[seqFieldId]);
  if (countsBySeq.has(seq)) {
    updateRecords[record.recordId] = { [viral10kFieldId]: countsBySeq.get(seq) };
  }
}

const relativePath = path.join('tmp', 'backfill-10k-counts.json');
await writeJsonFile(relativePath, { update_records: updateRecords });
await runLark([
  'base', '+record-batch-update', '--as', 'user',
  '--base-token', config.baseToken,
  '--table-id', config.tableId,
  '--json', `@${relativePath}`,
]);

const missingSeqs = [];
for (let seq = 5; seq <= 60; seq += 1) {
  if (!countsBySeq.has(seq)) missingSeqs.push(seq);
}
console.log(JSON.stringify({ updated: Object.keys(updateRecords).length, missingSeqs }, null, 2));
