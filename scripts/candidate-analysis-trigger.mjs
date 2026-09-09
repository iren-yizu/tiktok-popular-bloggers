import { candidateAnalysisBatchRecords } from './candidate-analysis-batch.mjs';
import { candidateAnalysisJob } from './candidate-analysis-launcher.mjs';


export function analysisBatchForRun({
  command, review, markNotified, candidateChanges, createdRecordIds,
  baseToken, tableId, batchId,
}) {
  if (command !== 'daily-monitor-complete' || review || markNotified) return null;
  const records = candidateAnalysisBatchRecords(candidateChanges, createdRecordIds);
  if (records.length === 0) return null;
  return candidateAnalysisJob({ batchId, baseToken, tableId, records });
}
