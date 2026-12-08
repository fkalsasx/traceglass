export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function percentile(sortedValues, rank) {
  if (!sortedValues.length) return 0;
  const idx = Math.max(0, Math.min(sortedValues.length - 1, Math.ceil(sortedValues.length * rank) - 1));
  return sortedValues[idx];
}
