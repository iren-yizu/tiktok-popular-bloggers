import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMonitorRunArguments } from './monitor-run-arguments.mjs';

test('parseMonitorRunArguments parses positive sequence filters and config path', () => {
  assert.deepEqual(parseMonitorRunArguments([
    '--seq', '3',
    '--seq', '5',
    '--seq-start', '2',
    '--seq-end', '8',
    '--config', 'config/custom.json',
  ]), {
    seqs: [3, 5],
    seqStart: 2,
    seqEnd: 8,
    config: 'config/custom.json',
  });
});

test('parseMonitorRunArguments accepts explicit cost-protection resumption and notification marking', () => {
  assert.deepEqual(parseMonitorRunArguments(['--resume-cost-protection']), {
    seqs: [],
    resumeCostProtection: true,
  });
  assert.deepEqual(parseMonitorRunArguments(['--mark-notified', 'id:video-1']), {
    seqs: [],
    markNotified: 'id:video-1',
  });
});

test('parseMonitorRunArguments parses a review run with its config path', () => {
  assert.deepEqual(parseMonitorRunArguments([
    '--config', 'config/tikhub-monitor.config.json',
    '--review',
  ]), {
    seqs: [],
    config: 'config/tikhub-monitor.config.json',
    review: true,
  });
});

test('parseMonitorRunArguments rejects review combined with other run modes or sequence filters', () => {
  const incompatibleArguments = [
    ['--review', '--mark-notified', 'id:video-1'],
    ['--review', '--seq', '1'],
    ['--review', '--seq-start', '1'],
    ['--review', '--seq-end', '1'],
    ['--review', '--resume-cost-protection'],
  ];

  for (const argv of incompatibleArguments) {
    assert.throws(
      () => parseMonitorRunArguments(argv),
      /--review cannot be combined with --mark-notified, sequence filters, or --resume-cost-protection/,
    );
  }
});

test('parseMonitorRunArguments rejects notification marking without an identity', () => {
  assert.throws(
    () => parseMonitorRunArguments(['--mark-notified']),
    /Invalid --mark-notified value: undefined/,
  );
});

test('parseMonitorRunArguments rejects missing, zero, negative and non-numeric sequence values', () => {
  for (const option of ['--seq', '--seq-start', '--seq-end']) {
    for (const value of [undefined, '0', '-1', 'abc']) {
      assert.throws(
        () => parseMonitorRunArguments(value === undefined ? [option] : [option, value]),
        new RegExp(`Invalid ${option} value: ${String(value)}`),
      );
    }
  }
});

test('parseMonitorRunArguments rejects an inverted sequence range', () => {
  assert.throws(
    () => parseMonitorRunArguments(['--seq-start', '8', '--seq-end', '2']),
    /--seq-start value 8 cannot exceed --seq-end value 2/,
  );
});

test('parseMonitorRunArguments rejects unknown and removed arguments', () => {
  for (const option of ['--unknown', '--only-needs-run', '--force']) {
    assert.throws(
      () => parseMonitorRunArguments([option]),
      new RegExp(`Unknown argument: ${option}`),
    );
  }
});

test('parseMonitorRunArguments rejects a missing or empty config path', () => {
  for (const value of [undefined, '', '   ']) {
    assert.throws(
      () => parseMonitorRunArguments(value === undefined ? ['--config'] : ['--config', value]),
      new RegExp(`Invalid --config value: ${String(value)}`),
    );
  }
});
