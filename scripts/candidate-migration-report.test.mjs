import assert from 'node:assert/strict';
import test from 'node:test';

import { buildMigrationReport, compactPlayCount } from './candidate-migration-report.mjs';
import { candidateTableSchema } from './profile-schema.mjs';

test('compact play-count examples match the Base formula contract', () => {
  assert.deepEqual([999, 1000, 244800, 1250000].map(compactPlayCount), [
    '999', '1k', '244.8k', '1.25M',
  ]);
});

test('migration report proves schema, records, original values, options, and backfill', () => {
  const formula = candidateTableSchema.fields.find(({ name }) => name === '播放量显示').formula;
  const beforeFields = [
    { id: 'video', name: '视频 ID' }, { id: 'link', name: '视频链接' },
    { id: 'plays', name: '播放量' }, { id: 'duration', name: '视频时长' },
    { id: 'status', name: '建议状态' },
  ];
  const afterFields = [
    ...beforeFields.filter(({ name }) => !['视频时长', '建议状态'].includes(name)),
    { id: 'duration', name: '时长' },
    { id: 'status', name: '建议状态', options: [
      { name: '建议确认剪辑（案件/热点20万+；其他30万+）' },
      { name: '待定（10万+未达确认线）' }, { name: '已过期（发现超24小时）' },
    ] },
    { id: 'basis', name: '入选依据' }, { id: 'analysis', name: '分析状态' },
    { id: 'explanation', name: '分析说明' },
    { id: 'display', name: '播放量显示', expression: formula.replaceAll(' ', '') },
    ...Array.from({ length: 15 }, (_, index) => ({ id: `extra-${index}`, name: `extra-${index}` })),
  ];
  const beforeRecords = [{ recordId: 'recOne', values: {
    video: 'v1', link: 'https://example.com/1', plays: 244800,
  } }];
  const afterRecords = [{ recordId: 'recOne', values: {
    video: 'v1', link: 'https://example.com/1', plays: 244800,
    status: ['待定（10万+未达确认线）'],
    basis: '24h内｜10万+｜≥60秒/时长缺失｜有链接｜非置顶',
    analysis: ['待人工补充（缺封面/媒体/字幕）'],
    explanation: '历史候选无本轮 TikHub 同次响应，未补调接口',
  } }];

  const report = buildMigrationReport({ beforeFields, beforeRecords, afterFields, afterRecords });
  assert.equal(report.ok, true);
  assert.deepEqual(report.issues, []);
  assert.equal(report.fieldCount.after, 24);
  assert.equal(report.durationRenamedInPlace, true);
  assert.equal(report.historicalBackfillVerified, 1);
});
