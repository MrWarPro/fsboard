import { terminalExpression } from '../analysis/expression';
import { ROP_CONTRACT_VERSION, type Analysis, type WorkspaceFile } from '../analysis/types';
import { definitionGraph } from '../graph/definitionGraph';
import { encodeWorkspace, MAX_LINK_LENGTH, validateWorkspace } from '../workspace/model';

export const fileArgument = {
  type: 'array',
  description: 'Ordered .fs or .fsx source files with simple filenames.',
  minItems: 1,
  maxItems: 12,
  items: { type: 'object', properties: { name: { type: 'string' }, content: { type: 'string' } },
    required: ['name', 'content'], additionalProperties: false },
};
export const noArguments = { type: 'object', properties: {}, additionalProperties: false };
export const filesArguments = { type: 'object', properties: { files: fileArgument }, required: ['files'], additionalProperties: false };
export const scenarioArguments = { type: 'object', properties: { input: { type: 'object' } }, required: ['input'], additionalProperties: false };

export function toolArguments(value: unknown, schema: { properties: object; required?: string[] }) {
  const args = value === undefined ? {} : value;
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Tool arguments must be an object.');
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(schema.properties, key)) throw new Error(`Unexpected tool argument: ${key}.`);
  }
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(args, key)) throw new Error(`Missing tool argument: ${key}.`);
  }
  return args as Record<string, unknown>;
}

export function filesWorkspace(files: unknown) {
  return validateWorkspace({ version: 1, title: 'Local symbolic F# policy', question: 'How does this policy decide?',
    notes: 'Source snapshot from the local FsBoard adapter.', entryPoint: '', files });
}

export function boardLink(files: WorkspaceFile[], boardUrl: string) {
  const url = new URL(boardUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Configure an HTTP(S) FsBoard URL without credentials.');
  }
  url.hash = `board=${encodeWorkspace(filesWorkspace(files))}`;
  if (url.href.length > MAX_LINK_LENGTH) throw new Error('This source is too large for a board URL. Open the .fs files locally instead.');
  return url.href;
}

export function projectForAgent(analysis: Analysis) {
  const graph = definitionGraph(analysis.definitions, true, !analysis.diagnostics.some(d => d.source === 'compiler' && d.severity === 'error'));
  return {
    contract: ROP_CONTRACT_VERSION,
    valid: Boolean(analysis.live),
    violations: analysis.liveViolations ?? [],
    revision: analysis.revision, checker: analysis.checker, diagnostics: analysis.diagnostics,
    definitions: graph.definitions.map(({ id, qualifiedName, kind, range, signature, references, members, private: isPrivate, annotation, body }) =>
      ({ id, qualifiedName, kind, range, signature, references, members, private: isPrivate, annotation,
        expressionKind: terminalExpression(body)?.kind,
        stages: terminalExpression(body)?.stages?.map(stage => ({ kind: stage.kind, targetId: stage.targetId, range: stage.range })),
      })),
    links: graph.links, live: analysis.live ? {
      entryId: analysis.live.entryId, stages: analysis.live.stages,
      inputType: analysis.live.inputType, inputFields: analysis.live.inputFields,
      outcomeType: analysis.live.outcomeType, errorType: analysis.live.errorType,
    } : undefined,
    liveReason: analysis.liveReason,
  };
}

export function toolResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) ?? 'null' }] };
}

export function toolError(error: unknown) {
  const payload = error instanceof Error ? error.message : error;
  return { ...toolResult(payload), isError: true };
}
