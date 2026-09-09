import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { listFields, listRecords, readJsonFile } from './monitor-lark.mjs';


function optionValue(argv, name, fallback) {
  const index = argv.indexOf(name);
  return index === -1 ? fallback : argv[index + 1];
}


export async function snapshotCandidateTable({ config, outputDirectory }) {
  if (!config.candidateTableId) throw new Error('Missing candidateTableId');
  const candidateConfig = {
    ...config, tableId: config.candidateTableId,
    viewId: config.candidateViewId,
  };
  const { fields } = await listFields(candidateConfig);
  const records = await listRecords(candidateConfig, fields.map(({ id }) => id));
  await mkdir(outputDirectory, { recursive: true });
  const manifest = {
    capturedAt: new Date().toISOString(), baseToken: '[REDACTED]',
    tableId: candidateConfig.tableId,
    viewId: candidateConfig.viewId || null,
    fieldCount: fields.length, recordCount: records.length,
    paginationComplete: true,
  };
  await Promise.all([
    writeFile(path.join(outputDirectory, 'fields.json'), JSON.stringify(fields, null, 2)),
    writeFile(path.join(outputDirectory, 'records.json'), JSON.stringify(records, null, 2)),
    writeFile(path.join(outputDirectory, 'manifest.json'), JSON.stringify(manifest, null, 2)),
  ]);
  return manifest;
}


if (import.meta.url === `file:///${process.argv[1]?.replaceAll('\\', '/')}`) {
  const configPath = optionValue(process.argv, '--config', 'config/tikhub-monitor.config.json');
  const outputDirectory = optionValue(
    process.argv, '--output', 'tmp/candidate-enrichment-migration/base-before',
  );
  const manifest = await snapshotCandidateTable({
    config: await readJsonFile(path.resolve(configPath)),
    outputDirectory: path.resolve(outputDirectory),
  });
  console.log(JSON.stringify(manifest, null, 2));
}
