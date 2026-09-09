import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { candidateAnalysisJob, launchCandidateAnalysis } from './candidate-analysis-launcher.mjs';

const batchId = '11111111-1111-4111-8111-111111111111';
const record = { recordId: 'recA1', rawTags: ['news'], videoTags: '#news' };

test('candidateAnalysisJob validates and copies the complete allowlist', () => {
  const job = candidateAnalysisJob({ batchId, baseToken: 'basetoken', tableId: 'tblA1', records: [record] });
  assert.deepEqual(job.records, [record]);
  assert.notEqual(job.records, [record]);
  assert.throws(() => candidateAnalysisJob({ batchId: '../bad', baseToken: 'token123', tableId: 'tblA1', records: [record] }), /batch/i);
  assert.throws(() => candidateAnalysisJob({ batchId, baseToken: 'token123', tableId: 'tblA1', records: [{ ...record, recordId: '../recA' }] }), /record/i);
  assert.throws(() => candidateAnalysisJob({ batchId, baseToken: 'token123', tableId: 'tblA1', records: [record], extra: true }), /job.*字段/i);
  assert.throws(() => candidateAnalysisJob({ batchId, baseToken: 'x&whoami', tableId: 'tblA1', records: [record] }), /baseToken/i);
});

test('launch writes an atomic queue job and spawns a hidden detached dispatcher without business data in argv', async () => {
  const profileRoot = await mkdtemp(path.join(os.tmpdir(), 'candidate-profile-'));
  const projectRoot = path.resolve('.');
  const calls = [];
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  let stdin = '';
  child.stdin.on('data', (chunk) => { stdin += chunk; });
  const spawnProcess = (...args) => {
    calls.push(args);
    queueMicrotask(() => child.emit('close', 0));
    return child;
  };
  const job = candidateAnalysisJob({ batchId, baseToken: 'secrettoken', tableId: 'tblA1', records: [{ ...record, title: 'private title', mediaUrl: 'https://private/video' }] });
  const jobPath = await launchCandidateAnalysis({
    profileRoot, job, projectRoot,
    pythonExecutable: 'C:\\Python311\\python.exe', spawnProcess,
  });
  const [command, args, options] = calls[0];
  assert.equal(command, 'C:\\Python311\\python.exe');
  assert.deepEqual(args, [path.join(projectRoot, 'automation', 'enqueue_candidate_analysis.py'), '--profile-root', path.resolve(profileRoot), '--project-root', projectRoot]);
  assert.deepEqual(options, { cwd: projectRoot, windowsHide: true, shell: false, stdio: ['pipe', 'ignore', 'ignore'] });
  assert.equal(JSON.parse(stdin).baseToken, 'secrettoken');
  assert.equal(jobPath, path.join(profileRoot, 'state', 'candidate-analysis', 'queue', `${batchId}.json`));
  assert.doesNotMatch(JSON.stringify([command, args, options]), /secrettoken|private title|private\/video/);
});

test('spawn failure leaves the queued job and does not unref', async () => {
  const profileRoot = await mkdtemp(path.join(os.tmpdir(), 'candidate-profile-'));
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  const spawnProcess = () => {
    queueMicrotask(() => child.emit('error', new Error('spawn failed')));
    return child;
  };
  const job = candidateAnalysisJob({ batchId, baseToken: 'token', tableId: 'tblA1', records: [record] });
  await assert.rejects(
    launchCandidateAnalysis({ profileRoot, job, pythonExecutable: 'C:\\Python311\\python.exe', spawnProcess }),
    /spawn failed/,
  );
  await assert.rejects(readFile(path.join(profileRoot, 'state', 'candidate-analysis', 'queue', `${batchId}.json`)), /ENOENT/);
});

test('launch surfaces the trusted enqueue helper rejection', async () => {
  const profileRoot = await mkdtemp(path.join(os.tmpdir(), 'candidate-profile-'));
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  const spawnProcess = () => {
    queueMicrotask(() => child.emit('close', 1));
    return child;
  };
  const job = candidateAnalysisJob({ batchId, baseToken: 'token', tableId: 'tblA1', records: [record] });
  await assert.rejects(
    launchCandidateAnalysis({ profileRoot, job, pythonExecutable: 'C:\\Python311\\python.exe', spawnProcess }),
    /enqueue helper.*1/,
  );
});
