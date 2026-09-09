import assert from 'node:assert/strict';
import test from 'node:test';
import { candidateTableSchema, monitorTableMissingFields } from './profile-schema.mjs';

const schemaValidation = await import('./monitor-schema-validation.mjs').catch(() => ({}));

test('reports all Profile-schema type, style and option mismatches without network access', () => {
  assert.equal(typeof schemaValidation.schemaDefinitionErrors, 'function');
  const actualMonitorFields = [
    { name: '24h内500k爆款数', type: 'number', style: { type: 'plain', precision: 2 } },
    {
      name: '运行状态',
      type: 'select',
      multiple: true,
      options: [
        { name: '成功' },
        { name: '待重试' },
        { name: '写入失败' },
      ],
    },
    {
      name: '监控状态',
      type: 'select',
      multiple: true,
      options: [
        { name: '监控中（正常执行）' },
        { name: '暂停监控（人工/重复账号）' },
      ],
    },
    { name: '连续无100k+次数', type: 'text' },
    { name: '最新视频发布时间', type: 'datetime', style: { format: 'yyyy/MM/dd' } },
  ];
  const actualCandidateFields = candidateTableSchema.fields.map((field) => ({
    ...field,
    style: field.style ? { ...field.style } : undefined,
    options: field.options ? field.options.map((option) => ({ ...option })) : undefined,
  }));
  actualCandidateFields.find((field) => field.name === '视频链接').style.type = 'plain';
  actualCandidateFields.find((field) => field.name === '建议状态').multiple = true;

  assert.deepEqual(schemaValidation.schemaDefinitionErrors(actualMonitorFields, monitorTableMissingFields, '主监控表'), [
    '主监控表.24h内500k爆款数：style.precision 应为 0，实际为 2',
    '主监控表.运行状态：select options 应为 成功（写回已验证）、待重试（抓取/写回失败）、写入失败（当前未使用），实际为 成功、待重试、写入失败',
    '主监控表.运行状态：multiple 应为 false，实际为 true',
    '主监控表.监控状态：select options 应为 监控中（正常执行）、暂停监控（人工/重复账号）、待修正（资料错误）、成本保护暂停（达到成本上限），实际为 监控中（正常执行）、暂停监控（人工/重复账号）',
    '主监控表.监控状态：multiple 应为 false，实际为 true',
    '主监控表.连续无100k+次数：type 应为 number，实际为 text',
    '主监控表.连续无100k+次数：style.type 应为 plain，实际为 undefined',
    '主监控表.连续无100k+次数：style.precision 应为 0，实际为 undefined',
    '主监控表.最新视频发布时间：style.format 应为 yyyy-MM-dd HH:mm，实际为 yyyy/MM/dd',
  ]);
  assert.deepEqual(schemaValidation.schemaDefinitionErrors(actualCandidateFields, candidateTableSchema.fields, '待剪辑清单'), [
    '待剪辑清单.视频链接：style.type 应为 url，实际为 plain',
    '待剪辑清单.建议状态：multiple 应为 false，实际为 true',
  ]);
});
