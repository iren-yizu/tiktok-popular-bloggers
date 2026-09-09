import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { CANDIDATE_STATUS_LABELS } from './monitor-option-labels.mjs';
import { candidateTableSchema } from './profile-schema.mjs';

const ENTRY_BASIS = '24h内｜10万+｜≥60秒/时长缺失｜有链接｜非置顶';
const HISTORICAL_STATUS = '待人工补充（缺封面/媒体/字幕）';
const HISTORICAL_EXPLANATION = '历史候选无本轮 TikHub 同次响应，未补调接口';

export function compactPlayCount(playCount) {
  if (playCount < 1000) return String(Math.round(playCount));
  if (playCount < 1_000_000) return `${Math.round(playCount / 100) / 10}k`;
  return `${Math.round(playCount / 10_000) / 100}M`;
}

function fieldsByName(fields) {
  return new Map(fields.map((field) => [field.name, field]));
}

function recordIds(records) {
  return records.map(({ recordId }) => recordId).sort();
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function originalValuesUnchanged(beforeFields, beforeRecords, afterFields, afterRecords) {
  const beforeByName = fieldsByName(beforeFields);
  const afterByName = fieldsByName(afterFields);
  const afterById = new Map(afterRecords.map((record) => [record.recordId, record]));
  return ['视频 ID', '视频链接', '播放量'].every((name) => {
    const beforeId = beforeByName.get(name)?.id;
    const afterId = afterByName.get(name)?.id;
    return beforeId === afterId && beforeRecords.every((record) => (
      sameJson(record.values[beforeId], afterById.get(record.recordId)?.values[afterId])
    ));
  });
}

function singleValue(value) {
  return Array.isArray(value) && value.length === 1 ? value[0] : value;
}

export function buildMigrationReport({ beforeFields, beforeRecords, afterFields, afterRecords }) {
  const beforeByName = fieldsByName(beforeFields);
  const afterByName = fieldsByName(afterFields);
  const desiredFormula = candidateTableSchema.fields.find(({ name }) => name === '播放量显示').formula;
  const statusOptions = afterByName.get('建议状态')?.options?.map(({ name }) => name) || [];
  const desiredOptions = Object.values(CANDIDATE_STATUS_LABELS);
  const sameRecords = sameJson(recordIds(beforeRecords), recordIds(afterRecords));
  const sameOriginalValues = originalValuesUnchanged(
    beforeFields, beforeRecords, afterFields, afterRecords,
  );
  const durationRenamedInPlace = beforeByName.get('视频时长')?.id
    === afterByName.get('时长')?.id && !afterByName.has('视频时长');
  const formulaVerified = afterByName.get('播放量显示')?.expression?.replaceAll(/\s/g, '')
    === desiredFormula.replaceAll(/\s/g, '');
  const ids = {
    basis: afterByName.get('入选依据')?.id,
    status: afterByName.get('分析状态')?.id,
    explanation: afterByName.get('分析说明')?.id,
  };
  const historicalBackfillVerified = afterRecords.filter(({ values }) => (
    values[ids.basis] === ENTRY_BASIS
    && singleValue(values[ids.status]) === HISTORICAL_STATUS
    && values[ids.explanation] === HISTORICAL_EXPLANATION
  )).length;
  const checks = [
    [afterFields.length === 24, `迁移后字段数不是 24：${afterFields.length}`],
    [beforeRecords.length === afterRecords.length, '迁移前后记录数不一致'],
    [sameRecords, '迁移前后记录 ID 不一致'],
    [sameOriginalValues, '视频 ID、视频链接或原始播放量发生变化'],
    [durationRenamedInPlace, '视频时长没有按原字段 ID 原位改名为时长'],
    [sameJson(statusOptions, desiredOptions), '建议状态选项与规则文本不一致'],
    [formulaVerified, '播放量显示公式与设计不一致'],
    [historicalBackfillVerified === afterRecords.length, '历史候选回填不完整'],
  ];
  const issues = checks.filter(([passed]) => !passed).map(([, issue]) => issue);
  return {
    ok: issues.length === 0,
    issues,
    fieldCount: { before: beforeFields.length, after: afterFields.length },
    recordCount: { before: beforeRecords.length, after: afterRecords.length },
    recordIdsUnchanged: sameRecords,
    originalValuesUnchanged: sameOriginalValues,
    durationRenamedInPlace,
    suggestionOptions: statusOptions,
    formulaVerified,
    formulaExamples: Object.fromEntries(
      [999, 1000, 244800, 1250000].map((value) => [String(value), compactPlayCount(value)]),
    ),
    historicalBackfillVerified,
  };
}

function optionValue(argv, name, fallback) {
  const index = argv.indexOf(name);
  return index === -1 ? fallback : argv[index + 1];
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'));
}

if (import.meta.url === `file:///${process.argv[1]?.replaceAll('\\', '/')}`) {
  const before = path.resolve(optionValue(process.argv, '--before', 'tmp/candidate-enrichment-migration/base-before'));
  const after = path.resolve(optionValue(process.argv, '--after', 'tmp/candidate-enrichment-migration/base-after'));
  const output = path.resolve(optionValue(
    process.argv, '--output', 'tmp/candidate-enrichment-migration/comparison.json',
  ));
  const report = buildMigrationReport({
    beforeFields: await readJson(path.join(before, 'fields.json')),
    beforeRecords: await readJson(path.join(before, 'records.json')),
    afterFields: await readJson(path.join(after, 'fields.json')),
    afterRecords: await readJson(path.join(after, 'records.json')),
  });
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}
