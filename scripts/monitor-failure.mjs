export function failureStatusFromReason(reason) {
  const text = String(reason || '');
  if (/账号不存在/.test(text)) return { runStatus: '账号不存在', monitorStatus: '账号异常' };
  if (/访问受限/.test(text)) return { runStatus: '访问受限', monitorStatus: '账号异常' };
  if (/登录失效|login/i.test(text)) return { runStatus: '登录失效', monitorStatus: null };
  return { runStatus: '待重试', monitorStatus: null };
}
