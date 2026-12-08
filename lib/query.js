const fields = new Set(['domain', 'method', 'type', 'status', 'time', 'wait', 'size', 'protocol', 'encoding', 'is']);

function numericPredicate(field, expression) {
  if (field === 'status' && /^[1-5]xx$/i.test(expression)) {
    const group = Number(expression[0]);
    return entry => Math.floor(entry.status / 100) === group;
  }
  const match = expression.match(/^(>=|<=|>|<|=)?(\d+(?:\.\d+)?)(ms|s|b|kb|mb)?$/i);
  if (!match) throw new Error(`Invalid ${field} filter. Try ${field}:${field === 'status' ? '5xx' : '>500'}.`);
  const [, operator = '=', amount, rawUnit = ''] = match, unit = rawUnit.toLowerCase();
  if ((field === 'time' || field === 'wait') && !['', 'ms', 's'].includes(unit) || field === 'size' && !['', 'b', 'kb', 'mb'].includes(unit) || field === 'status' && unit) throw new Error(`Invalid unit for ${field}.`);
  const target = Number(amount) * ({ s: 1000, kb: 1000, mb: 1_000_000 }[unit] ?? 1);
  if (!Number.isFinite(target)) throw new Error(`Invalid ${field} value.`);
  return entry => {
    const value = field === 'time' ? entry.duration : field === 'wait' ? entry.wait : field === 'size' ? entry.transfer : entry.status;
    if (value === null || value === undefined) return false;
    return operator === '>' ? value > target : operator === '>=' ? value >= target : operator === '<' ? value < target : operator === '<=' ? value <= target : value === target;
  };
}

/** Whitespace-separated AND terms. Quotes group a phrase; a leading - negates a term. */
export function compileQuery(input = '') {
  const tokens = input.match(/(?:[^\s"]|"[^"]*")+/g) ?? [];
  if ((input.match(/"/g)?.length ?? 0) % 2) throw new Error('Close the quotation mark in your search.');
  const predicates = tokens.map(raw => {
    const negative = raw.startsWith('-') && raw.length > 1;
    const token = (negative ? raw.slice(1) : raw).replaceAll('"', '');
    const colon = token.indexOf(':'), field = token.slice(0, colon).toLowerCase();
    let predicate;
    if (colon > 0 && fields.has(field)) {
      const value = token.slice(colon + 1);
      if (!value) throw new Error(`Provide a value after ${field}:`);
      if (['status', 'time', 'wait', 'size'].includes(field)) predicate = numericPredicate(field, value);
      else if (field === 'is') {
        const flag = value.toLowerCase();
        if (!['failed', 'success', 'redirect', 'duplicate', 'uncompressed', 'slow'].includes(flag)) throw new Error('Use is:failed, is:success, is:redirect, is:duplicate, is:uncompressed or is:slow.');
        predicate = entry => flag === 'failed' ? entry.failed : flag === 'success' ? entry.status >= 200 && entry.status < 300 : flag === 'redirect' ? Boolean(entry.isRedirect || entry.status >= 300 && entry.status < 400 && entry.status !== 304) : flag === 'duplicate' ? Boolean(entry.duplicate) : flag === 'uncompressed' ? Boolean(entry.uncompressed) : entry.wait !== null && entry.wait >= 600;
      } else if (field === 'encoding') {
        const target = value.toLowerCase();
        predicate = entry => target === 'none' ? !entry.contentEncoding : String(entry.contentEncoding ?? '').toLowerCase().includes(target);
      } else predicate = entry => String(field === 'domain' ? entry.host : entry[field] ?? '').toLowerCase().includes(value.toLowerCase());
    } else predicate = entry => `${entry.url} ${entry.method} ${entry.status}`.toLowerCase().includes(token.toLowerCase());
    return negative ? entry => !predicate(entry) : predicate;
  });
  return entry => predicates.every(test => test(entry));
}
