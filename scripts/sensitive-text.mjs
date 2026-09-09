export function redactSensitiveText(value) {
  return String(value || '')
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/(--(?:base-token|access-token)\s+)[^\s,;]+/gi, '$1[redacted]')
    .replace(/((?:api[_-]?key|access[_-]?token|base[_-]?token|tikhub[_-]?api[_-]?key)\s*[=:]\s*)[^\s,;]+/gi, '$1[redacted]')
    .replace(/([?&](?:api[_-]?key|token|access_token|base_token|sec_user_id)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/(["']sec_user_id["']\s*:\s*["'])[^"']*(["'])/gi, '$1[redacted]$2')
    .replace(/(\bsec_user_id\s*[:=]\s*)[^\s,;&]+/gi, '$1[redacted]');
}
