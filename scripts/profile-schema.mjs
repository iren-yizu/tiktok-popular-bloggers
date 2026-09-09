import {
  CANDIDATE_STATUS_LABELS,
  MONITORING_ADVICE_LABELS,
  MONITORING_STATUS_LABELS,
  RUN_STATUS_LABELS,
} from './monitor-option-labels.mjs';

const chinaDateTime = {
  type: 'datetime',
  style: { format: 'yyyy-MM-dd HH:mm' },
};

export const monitorTableRequiredFieldNames = [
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
];

export const monitorTableMissingFields = [
  {
    name: '24h内500k爆款数',
    type: 'number',
    style: { type: 'plain', precision: 0 },
  },
  {
    name: '运行状态',
    type: 'select',
    multiple: false,
    options: Object.values(RUN_STATUS_LABELS).map((name) => ({ name })),
  },
  {
    name: '监控状态',
    type: 'select',
    multiple: false,
    options: Object.values(MONITORING_STATUS_LABELS).map((name) => ({ name })),
  },
  {
    name: '监控建议',
    type: 'select',
    multiple: false,
    options: Object.values(MONITORING_ADVICE_LABELS).map((name) => ({ name })),
  },
  {
    name: '连续无100k+次数',
    type: 'number',
    style: { type: 'plain', precision: 0 },
  },
  { name: '最新视频发布时间', ...chinaDateTime },
];

export const candidateTableSchema = {
  tableName: '待剪辑清单',
  fields: [
    { name: '视频 ID', type: 'text' },
    { name: '原博主 ID', type: 'text' },
    { name: '博主类型', type: 'text' },
    { name: '原始标题', type: 'text' },
    { name: '视频链接', type: 'text', style: { type: 'url' } },
    { name: '发布时间', ...chinaDateTime },
    { name: '时长', type: 'text' },
    { name: '播放量', type: 'number', style: { type: 'plain', precision: 0 } },
    { name: '备注快照', type: 'text' },
    {
      name: '建议状态',
      type: 'select',
      multiple: false,
      options: Object.values(CANDIDATE_STATUS_LABELS).map((name) => ({ name })),
    },
    { name: '首次发现时间', ...chinaDateTime },
    { name: '最后提醒时间', ...chinaDateTime },
    { name: '确认时间', ...chinaDateTime },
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
};
