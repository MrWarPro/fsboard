import { describe, expect, it } from 'vitest';
import type { Definition } from '../src/analysis/types';
import { definitionGraph } from '../src/graph/definitionGraph';

const def = (id: string, kind: Definition['kind'] = 'function', references: string[] = []): Definition => ({
  id, name: id.split('::').at(-1)!, qualifiedName: id, kind, references,
  range: { fileName: id.split('::')[0], startLine: 1, startColumn: 0, endLine: 2, endColumn: 0 },
});
const fixture = [def('Types.fs::Order', 'record'), def('A.fs::inc'), def('B.fs::inc'),
  def('Flow.fs::run', 'function', ['Types.fs::Order', 'A.fs::inc', 'B.fs::inc', 'A.fs::inc', 'External', 'Flow.fs::run']),
  def('Other.fs::alone')];

describe('connected definition graph', () => {
  it('links active-pattern cases by compiler identity with occurrence-specific handles', () => {
    const classifier = def('Patterns.fs::Patterns.|High|Low|', 'active-pattern');
    const range = { fileName: 'Rules.fs', startLine: 4, startColumn: 6, endLine: 4, endColumn: 10 };
    classifier.activePattern = { partial: false, cases: [{ id: 'case-0', name: 'High', index: 0, range }] };
    const consumer = def('Rules.fs::Rules.review', 'function', [classifier.id]);
    consumer.activePatternUses = [{ definitionId: classifier.id, caseId: 'case-0', range }];
    const graph = definitionGraph([classifier, consumer], false);
    expect(graph.links).toEqual([expect.objectContaining({ source: classifier.id, target: consumer.id,
      kind: 'pattern', sourceHandle: 'case:case-0', targetHandle: 'pattern:case-0:4:6', label: 'High' })]);
  });
  it('draws resolved dependency → consumer across files without inventing pipeline order', () => {
    const graph = definitionGraph(fixture, true);
    expect(graph.links.map(e => [e.source, e.target, e.kind])).toEqual([
      ['Types.fs::Order', 'Flow.fs::run', 'type'], ['A.fs::inc', 'Flow.fs::run', 'reference'],
      ['B.fs::inc', 'Flow.fs::run', 'reference'],
    ]);
    expect(graph.definitions).toHaveLength(5);
  });
  it('hides types and incident edges without shortcuts or dropping isolated values/functions', () => {
    const graph = definitionGraph([...fixture, def('Types.fs::usd', 'measure'),
      def('Types.fs::State', 'union', ['Types.fs::Order']), def('Main.fs::constant', 'value')], false);
    expect(graph.definitions.map(d => d.id)).toEqual(['A.fs::inc', 'B.fs::inc', 'Flow.fs::run', 'Other.fs::alone', 'Main.fs::constant']);
    expect(graph.links.map(e => [e.source, e.target])).toEqual([
      ['A.fs::inc', 'Flow.fs::run'], ['B.fs::inc', 'Flow.fs::run'],
    ]);
  });
});
