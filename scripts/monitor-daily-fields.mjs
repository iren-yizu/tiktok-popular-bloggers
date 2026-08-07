export function successfulMetricFields(ids, metrics) {
  return {
    [ids.viral50k]: metrics.viral50kCount,
    [ids.viral100k]: metrics.viral100kCount,
  };
}

export function failedMetricFields(ids) {
  return {
    [ids.viral50k]: null,
    [ids.viral100k]: null,
  };
}
