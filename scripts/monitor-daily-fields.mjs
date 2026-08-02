export function successfulMetricFields(ids, metrics) {
  return {
    [ids.viral10k]: metrics.viral10kCount,
    [ids.viral30k]: metrics.viral30kCount,
    [ids.viral100k]: metrics.viral100kCount,
  };
}

export function failedMetricFields(ids) {
  return {
    [ids.viral10k]: null,
    [ids.viral30k]: null,
    [ids.viral100k]: null,
  };
}
