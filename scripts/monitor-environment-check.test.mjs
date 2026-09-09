import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  candidateTableSchema,
  monitorTableMissingFields,
  monitorTableRequiredFieldNames,
} from './profile-schema.mjs';

const environmentCheck = await import('./monitor-environment-check.mjs').catch(() => ({}));

function mainMonitorFields() {
  const schemaByName = new Map(monitorTableMissingFields.map((field) => [field.name, field]));
  return monitorTableRequiredFieldNames.map((name, index) => ({
    id: `main-${index}`,
    name,
    type: schemaByName.get(name)?.type || 'text',
    ...schemaByName.get(name),
  }));
}

function readyConfig(overrides = {}) {
  return {
    tableId: 'main-table',
    candidateTableId: 'candidate-table-that-must-not-be-read',
    tikhubUnitCost: 0.01,
    maxCostMultiplier: 3,
    ...overrides,
  };
}

test('review environment check verifies the main table and skips an unavailable candidate table', async () => {
  assert.equal(typeof environmentCheck.checkMonitorEnvironment, 'function');
  const accessedTableIds = [];

  const report = await environmentCheck.checkMonitorEnvironment({
    config: readyConfig(),
    review: true,
    readEnvironment: async () => 'TIKHUB_API_KEY=test-key',
    listFields: async (requestedConfig) => {
      accessedTableIds.push(requestedConfig.tableId);
      if (requestedConfig.tableId !== 'main-table') {
        throw new Error(`candidate table should not be read: ${requestedConfig.tableId}`);
      }
      const fields = mainMonitorFields();
      return { fields, byName: new Map(fields.map((field) => [field.name, field])) };
    },
  });

  assert.deepEqual(accessedTableIds, ['main-table']);
  assert.deepEqual(report, {
    ok: true,
    apiTokenConfigured: true,
    missingFields: [],
    schemaErrors: [],
    errorSummary: '',
  });
});

test('review environment check still reports missing TikHub credentials and main-table fields', async () => {
  assert.equal(typeof environmentCheck.checkMonitorEnvironment, 'function');
  const fields = mainMonitorFields().filter((field) => field.name !== '监控建议');

  const report = await environmentCheck.checkMonitorEnvironment({
    config: readyConfig({ candidateTableId: undefined }),
    review: true,
    readEnvironment: async () => '',
    listFields: async () => ({ fields, byName: new Map(fields.map((field) => [field.name, field])) }),
  });

  assert.equal(report.ok, false);
  assert.equal(report.apiTokenConfigured, false);
  assert.deepEqual(report.missingFields, ['监控建议']);
  assert.equal(report.errorSummary, '未配置 TikHub API 密钥');
});

test('daily environment check keeps candidate-table validation enabled', async () => {
  assert.equal(typeof environmentCheck.checkMonitorEnvironment, 'function');
  const accessedTableIds = [];

  const report = await environmentCheck.checkMonitorEnvironment({
    config: readyConfig(),
    review: false,
    readEnvironment: async () => 'TIKHUB_API_KEY=test-key',
    listFields: async (requestedConfig) => {
      accessedTableIds.push(requestedConfig.tableId);
      if (requestedConfig.tableId === 'candidate-table-that-must-not-be-read') {
        throw new Error('candidate table unavailable');
      }
      const fields = mainMonitorFields();
      return { fields, byName: new Map(fields.map((field) => [field.name, field])) };
    },
  });

  assert.deepEqual(accessedTableIds, ['main-table', 'candidate-table-that-must-not-be-read']);
  assert.equal(report.ok, false);
  assert.equal(report.errorSummary, 'candidate table unavailable');
});

test('package exposes a review-only environment check command', async () => {
  const packagePath = path.resolve(process.cwd(), 'package.json');
  const packageJson = JSON.parse(await readFile(packagePath, 'utf8'));

  assert.equal(
    packageJson.scripts['check:review'],
    'node scripts/check-monitor-env.mjs --config config/tikhub-monitor.config.json --review',
  );
});
