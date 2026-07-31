import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [
  sourceAccountId,
  originalAccountIdInput,
  profileUrl = '',
  followerCount = '',
  updateFrequency = '',
] = process.argv.slice(2);

if (!sourceAccountId || !originalAccountIdInput) {
  throw new Error('usage: node scripts/write-lark-update-json.mjs <source-id> <original-id|NOT_FOUND|DUPLICATE|RETRY> [profile-url] [followers] [frequency]');
}

const outputPath = path.join(process.cwd(), 'tmp', `lark-update-${sourceAccountId}.json`);
const notFoundText = '\u627e\u4e0d\u5230';
const duplicateText = '\u91cd\u590d';
const retryText = '\u5f85\u91cd\u8bd5';
const frequencyByCode = {
  DAILY_MULTI: '\u6bcf\u65e5\u591a\u66f4',
  DAILY_ONCE: '\u6bcf\u65e5\u4e00\u66f4',
  EVERY_FEW_DAYS: '\u591a\u65e5\u4e00\u66f4',
  STOPPED: '\u57fa\u672c\u505c\u66f4',
};
const originalAccountId = {
  NOT_FOUND: notFoundText,
  DUPLICATE: duplicateText,
  RETRY: retryText,
}[originalAccountIdInput] || originalAccountIdInput;
const today = process.env.LARK_RUN_DATE || new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());
const payload = {
  fldqspQDoW: `${today} 00:00:00`,
  fldrvsbQvR: originalAccountId,
};

if (originalAccountId === notFoundText || originalAccountId === duplicateText || originalAccountId === retryText) {
  payload.fldcIPWQF2 = null;
  payload.fldpgq6a1G = null;
  payload.fldIRtXD5D = null;
} else {
  payload.fldcIPWQF2 = profileUrl;
  payload.fldpgq6a1G = followerCount;
  payload.fldIRtXD5D = updateFrequency ? [frequencyByCode[updateFrequency] || updateFrequency] : null;
}

await mkdir(path.dirname(outputPath), { recursive: true });
const asciiJson = JSON.stringify(payload, null, 2).replace(/[^\x00-\x7F]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
await writeFile(outputPath, asciiJson);
console.log(outputPath);
