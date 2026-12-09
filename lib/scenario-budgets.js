import { DEFAULT_CONFIG, evaluateBudgets, normalizeConfig } from './config.js';
import { compileQuery } from './query.js';
import { percentile } from './stats.js';

export function evaluateScenarioBudgets(entries, input) {
  if (!Array.isArray(input) || input.length === 0 || input.length > 32) {
    throw new Error('Scenario budgets must be a JSON array of 1 to 32 scenarios.');
  }

  const names = new Set();
  return input.flatMap((scenario, index) => {
    const field = 'Scenario ' + (index + 1);
    if (!scenario || typeof scenario !== 'object' || Array.isArray(scenario)) {
      throw new Error(field + ' must be an object.');
    }
    for (const key of Object.keys(scenario)) {
      if (!['name', 'query', 'minRequests', 'budgets'].includes(key)) {
        throw new Error(field + ' has an unknown field: ' + key);
      }
    }

    const name = typeof scenario.name === 'string' ? scenario.name.trim() : '';
    if (!name || name.length > 80 || /[\x00-\x1f\x7f-\x9f]/.test(name) || names.has(name)) {
      throw new Error(field + ' needs a unique name of up to 80 characters without control characters.');
    }
    names.add(name);

    if (typeof scenario.query !== 'string' || !scenario.query.trim() || scenario.query.length > 256) {
      throw new Error(field + ' needs a nonempty query of up to 256 characters.');
    }
    const minimum = scenario.minRequests === undefined ? 1 : scenario.minRequests;
    if (!Number.isSafeInteger(minimum) || minimum < 1) {
      throw new Error(field + ' minRequests must be a positive integer.');
    }

    const { budgets = {} } = scenario;
    let match, limits;
    try {
      if (!budgets || typeof budgets !== 'object' || Array.isArray(budgets)) {
        throw new Error('budgets must be an object.');
      }
      const disabled = Object.fromEntries(Object.keys(DEFAULT_CONFIG.budgets).map(key => [key, null]));
      limits = normalizeConfig({ budgets: { ...disabled, ...budgets } }).budgets;
      match = compileQuery(scenario.query);
    } catch (error) {
      throw new Error(field + ': ' + error.message, { cause: error });
    }

    const matching = entries.filter(match);
    const count = matching.length;
    const coverage = {
      key: 'minRequests', label: name + ' · Minimum matching requests', scope: name,
      actual: count, limit: minimum, unit: 'count', status: count >= minimum ? 'pass' : 'fail',
    };
    if (coverage.status === 'fail') return [coverage];

    const summary = {
      count,
      p95: limits.p95Ms === null ? 0 : percentile(matching.map(entry => entry.duration).sort((a, b) => a - b), 0.95),
      totalTransfer: matching.reduce((sum, entry) => sum + (entry.transfer ?? 0), 0),
      unknownTransfer: matching.some(entry => entry.transfer === null),
      failed: matching.filter(entry => entry.failed).length,
    };
    return [coverage, ...evaluateBudgets(summary, limits).map(result => ({
      ...result, scope: name, label: name + ' · ' + result.label,
    }))];
  });
}
