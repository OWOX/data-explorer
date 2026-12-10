import { NO_AGGREGATION } from '../../model/aggregation';
import type { Field } from '../../model/types';
import { chartFields } from '../fields';
import { timeSeries } from './timeSeries';
import { AUTO } from '../../format/formats';
import { tickText } from '../compact';

test('a plain measure reads short from 10,000 and rounded below', () => {
  expect(tickText(10240, 'INTEGER', AUTO)).toBe('10.2K');
  expect(tickText(5124.456, 'FLOAT', AUTO)).toBe('5,124.46');
  expect(tickText(0, 'INTEGER', AUTO)).toBe('0');
});

test('a money measure keeps its unit on the axis', () => {
  const usd = { kind: 'money', currency: 'USD' } as const;
  expect(tickText(10240, 'FLOAT', usd)).toMatch(/10\.2K/);
  expect(tickText(10240, 'FLOAT', usd)).toMatch(/\$|US/);
  expect(tickText(5124.456, 'FLOAT', usd)).toMatch(/5,124\.46/);
  expect(tickText(5124.456, 'FLOAT', usd)).toMatch(/\$|US/);
});

test('a percent axis keeps the precision the format shows', () => {
  expect(tickText(0.0347 / 3, 'FLOAT', { kind: 'percent' })).toBe('1.16%');
  expect(tickText(0.004, 'FLOAT', { kind: 'percent' })).toBe('0.4%');
});

describe('Stack by', () => {
  const f = (name: string, category: Field['category'], extra: Partial<Field> = {}): Field => ({ name, alias: null, type: category === 'number' ? 'FLOAT' : category === 'date' ? 'DATE' : 'STRING', category, description: null, isPrimaryKey: false, ...extra });
  const schema = [f('day', 'date'), f('channel', 'string'), f('amount', 'number'), f('total', 'number', { isCalculated: true, calculatedLevel: 'metric', rollupAggregations: ['SUM'] }), f('roas', 'number', { isCalculated: true, calculatedLevel: 'metric', rollupAggregations: [] })];
  const cf = (agg = NO_AGGREGATION) => chartFields(schema, schema.map((x) => x.name), agg, 'M', ['']);
  const stackOf = (measure: string, agg = NO_AGGREGATION) => timeSeries.resolve({ kind: 'timeSeries', date: 'day', measure, stack: 'channel' } as never, cf(agg))?.stack?.name ?? null;
  it('keeps a saved stack while the measure adds up', () => {
    expect(stackOf('amount')).toBe('channel');
    expect(stackOf('total')).toBe('channel');
  });
  it('drops it for a measure whose values do not add up: stacked segments would show a wrong total', () => {
    expect(stackOf('roas')).toBeNull();
    expect(stackOf('amount', { aggregations: [{ column: 'amount', function: 'AVG' }], dateTrunc: [] })).toBeNull();
  });
});
