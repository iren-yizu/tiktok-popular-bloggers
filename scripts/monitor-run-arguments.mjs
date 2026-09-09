function positiveSequenceValue(option, rawValue) {
  const value = Number(rawValue);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid ${option} value: ${String(rawValue)}`);
  }
  return value;
}

function configPathValue(rawValue) {
  if (!String(rawValue || '').trim()) {
    throw new Error(`Invalid --config value: ${String(rawValue)}`);
  }
  return rawValue;
}

function candidateIdentityValue(rawValue) {
  const value = String(rawValue || '').trim();
  if (!/^(?:id|link):\S+$/i.test(value)) {
    throw new Error(`Invalid --mark-notified value: ${String(rawValue)}`);
  }
  return value;
}

export function parseMonitorRunArguments(argv) {
  const parsed = { seqs: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    if (option === '--seq') {
      parsed.seqs.push(positiveSequenceValue(option, argv[++index]));
    } else if (option === '--seq-start' || option === '--seq-end') {
      const property = option === '--seq-start' ? 'seqStart' : 'seqEnd';
      parsed[property] = positiveSequenceValue(option, argv[++index]);
    } else if (option === '--config') {
      parsed.config = configPathValue(argv[++index]);
    } else if (option === '--resume-cost-protection') {
      parsed.resumeCostProtection = true;
    } else if (option === '--review') {
      parsed.review = true;
    } else if (option === '--mark-notified') {
      parsed.markNotified = candidateIdentityValue(argv[++index]);
    } else {
      throw new Error(`Unknown argument: ${option}`);
    }
  }
  if (parsed.seqStart && parsed.seqEnd && parsed.seqStart > parsed.seqEnd) {
    throw new Error(`--seq-start value ${parsed.seqStart} cannot exceed --seq-end value ${parsed.seqEnd}`);
  }
  if (parsed.review && (parsed.markNotified || parsed.seqs.length > 0 || parsed.seqStart || parsed.seqEnd || parsed.resumeCostProtection)) {
    throw new Error('--review cannot be combined with --mark-notified, sequence filters, or --resume-cost-protection');
  }
  if (parsed.markNotified && (parsed.seqs.length > 0 || parsed.seqStart || parsed.seqEnd || parsed.resumeCostProtection)) {
    throw new Error('--mark-notified cannot be combined with monitoring filters');
  }
  return parsed;
}
