import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const chinaDateTimeFormat = 'yyyy-MM-dd HH:mm';

test('config example reserves an optional candidate table ID', async () => {
  const config = JSON.parse(
    await readFile(new URL('../config/tikhub-monitor.config.example.json', import.meta.url), 'utf8'),
  );

  assert.equal(config.candidateTableId, 'your_feishu_candidate_table_id');
});

test('exports only the missing monitoring fields required by the Profile', async () => {
  const { monitorTableMissingFields } = await import('./profile-schema.mjs');

  assert.deepEqual(monitorTableMissingFields, [
    {
      name: '24h内500k爆款数',
      type: 'number',
      style: { type: 'plain', precision: 0 },
    },
    {
      name: '运行状态',
      type: 'select',
      multiple: false,
      options: [
        { name: '成功（写回已验证）' },
        { name: '待重试（抓取/写回失败）' },
        { name: '写入失败（当前未使用）' },
      ],
    },
    {
      name: '监控状态',
      type: 'select',
      multiple: false,
      options: [
        { name: '监控中（正常执行）' },
        { name: '暂停监控（人工/重复账号）' },
        { name: '待修正（资料错误）' },
        { name: '成本保护暂停（达到成本上限）' },
      ],
    },
    {
      name: '监控建议',
      type: 'select',
      multiple: false,
      options: [
        { name: '持续监控（其余/数据不足）' },
        { name: '暂不监控（7个监控日无10万+）' },
        { name: '建议删除（15个自然日未发视频）' },
      ],
    },
    {
      name: '连续无100k+次数',
      type: 'number',
      style: { type: 'plain', precision: 0 },
    },
    {
      name: '最新视频发布时间',
      type: 'datetime',
      style: { format: chinaDateTimeFormat },
    },
  ]);
});

test('exports the exact 待剪辑清单 candidate-table schema', async () => {
  const { candidateTableSchema } = await import('./profile-schema.mjs');

  assert.deepEqual(candidateTableSchema, {
    tableName: '待剪辑清单',
    fields: [
      { name: '视频 ID', type: 'text' },
      { name: '原博主 ID', type: 'text' },
      { name: '博主类型', type: 'text' },
      { name: '原始标题', type: 'text' },
      { name: '视频链接', type: 'text', style: { type: 'url' } },
      {
        name: '发布时间',
        type: 'datetime',
        style: { format: chinaDateTimeFormat },
      },
      { name: '时长', type: 'text' },
      {
        name: '播放量',
        type: 'number',
        style: { type: 'plain', precision: 0 },
      },
      { name: '备注快照', type: 'text' },
      {
        name: '建议状态',
        type: 'select',
        multiple: false,
        options: [
          { name: '建议确认剪辑（案件/热点20万+；其他30万+）' },
          { name: '待定（10万+未达确认线）' },
          { name: '已过期（发现超24小时）' },
        ],
      },
      {
        name: '首次发现时间',
        type: 'datetime',
        style: { format: chinaDateTimeFormat },
      },
      {
        name: '最后提醒时间',
        type: 'datetime',
        style: { format: chinaDateTimeFormat },
      },
      {
        name: '确认时间',
        type: 'datetime',
        style: { format: chinaDateTimeFormat },
      },
      { name: '入选依据', type: 'text' },
      { name: '首帧截图', type: 'attachment' },
      { name: '标题翻译', type: 'text' },
      { name: '口播内容摘要', type: 'text' },
      { name: '字幕翻译', type: 'text' },
      { name: '建议搜索标签', type: 'text' },
      { name: '视频标签', type: 'text' },
      {
        name: '播放量显示',
        type: 'formula',
        formula: 'IF(ISBLANK([播放量]), "", IFS([播放量] < 1000, ROUND([播放量], 0) & "", [播放量] < 1000000, ROUND([播放量] / 1000, 1) & "k", [播放量] >= 1000000, ROUND([播放量] / 1000000, 2) & "M"))',
      },
      {
        name: '分析状态',
        type: 'select',
        multiple: false,
        options: [
          { name: '待分析（已入选未处理）' },
          { name: '分析中（后台处理中）' },
          { name: '已完成（全部字段已验证）' },
          { name: '待人工补充（缺封面/媒体/字幕）' },
          { name: '待重试（下载/转写/模型/写回失败）' },
        ],
      },
      {
        name: '字幕来源',
        type: 'select',
        multiple: false,
        options: [
          { name: '原生字幕（TikHub同次响应）' },
          { name: '本机转写（Whisper）' },
          { name: '无可用字幕（待人工）' },
        ],
      },
      { name: '分析说明', type: 'text' },
    ],
  });
});

test('exports every field that read-only checking must validate before monitoring', async () => {
  const { candidateTableSchema, monitorTableRequiredFieldNames } = await import('./profile-schema.mjs');

  assert.deepEqual(monitorTableRequiredFieldNames, [
    '序号',
    '原博主id（自填）',
    '主页链接（自填）',
    '博主类型（自填）',
    '备注（自填）',
    '24h内100k爆款数',
    '24h内300k爆款数',
    '24h内500k爆款数',
    '更新日期',
    '运行状态',
    '失败原因',
    '爆款视频链接',
    '监控状态',
    '监控建议',
    '连续无100k+次数',
    '最新视频发布时间',
  ]);
  assert.equal(candidateTableSchema.fields.length, 24);
});
