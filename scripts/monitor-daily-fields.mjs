export function successfulMetricFields(ids, metrics, updatedDateTime) {
  return {
    [ids.viral50k]: metrics.viral50kCount,
    [ids.viral100k]: metrics.viral100kCount,
    [ids.viral300k]: metrics.viral300kCount,
    [ids.viral1m]: metrics.viral1mCount,
    [ids.updatedDate]: updatedDateTime,
  };
}
