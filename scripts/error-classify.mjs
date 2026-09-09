// A4: 把错误分为 permanent（账号级问题，重跑大概率还是失败，跳过当轮重试）
// 和 transient（网络/服务端/限流，值得重试）。拿不准一律 transient，宁可多试不可漏判。
const PERMANENT_PATTERNS = /status[_ ]?(?:code)?[:= ]*\b(10202|10204|10216|2483)\b|user (?:does )?not exist|private account|account (?:has been )?(?:banned|closed|suspended)|not a valid (?:user|account)|status[_ ]?5\b[^]*参数无效|参数无效/i;

export function classifyError(error) {
  const text = String((error && error.message) || error);
  if (PERMANENT_PATTERNS.test(text)) return 'permanent';
  return 'transient';
}
