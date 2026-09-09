import { costConfigurationError } from './monitor-cost-protection.mjs';
import {
  monitorEnvironmentReport,
  safeEnvironmentErrorSummary,
} from './monitor-env-report.mjs';
import {
  candidateTableSchema,
  monitorTableMissingFields,
  monitorTableRequiredFieldNames,
} from './profile-schema.mjs';
import { schemaDefinitionErrors } from './monitor-schema-validation.mjs';
import { envValue } from './tikhub-env.mjs';

export async function checkMonitorEnvironment({
  config,
  review = false,
  readEnvironment,
  listFields,
}) {
  let apiTokenConfigured = false;
  let missingFields = [];
  let schemaErrors = [];
  let errorSummary = costConfigurationError(config);

  try {
    if (!errorSummary) {
      try {
        envValue(await readEnvironment(config.tikhubEnvPath || 'mishi.env'), 'TIKHUB_API_KEY');
        apiTokenConfigured = true;
      } catch {
        apiTokenConfigured = false;
      }
      const { fields, byName } = await listFields(config);
      missingFields = monitorTableRequiredFieldNames.filter((name) => !byName.has(name));
      schemaErrors = schemaDefinitionErrors(fields, monitorTableMissingFields, '主监控表');

      if (!review) {
        if (!config.candidateTableId) {
          errorSummary = 'Missing candidateTableId in monitor config';
        } else {
          const candidateConfig = { ...config, tableId: config.candidateTableId, viewId: undefined };
          const { fields: candidateFields, byName: candidateFieldsByName } = await listFields(candidateConfig);
          missingFields.push(...candidateTableSchema.fields
            .map((field) => field.name)
            .filter((name) => !candidateFieldsByName.has(name))
            .map((name) => `待剪辑清单.${name}`));
          schemaErrors.push(...schemaDefinitionErrors(
            candidateFields,
            candidateTableSchema.fields,
            '待剪辑清单',
          ));
        }
      }
    }
  } catch (error) {
    errorSummary = safeEnvironmentErrorSummary(error);
  }

  return monitorEnvironmentReport({
    apiTokenConfigured,
    missingFields,
    schemaErrors,
    errorSummary,
    tikhubUnitCost: config.tikhubUnitCost,
    maxCostMultiplier: config.maxCostMultiplier,
  });
}
