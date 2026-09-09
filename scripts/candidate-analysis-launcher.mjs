import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

const BATCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RECORD_ID = /^rec[A-Za-z0-9]+$/;
const TABLE_ID = /^tbl[A-Za-z0-9]+$/;
const BASE_TOKEN = /^[A-Za-z0-9]{4,128}$/;
const RECORD_FIELDS = new Set(['recordId', 'title', 'coverUrl', 'mediaUrl', 'nativeCaptionText', 'rawTags', 'videoTags']);
const OPTIONAL_TEXT = ['title', 'coverUrl', 'mediaUrl', 'nativeCaptionText'];
const DEFAULT_PYTHON = 'C:\\Users\\yizu\\AppData\\Local\\Programs\\Python\\Python311\\python.exe';
const MAX_RECORDS = 500;
const MAX_JOB_BYTES = 1024 * 1024;
const MAX_TEXT_LENGTH = 200_000;

function requirePlainObject(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(`${label} 必须是普通对象`);
  }
}

function validatedRecord(source, index) {
  requirePlainObject(source, `records[${index}]`);
  if ([...Object.keys(source)].some((name) => !RECORD_FIELDS.has(name))) throw new Error(`records[${index}] 包含未知字段`);
  if (!RECORD_ID.test(source.recordId)) throw new Error(`records[${index}] recordId 无效`);
  if (!Array.isArray(source.rawTags) || source.rawTags.some((tag) => typeof tag !== 'string')) throw new Error(`records[${index}] rawTags 无效`);
  if (source.rawTags.length > 500 || source.rawTags.some((tag) => tag.length > 1_000)) throw new Error(`records[${index}] rawTags 超限`);
  if (typeof source.videoTags !== 'string') throw new Error(`records[${index}] videoTags 无效`);
  if (OPTIONAL_TEXT.some((name) => source[name] !== undefined && source[name] !== null && typeof source[name] !== 'string')) throw new Error(`records[${index}] 文本字段无效`);
  if (OPTIONAL_TEXT.some((name) => typeof source[name] === 'string' && source[name].length > MAX_TEXT_LENGTH) || source.videoTags.length > MAX_TEXT_LENGTH) throw new Error(`records[${index}] 文本字段超限`);
  return { ...source, rawTags: [...source.rawTags] };
}

export function candidateAnalysisJob(source) {
  requirePlainObject(source, 'job');
  const jobFields = ['batchId', 'baseToken', 'tableId', 'records'];
  if (Object.keys(source).length !== jobFields.length || jobFields.some((name) => !(name in source))) throw new Error('job 字段结构无效');
  if (!BATCH_ID.test(source.batchId)) throw new Error('batchId 必须是 canonical lowercase UUID');
  if (typeof source.baseToken !== 'string' || !BASE_TOKEN.test(source.baseToken)) throw new Error('baseToken 必须是4-128位ASCII字母或数字');
  if (!TABLE_ID.test(source.tableId)) throw new Error('tableId 格式无效');
  if (!Array.isArray(source.records) || source.records.length === 0 || source.records.length > MAX_RECORDS) throw new Error('records 必须是1-500条数组');
  const records = source.records.map(validatedRecord);
  if (new Set(records.map(({ recordId }) => recordId)).size !== records.length) throw new Error('records 包含重复 recordId');
  return { batchId: source.batchId, baseToken: source.baseToken, tableId: source.tableId, records };
}

function completed(child) {
  return new Promise((resolve, reject) => child.once('close', (code) => {
    if (code === 0) resolve();
    else reject(new Error(`enqueue helper 退出码 ${code}`));
  }).once('error', reject));
}

export async function launchCandidateAnalysis({
  profileRoot, job, projectRoot = path.resolve('.'), pythonExecutable = DEFAULT_PYTHON,
  spawnProcess = spawn,
}) {
  const validatedJob = candidateAnalysisJob(job);
  if (!path.isAbsolute(profileRoot) || !path.isAbsolute(projectRoot) || !path.isAbsolute(pythonExecutable)) throw new Error('launcher 路径必须是绝对路径');
  const fixedProfileRoot = await realpath(profileRoot);
  const fixedProjectRoot = await realpath(projectRoot);
  const encoded = JSON.stringify(validatedJob);
  if (Buffer.byteLength(encoded, 'utf8') > MAX_JOB_BYTES) throw new Error('job JSON 超过1MiB');
  const helper = path.join(fixedProjectRoot, 'automation', 'enqueue_candidate_analysis.py');
  const child = spawnProcess(pythonExecutable, [helper, '--profile-root', fixedProfileRoot, '--project-root', fixedProjectRoot], {
    cwd: fixedProjectRoot, windowsHide: true, shell: false, stdio: ['pipe', 'ignore', 'ignore'],
  });
  child.stdin.end(encoded, 'utf8');
  await completed(child);
  return path.join(fixedProfileRoot, 'state', 'candidate-analysis', 'queue', `${validatedJob.batchId}.json`);
}
