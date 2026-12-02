import type { Definition, SourceRange } from '../analysis/types';

export interface DefinitionLink {
  id: string; source: string; target: string; kind: 'reference' | 'type' | 'pattern' | 'message';
  sourceHandle?: string; targetHandle?: string; label?: string;
}
export function patternUseHandle(use: { caseId: string; range: SourceRange }) {
  return `pattern:${use.caseId}:${use.range.startLine}:${use.range.startColumn}`;
}
export const isTypeDefinition = (d: Definition) => ['record', 'union', 'measure'].includes(d.kind);

/** References read “used by”. Message edges pair exact sites in an authored model. */
export function definitionGraph(definitions: Definition[], showTypes: boolean, showMessages = true) {
  const visible = definitions.filter(d => showTypes || !isTypeDefinition(d));
  const byId = new Map(visible.map(d => [d.id, d]));
  const links: DefinitionLink[] = [];
  for (const consumer of visible) {
    for (const id of new Set(consumer.references)) {
      const dependency = byId.get(id);
      if (!dependency || id === consumer.id) continue;
      const uses = consumer.activePatternUses?.filter(use => use.definitionId === id);
      if (dependency.activePattern && uses?.length) {
        for (const use of uses) {
          const patternCase = dependency.activePattern.cases.find(c => c.id === use.caseId);
          if (!patternCase) continue;
          links.push({ id: JSON.stringify([id, consumer.id, patternUseHandle(use)]), source: id, target: consumer.id,
            kind: 'pattern', sourceHandle: `case:${use.caseId}`, targetHandle: patternUseHandle(use), label: patternCase.name });
        }
        continue;
      }
      links.push({ id: JSON.stringify([id, consumer.id]), source: id, target: consumer.id,
        kind: isTypeDefinition(dependency) || isTypeDefinition(consumer) ? 'type' : 'reference' });
    }
  }
  if (showMessages) {
    const producers = new Map<string, Set<string>>();
    for (const producer of visible) for (const site of producer.returnsCases ?? []) {
      const key = JSON.stringify([site.typeId, site.name]);
      const ids = producers.get(key) ?? new Set<string>();
      ids.add(producer.id);
      producers.set(key, ids);
    }
    for (const consumer of visible) {
      const cases = new Map((consumer.acceptsCases ?? []).map(site => [JSON.stringify([site.typeId, site.name]), site]));
      for (const [key, site] of cases) for (const producer of producers.get(key) ?? []) {
        if (producer === consumer.id) continue;
        links.push({ id: JSON.stringify(['message', producer, consumer.id, key]), source: producer,
          target: consumer.id, kind: 'message', label: site.name });
      }
    }
  }
  return { definitions: visible, links };
}
