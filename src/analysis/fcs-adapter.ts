import type {
  ActivePatternUse, BlockContractReport, BoardAnnotation, BranchOutcome, ContractRuleResult,
  Definition, Diagnostic, ExpressionView, FlowStage, MatchArm, SocketProjection, SourceApplication,
  SourceArgument, SourceRange, UnionCaseSite, WorkspaceFile,
} from './types';

/**
 * Experimental bridge for @fable-org/fable-standalone 3.7.2 (Fable 5.21.0).
 * The public interface makes check results opaque. This adapter reads the pinned
 * structured FCS source AST/name resolutions; it never parses AST debug strings,
 * compiles target JavaScript, or executes user code. Upgrade with the compiler
 * integration fixtures, not independently. See README.md in this directory.
 */
export const EXPECTED_COMPILER_VERSION = '5.21.0';

export interface FableWriter {
  Write(str: string): unknown;
  AddSourceMapping(mapping: unknown): void;
  MakeImportPath(path: string): string;
  Dispose(): void;
}
export interface FableCompileResult {
  FableErrors?: FcsError[];
}
export interface FcsManager {
  Version: string;
  CreateChecker(references: string[], reader: (path: string) => Uint8Array, options: string[]): unknown;
  ClearCache(checker: unknown): void;
  ParseAndCheckFileInProject(checker: unknown, fileName: string, project: string,
    names: string[], sources: string[], options: string[]): unknown;
  GetErrors(result: unknown): FcsError[];
  GetToolTipText(result: unknown, line: number, column: number, lineText: string): string[];
  CompileToTargetAst?(fableLibrary: string, result: unknown, fileName: string, typedArrays: boolean, language: string): FableCompileResult;
  PrintTargetAst?(fableResult: FableCompileResult, writer: FableWriter): unknown;
}
export interface FcsError {
  FileName: string; StartLine: number; StartColumn: number; EndLine: number; EndColumn: number;
  Message: string; IsWarning: boolean;
}
type Obj = Record<string, unknown>;
interface Union { tag: number; fields: unknown[]; cases(): string[] }
interface PackedRange { code1: bigint; code2: bigint }
interface ResolvedActivePattern {
  key: string; partial: boolean; caseIndex: number;
  cases: { name: string; index: number; packedRange: PackedRange }[];
}
interface Resolution {
  range: SourceRange; key?: string; occurrence: string; name?: string;
  assembly?: string; entity?: string; isFunction: boolean;
  activePattern?: ResolvedActivePattern;
  caseName?: string;
}
interface FileContext {
  file: WorkspaceFile; lines: string[]; result: unknown; manager: FcsManager;
  resolutions: Resolution[]; diagnostics: Diagnostic[];
  activePatternUses: ActivePatternUse[];
}
interface PendingDefinition { definition: Definition; context: FileContext; symbolKey?: string; expression?: unknown; parameterKeys?: Set<string> }

function object(value: unknown): Obj | undefined {
  return value !== null && typeof value === 'object' ? value as Obj : undefined;
}
function union(value: unknown): Union | undefined {
  const x = object(value);
  return x && typeof x.tag === 'number' && Array.isArray(x.fields) && typeof x.cases === 'function'
    ? value as Union : undefined;
}
function kind(value: unknown): string { const x = union(value); return x?.cases()[x.tag] ?? ''; }
function fields(value: unknown): unknown[] { return union(value)?.fields ?? []; }
function list(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const x = object(value);
  return x && Symbol.iterator in x ? Array.from(value as Iterable<unknown>) : [];
}
function packed(value: unknown): value is PackedRange {
  const x = object(value);
  return typeof x?.code1 === 'bigint' && typeof x?.code2 === 'bigint';
}

/** FCS range bit layout in the pinned runtime, checked against compiler diagnostics. */
export function decodeRange(value: unknown, fileName: string): SourceRange | undefined {
  if (!packed(value)) return undefined;
  const startLine = Number(value.code2 & 2147483647n);
  return { fileName, startLine, startColumn: Number((value.code1 >> 20n) & 4194303n),
    endLine: startLine + Number((value.code2 >> 31n) & 134217727n),
    endColumn: Number((value.code1 >> 42n) & 4194303n) };
}
function mergeRanges(a: SourceRange, b: SourceRange): SourceRange {
  const first = a.startLine < b.startLine || (a.startLine === b.startLine && a.startColumn <= b.startColumn) ? a : b;
  const last = a.endLine > b.endLine || (a.endLine === b.endLine && a.endColumn >= b.endColumn) ? a : b;
  return { ...first, endLine: last.endLine, endColumn: last.endColumn };
}
function rangeOf(value: unknown, file: string, depth = 0): SourceRange | undefined {
  if (depth > 100) return undefined;
  const direct = decodeRange(value, file) ?? decodeRange(object(value)?.range, file);
  if (direct) return direct;
  const node = union(value);
  if (node) {
    const directRanges = node.fields.map(v => decodeRange(v, file)).filter((r): r is SourceRange => !!r);
    if (directRanges.length) return directRanges.at(-1);
    if (kind(value) === 'PreXmlDoc') return undefined;
  }
  const children = node?.fields ?? list(value);
  const ranges = children.map(v => rangeOf(v, file, depth + 1)).filter((r): r is SourceRange => !!r);
  return ranges.reduce<SourceRange | undefined>((a, b) => a ? mergeRanges(a, b) : b, undefined);
}
export function sourceAt(file: WorkspaceFile, range: SourceRange): string {
  const lines = file.content.split(/\r?\n/);
  if (range.startLine < 1 || range.endLine > lines.length || range.endLine < range.startLine) return '';
  const selected = lines.slice(range.startLine - 1, range.endLine);
  if (selected.length === 1) return selected[0].slice(range.startColumn, range.endColumn);
  selected[0] = selected[0].slice(range.startColumn);
  selected[selected.length - 1] = selected[selected.length - 1].slice(0, range.endColumn);
  return selected.join('\n');
}
function sameRange(a: SourceRange, b: SourceRange): boolean {
  return a.fileName === b.fileName && a.startLine === b.startLine && a.startColumn === b.startColumn
    && a.endLine === b.endLine && a.endColumn === b.endColumn;
}
function contains(outer: SourceRange, inner: SourceRange): boolean {
  return outer.fileName === inner.fileName
    && (inner.startLine > outer.startLine || (inner.startLine === outer.startLine && inner.startColumn >= outer.startColumn))
    && (inner.endLine < outer.endLine || (inner.endLine === outer.endLine && inner.endColumn <= outer.endColumn));
}
function identifier(value: unknown): { name: string; packedRange: unknown } | undefined {
  const x = object(value);
  return typeof x?.text === 'string' ? { name: x.text, packedRange: x.range } : undefined;
}
function longIdentifiers(value: unknown): unknown[] { return kind(value) === 'SynLongIdent' ? list(fields(value)[0]) : []; }
function bindingName(pattern: unknown): unknown {
  const p = fields(pattern);
  if (kind(pattern) === 'Named') return fields(p[0])[0];
  if (kind(pattern) === 'LongIdent') return longIdentifiers(p[0]).at(-1);
  if (kind(pattern) === 'Typed' || kind(pattern) === 'Paren') return bindingName(p[0]);
  return undefined;
}
function functionType(value: unknown, depth = 0): boolean {
  if (depth > 30) return false;
  const f = fields(value);
  switch (kind(value)) {
    case 'TType_fun': return true;
    case 'TType_forall': return functionType(f[1], depth + 1);
    case 'TType_var': return functionType(object(f[0])?.typar_solution, depth + 1);
    default: return false;
  }
}
function declarationKey(category: string, range: unknown): string | undefined {
  // FCS can assign fresh stamps when checking each file. Its declaration ranges
  // include the interned source-file identity and remain stable across those checks.
  return packed(range) ? `${category}:${range.code1}:${range.code2}` : undefined;
}
function entityKey(reference: unknown): string | undefined {
  return declarationKey('type', object(object(reference)?.binding)?.entity_range);
}
function resolvedActivePattern(item: unknown): ResolvedActivePattern | undefined {
  const f = fields(item);
  const reference = kind(item) === 'ActivePatternCase' && kind(f[0]) === 'APElemRef' ? fields(f[0]) : undefined;
  const info = reference?.[0] ?? (kind(item) === 'ActivePatternResult' ? f[0] : undefined);
  if (kind(info) !== 'APInfo') return undefined;
  const metadata = fields(info);
  const key = declarationKey('value', metadata[2]);
  const caseIndex = reference?.[2] ?? f[2];
  const rawCases = list(metadata[1]);
  if (!key || typeof metadata[0] !== 'boolean' || typeof caseIndex !== 'number' || !Number.isInteger(caseIndex)
    || !rawCases.length || caseIndex < 0 || caseIndex >= rawCases.length) return undefined;
  // APInfo's declaration range is shared by declaration results and cross-file
  // APElemRef uses. FCS stamps change between file checks; case spelling is not identity.
  if (reference && declarationKey('value', object(object(reference[1])?.binding)?.val_range) !== key) return undefined;
  const cases = rawCases.flatMap((value, index) => {
    const pair = list(value);
    return typeof pair[0] === 'string' && packed(pair[1]) ? [{ name: pair[0], index, packedRange: pair[1] }] : [];
  });
  return cases.length === rawCases.length ? { key, partial: !metadata[0], caseIndex, cases } : undefined;
}
function symbolInfo(item: unknown): Omit<Resolution, 'range' | 'occurrence'> {
  const f = fields(item);
  const activePattern = resolvedActivePattern(item);
  if (activePattern) return { key: activePattern.key, activePattern, isFunction: false };
  if (kind(item) === 'Value') {
    const ref = object(f[0]); const binding = object(ref?.binding);
    const entityRef = object(object(ref?.nlr)?.EnclosingEntity);
    const external = fields(entityRef?.nlr);
    return { key: declarationKey('value', binding?.val_range),
      name: typeof binding?.val_logical_name === 'string' ? binding.val_logical_name : undefined,
      assembly: typeof object(external[0])?.name === 'string' ? object(external[0])?.name as string : undefined,
      entity: Array.isArray(external[1]) ? external[1].join('.') : undefined,
      isFunction: functionType(binding?.val_type) };
  }
  if (kind(item) === 'Types') {
    const types = list(f[1]);
    return { key: types.length === 1 && kind(types[0]) === 'TType_app' ? entityKey(fields(types[0])[0]) : undefined,
      isFunction: false };
  }
  if (kind(item) === 'UnionCase' || kind(item) === 'RecdField') {
    const [entity, name] = fields(fields(f[0])[1]);
    const external = fields(object(entity)?.nlr);
    return { key: entityKey(entity), isFunction: false,
      assembly: typeof object(external[0])?.name === 'string' ? object(external[0])?.name as string : undefined,
      entity: Array.isArray(external[1]) ? external[1].join('.') : undefined,
      caseName: kind(item) === 'UnionCase' && typeof name === 'string' ? name : undefined };
  }
  return { isFunction: false };
}
function readResolutions(result: unknown, fileName: string): Resolution[] {
  const check = object(object(result)?.checkFileResultsOpt);
  const scope = object(check?.scopeOptX);
  const captured = object(scope?.sResolutions)?.capturedNameResolutions;
  if (!Array.isArray(captured)) return [];
  return captured.flatMap(value => {
    const e = object(value); const range = decodeRange(e?.m, fileName);
    return range ? [{ range, occurrence: kind(e?.io), ...symbolInfo(e?.i) }] : [];
  });
}
function atRange(context: FileContext, range: SourceRange, occurrence?: string): Resolution | undefined {
  return context.resolutions.find(r => sameRange(r.range, range) && (!occurrence || r.occurrence === occurrence));
}
function tooltip(context: FileContext, range: SourceRange): string | undefined {
  try {
    return context.manager.GetToolTipText(context.result, range.endLine, range.endColumn,
      context.lines[range.endLine - 1] ?? '')[0]?.replace(/\s+/g, ' ').trim();
  } catch { return undefined; }
}
function subset(context: FileContext, range: SourceRange, message: string, code = 'FSBOARD_UNSUPPORTED'): void {
  context.diagnostics.push({ source: 'subset', severity: 'info', code, message, range,
    help: 'The source is retained. This projection does not establish purity or runtime behavior.' });
}

function walkSyntax(value: unknown, visitor: (node: Union) => void, depth = 0): void {
  if (depth > 150) throw new Error('Syntax nesting exceeds the bounded projection limit.');
  const node = union(value);
  if (node) {
    if (kind(node) === 'PreXmlDoc') return;
    visitor(node);
    node.fields.forEach(v => walkSyntax(v, visitor, depth + 1));
  } else list(value).forEach(v => walkSyntax(v, visitor, depth + 1));
}
const SIMPLE_EXPRESSIONS = new Set(['Paren', 'Typed', 'Const', 'Ident', 'LongIdent', 'App', 'TypeApp',
  'Tuple', 'Record', 'IfThenElse', 'Lambda', 'LetOrUse', 'Match', 'ArrayOrList', 'ArrayOrListComputed', 'DotGet', 'Null', 'IndexRange']);
function unsupportedExpressions(expression: unknown): string[] {
  const kinds = new Set<string>();
  const listSeparators = new Set<unknown>();
  walkSyntax(expression, node => {
    const name = kind(node);
    if (name === 'ArrayOrListComputed') listElements(node, listSeparators);
    if (node.cases().includes('Match') && node.cases().includes('App') && !SIMPLE_EXPRESSIONS.has(name)
      && !listSeparators.has(node)) kinds.add(name);
    if (name === 'LetOrUse' && node.fields[1] === true) kinds.add('use binding');
    if (name === 'SynBinding' && node.fields[3] === true) kinds.add('mutable binding');
  });
  return [...kinds];
}
function unwrap(expression: unknown): unknown {
  return kind(expression) === 'Paren' || kind(expression) === 'Typed' ? unwrap(fields(expression)[0]) : expression;
}
function listElements(expression: unknown, separators?: Set<unknown>): unknown[] | undefined {
  const expr = unwrap(expression);
  const f = fields(expr);
  if (f[0] !== false) return undefined;
  if (kind(expr) === 'ArrayOrList') return list(f[1]);
  if (kind(expr) !== 'ArrayOrListComputed') return undefined;
  function elements(node: unknown): unknown[] {
    if (kind(node) !== 'Sequential') return [node];
    separators?.add(node);
    return [...elements(fields(node)[2]), ...elements(fields(node)[3])];
  }
  return elements(f[1]);
}

function expressionResolution(value: unknown, context: FileContext): Resolution | undefined {
  const atom = unwrap(value);
  const range = rangeOf(atom, context.file.name);
  const last = kind(atom) === 'LongIdent' ? longIdentifiers(fields(atom)[1]).at(-1) : undefined;
  const part = decodeRange(identifier(last)?.packedRange, context.file.name);
  return (range && atRange(context, range, 'Use')) || (part && atRange(context, part, 'Use'));
}

function unionConstruction(value: unknown, context: FileContext, targets: Map<string, string>) {
  const expr = unwrap(value);
  const atom = kind(expr) === 'App' && fields(expr)[1] === false ? unwrap(fields(expr)[2]) : expr;
  if (!['Ident', 'LongIdent'].includes(kind(atom))) return undefined;
  const resolved = expressionResolution(atom, context);
  const range = rangeOf(atom, context.file.name);
  const typeId = resolved?.key && targets.get(resolved.key);
  if (!typeId || !resolved?.caseName || !range) return undefined;
  return { site: { typeId, name: resolved.caseName, range }, payload: atom === expr ? undefined : fields(expr)[3] };
}

function returnedCase(value: unknown, context: FileContext, targets: Map<string, string>): UnionCaseSite | undefined {
  const source = unionConstruction(value, context, targets)?.site;
  if (source) return source;
  const atom = functionHead(value);
  const resolved = expressionResolution(atom, context);
  const range = rangeOf(atom, context.file.name);
  if (range && resolved?.assembly === 'FSharp.Core' && resolved.entity === 'Microsoft.FSharp.Core.Result`2'
    && resolved.caseName) return { name: resolved.caseName, typeId: resolved.entity, range };
}

function annotationAt(context: FileContext, range: SourceRange): BoardAnnotation & { contract?: Definition['contract'] } {
  const annotation: BoardAnnotation & { contract?: Definition['contract'] } = { notes: [] };
  const from = range.startLine - 2;
  for (let i = from; i >= Math.max(0, from - 7); i--) {
    const doc = context.lines[i]?.trim().match(/^\/\/\/\s*(.*)$/);
    if (!doc) break;
    const match = doc[1].match(/^@board\s+(title|note|effect|code|message|outcome|why|samples|featured)(?:\s+(.+))?$/);
    if (!match) continue;
    const [, key, text] = match;
    if (key === 'message' || key === 'outcome') annotation.contract = key;
    else if (key === 'samples' && !text) annotation.samples = true;
    else if (key === 'featured' && text && /^\d+(?:\s*,\s*\d+){0,5}$/.test(text)) {
      annotation.featuredSamples = [...new Set(text.split(',').map(value => Number(value) - 1))].filter(index => index >= 0 && index < 50);
    }
    else if (text && key === 'title') annotation.title = text.slice(0, 100);
    else if (text && (key === 'note' || key === 'effect' || key === 'code' || key === 'why')) {
      annotation.notes.unshift({ kind: key, text: text.slice(0, 240),
        range: { fileName: context.file.name, startLine: i + 1, startColumn: 0, endLine: i + 1, endColumn: context.lines[i].length } });
    }
  }
  return annotation;
}

function branchOutcome(value: unknown, context: FileContext, targets: Map<string, string>, definitions: Map<string, Definition>): BranchOutcome | undefined {
  const constructed = unionConstruction(value, context, targets);
  if (!constructed) {
    const resolution = expressionResolution(functionHead(value), context);
    const range = rangeOf(functionHead(value), context.file.name);
    if (range && resolution?.caseName === 'Error' && resolution.entity === 'Microsoft.FSharp.Core.Result`2'
      && resolution.assembly === 'FSharp.Core') {
      const arg = fields(unwrap(value))[3];
      return { case: { name: 'Error', typeId: resolution.entity, range }, tone: 'rejected',
        detail: arg && rangeOf(arg, context.file.name) ? sourceArgument(arg, context, targets) : undefined };
    }
    return undefined;
  }
  const { site, payload } = constructed;
  if (definitions.get(site.typeId)?.contract !== 'outcome') return undefined;
  if (site.name === 'Ignored' && payload === undefined) return { case: site, tone: 'ignored' };
  if (site.name === 'Rejected' && payload !== undefined) {
    return { case: site, tone: 'rejected', detail: sourceArgument(payload, context, targets) };
  }
  if (site.name !== 'Applied' || kind(unwrap(payload)) !== 'Tuple') return undefined;
  const tuple = list(fields(unwrap(payload))[1]);
  const items = tuple.length === 2 ? listElements(tuple[1]) : undefined;
  const events = items?.map(item => unionConstruction(item, context, targets)?.site);
  const state = unwrap(tuple[0]);
  const head = kind(state) === 'Tuple' ? list(fields(state)[1])[0] : state;
  const next = unionConstruction(head, context, targets);
  return { case: site, tone: 'applied', detail: tuple.length === 2 ? sourceArgument(tuple[0], context, targets) : undefined,
    stateCase: next?.payload === undefined ? next?.site : undefined,
    events: events?.every((item): item is UnionCaseSite => !!item && definitions.get(item.typeId)?.contract === 'message') ? events : undefined };
}
function operatorParts(expression: unknown, context: FileContext): { name: string; left: unknown; right: unknown } | undefined {
  const outer = unwrap(expression); const f = fields(outer);
  if (kind(outer) !== 'App' || kind(f[2]) !== 'App') return undefined;
  const inner = fields(f[2]);
  if (inner[1] !== true) return undefined;
  const opRange = rangeOf(inner[2], context.file.name);
  const resolved = opRange ? atRange(context, opRange, 'Use') : undefined;
  if (resolved?.assembly !== 'FSharp.Core' || resolved.entity !== 'Microsoft.FSharp.Core.Operators') return undefined;
  if (resolved.name !== 'op_PipeRight' && resolved.name !== 'op_ComposeRight') return undefined;
  return { name: resolved.name, left: inner[3], right: f[3] };
}
function flowLeaves(expression: unknown, operator: string, context: FileContext): unknown[] {
  const op = operatorParts(expression, context);
  return op?.name === operator ? [...flowLeaves(op.left, operator, context), ...flowLeaves(op.right, operator, context)] : [expression];
}
function functionHead(expression: unknown): unknown {
  const e = unwrap(expression);
  return kind(e) === 'App' ? functionHead(fields(e)[2]) : e;
}
function sourceArgument(value: unknown, context: FileContext, targets: Map<string, string>, parameterKeys?: Set<string>): SourceArgument {
  const range = rangeOf(value, context.file.name)!;
  const atom = unwrap(value); const atomRange = rangeOf(atom, context.file.name);
  const resolved = ['Ident', 'LongIdent'].includes(kind(atom)) && atomRange ? atRange(context, atomRange, 'Use') : undefined;
  return { text: sourceAt(context.file, range), range, targetId: resolved?.key ? targets.get(resolved.key) : undefined,
    ...(resolved?.key && parameterKeys?.has(resolved.key) ? { inputParameter: true } : {}),
    isFunction: resolved?.isFunction || kind(atom) === 'Lambda' || undefined };
}
function applicationView(value: unknown, context: FileContext, targets: Map<string, string>, parameterKeys?: Set<string>): SourceApplication | undefined {
  let current = unwrap(value); const args: unknown[] = [];
  while (kind(current) === 'App') {
    const f = fields(current);
    if (f[1] === true) return undefined; // Infix expressions remain source; never invent argument slots.
    args.unshift(f[3]); current = unwrap(f[2]);
  }
  if (!args.length || !['Ident', 'LongIdent'].includes(kind(current))) return undefined;
  const resolved = expressionResolution(current, context);
  const name = resolved?.name;
  const collection = resolved?.assembly === 'FSharp.Core' && resolved.entity === 'Microsoft.FSharp.Collections.ListModule'
    && (name === 'map' || name === 'choose' || name === 'groupBy' || name === 'fold' || name === 'exists') ? name : undefined;
  return { callee: sourceArgument(current, context, targets), arguments: args.map(arg => sourceArgument(arg, context, targets, parameterKeys)), collection };
}
function guardPipeView(expression: unknown, context: FileContext, targets: Map<string, string>): MatchArm['guardPipe'] {
  const atom = unwrap(expression);
  const [,, head, argument] = fields(atom);
  const resolved = kind(atom) === 'App' ? expressionResolution(unwrap(head), context) : undefined;
  const negated = resolved?.assembly === 'FSharp.Core' && resolved.entity === 'Microsoft.FSharp.Core.Operators'
    && resolved.name === 'not';
  const pipe = operatorParts(negated ? argument : expression, context);
  if (pipe?.name !== 'op_PipeRight' || !['Ident', 'LongIdent', 'DotGet'].includes(kind(unwrap(pipe.left)))) return undefined;
  const predicate = ['Ident', 'LongIdent'].includes(kind(unwrap(pipe.right)))
    ? { callee: sourceArgument(pipe.right, context, targets), arguments: [] }
    : applicationView(pipe.right, context, targets);
  if (!predicate?.callee.targetId || !predicate.callee.isFunction || predicate.arguments.length > 2) return undefined;
  const input = sourceArgument(pipe.left, context, targets);
  const compact = [input, predicate.callee, ...predicate.arguments].every(part => part.text.length <= 32 && !part.text.includes('\n'));
  return compact ? { input, predicate, negated: negated || undefined } : undefined;
}
function stage(expression: unknown, context: FileContext, targets: Map<string, string>, parameterKeys?: Set<string>): FlowStage {
  const range = rangeOf(expression, context.file.name)!;
  const headRange = rangeOf(functionHead(expression), context.file.name);
  const resolved = headRange ? atRange(context, headRange, 'Use') : undefined;
  const result = resolved?.assembly === 'FSharp.Core' && resolved.entity === 'Microsoft.FSharp.Core.ResultModule';
  const isOkWrapper = resolved?.assembly === 'FSharp.Core' && resolved.entity === 'Microsoft.FSharp.Core.Result`2' && resolved.caseName === 'Ok';
  const inputParameter = resolved?.key && parameterKeys?.has(resolved.key) && ['Ident', 'LongIdent'].includes(kind(unwrap(expression)));
  return { application: applicationView(expression, context, targets, parameterKeys), label: sourceAt(context.file, range), range, targetId: resolved?.key ? targets.get(resolved.key) : undefined,
    ...(inputParameter ? { inputParameter: true } : {}),
    ...(isOkWrapper ? { isOkWrapper: true } : {}),
    kind: result && resolved?.name === 'map' ? 'result-map' : result && resolved?.name === 'bind' ? 'result-bind' : 'application' };
}
function expressionView(expression: unknown, context: FileContext, targets: Map<string, string>, definitions: Map<string, Definition>, depth = 0, maxMatchDepth = 1, parameterKeys?: Set<string>): ExpressionView {
  const range = rangeOf(expression, context.file.name);
  if (!range) throw new Error('The pinned source AST expression has no readable range.');
  const text = sourceAt(context.file, range);
  const unsupported = unsupportedExpressions(expression);
  if (unsupported.length) {
    subset(context, range, `Not yet visualized: ${unsupported.join(', ')}. Open the source to inspect this expression.`);
    return { kind: 'unsupported', text, range };
  }
  const operator = operatorParts(expression, context);
  if (operator) return { kind: operator.name === 'op_PipeRight' ? 'pipeline' : 'composition', text, range,
    stages: flowLeaves(expression, operator.name, context).map(e => stage(e, context, targets, parameterKeys)) };
  const expr = unwrap(expression);
  if (kind(expr) === 'LetOrUse' && depth < (maxMatchDepth > 1 ? 8 : 3)) {
    const [recursive, use, , , bindings, continuation] = fields(expr);
    const single = list(bindings);
    const binding = fields(single[0]);
    const name = identifier(bindingName(binding[7]))?.name;
    if (!recursive && !use && single.length === 1 && name && continuation) {
      return { kind: 'expression', text, range, binding: { name,
        value: expressionView(binding[9], context, targets, definitions, depth, maxMatchDepth, parameterKeys),
        continuation: expressionView(continuation, context, targets, definitions, depth, maxMatchDepth, parameterKeys) } };
    }
  }
  if (kind(expr) === 'Match') {
    if (depth > maxMatchDepth) return { kind: 'expression', text, range };
    const subject = fields(expr)[1];
    const subjectRange = rangeOf(subject, context.file.name)!;
    const pipeline = operatorParts(subject, context)?.name === 'op_PipeRight'
      ? expressionView(subject, context, targets, definitions, depth + 1, maxMatchDepth, parameterKeys) : undefined;
    const subjectApp = !pipeline ? applicationView(subject, context, targets, parameterKeys) : undefined;
    return { kind: 'match', text, range, subject: { text: sourceAt(context.file, subjectRange), range: subjectRange, pipeline, ...(subjectApp ? { application: subjectApp } : {}) }, arms: list(fields(expr)[2]).map(clause => {
      const c = fields(clause); const patternRange = rangeOf(c[0], context.file.name)!;
      const guardRange = rangeOf(c[1], context.file.name); const bodyRange = rangeOf(c[2], context.file.name)!;
      const activePatternUses = context.activePatternUses.filter(use => contains(patternRange, use.range));
      const rc = returnedCase(c[2], context, targets);
      const innerExpr = rc?.typeId === 'Microsoft.FSharp.Core.Result`2' && kind(unwrap(c[2])) === 'App' ? fields(unwrap(c[2]))[3] : undefined;
      const innerRc = innerExpr ? returnedCase(innerExpr, context, targets) : undefined;
      return { pattern: sourceAt(context.file, patternRange), guard: guardRange ? sourceAt(context.file, guardRange) : undefined,
        guardPipe: guardRange ? guardPipeView(c[1], context, targets) : undefined,
        body: sourceAt(context.file, bodyRange), bodyView: expressionView(c[2], context, targets, definitions, depth + 1, maxMatchDepth, parameterKeys),
        returnCase: rc, ...(innerRc ? { innerReturnCase: innerRc } : {}), patternRange, guardRange, range: rangeOf(clause, context.file.name)!,
        ...(activePatternUses.length ? { activePatternUses } : {}) };
    }) };
  }
  if (kind(expr) === 'App' && fields(expr)[1] === false && depth < maxMatchDepth + 1) {
    const head = functionHead(expr);
    const resolved = expressionResolution(head, context);
    if (resolved?.assembly === 'FSharp.Core' && resolved.entity === 'Microsoft.FSharp.Core.Result`2' && resolved.caseName === 'Ok') {
      return {
        kind: 'expression', text, range, application: applicationView(expression, context, targets, parameterKeys),
        wrappedOk: expressionView(fields(expr)[3], context, targets, definitions, depth + 1, maxMatchDepth, parameterKeys),
        outcome: branchOutcome(expression, context, targets, definitions),
      };
    }
  }
  return { kind: 'expression', text, range, application: applicationView(expression, context, targets, parameterKeys),
    outcome: branchOutcome(expression, context, targets, definitions) };
}

function acceptedMessageCases(p: PendingDefinition, targets: Map<string, string>, definitions: Map<string, Definition>): UnionCaseSite[] {
  const match = unwrap(p.expression);
  if (kind(match) !== 'Match' || !p.parameterKeys?.size) return [];
  const subject = unwrap(fields(match)[1]);
  const tuple = kind(subject) === 'Tuple';
  const subjects = tuple ? list(fields(subject)[1]) : [subject];
  const parameters = subjects.map(expr => {
    const atom = unwrap(expr);
    const key = kind(atom) === 'Ident' ? expressionResolution(atom, p.context)?.key : undefined;
    return !!key && p.parameterKeys!.has(key);
  });
  return list(fields(match)[2]).flatMap(clause => {
    let pattern = fields(clause)[0];
    if (kind(pattern) === 'Paren') pattern = fields(pattern)[0];
    const parts = tuple && kind(pattern) === 'Tuple' ? list(fields(pattern)[1]) : [pattern];
    if (parts.length !== subjects.length) return [];
    return parts.flatMap((part, index) => {
      if (kind(part) === 'Paren') part = fields(part)[0];
      if (!parameters[index] || kind(part) !== 'LongIdent') return [];
      const identifiers = longIdentifiers(fields(part)[0]);
      const first = decodeRange(identifier(identifiers[0])?.packedRange, p.context.file.name);
      const last = decodeRange(identifier(identifiers.at(-1))?.packedRange, p.context.file.name);
      const range = first && last ? mergeRanges(first, last) : undefined;
      const resolved = (range && atRange(p.context, range, 'Pattern')) || (last && atRange(p.context, last, 'Pattern'));
      const typeId = resolved && resolved.key && targets.get(resolved.key);
      return typeId && resolved && resolved.caseName && range && definitions.get(typeId)?.contract === 'message'
        ? [{ typeId, name: resolved.caseName, range }]
        : [];
    });
  });
}

function returnedMessageCases(expression: unknown, context: FileContext, targets: Map<string, string>, definitions: Map<string, Definition>, depth = 0): UnionCaseSite[] {
  if (depth > 4) return [];
  const expr = unwrap(expression);
  if (kind(expr) === 'Match') {
    return list(fields(expr)[2]).flatMap(clause => returnedMessageCases(fields(clause)[2], context, targets, definitions, depth + 1));
  }
  if (kind(expr) === 'LetOrUse' && !fields(expr)[1]) return returnedMessageCases(fields(expr)[5], context, targets, definitions, depth + 1);
  const direct = unionConstruction(expr, context, targets)?.site;
  if (direct && definitions.get(direct.typeId)?.contract === 'message') return [direct];
  return branchOutcome(expr, context, targets, definitions)?.events ?? [];
}

function collectDefinitions(context: FileContext): PendingDefinition[] {
  const tree = object(object(context.result)?.parseFileResultsOpt)?.input;
  if (kind(tree) !== 'ImplFile' || kind(fields(tree)[0]) !== 'ParsedImplFileInput') {
    throw new Error('Unsupported FCS source AST schema. Compiler integration needs revalidation.');
  }
  const definitions: PendingDefinition[] = [];
  const ids = new Map<string, number>();
  let privateScope = false;
  const create = (nameValue: unknown, prefix: string[], defKind: Definition['kind'], range: SourceRange,
    extras: Partial<Definition> = {}, expression?: unknown): Definition => {
    const idInfo = identifier(nameValue); const name = idInfo?.name ?? `Source at line ${range.startLine}`;
    const nameRange = idInfo ? decodeRange(idInfo.packedRange, context.file.name) : undefined;
    const resolved = nameRange ? atRange(context, nameRange, 'Binding') : undefined;
    const qualifiedName = [...prefix, name].filter(Boolean).join('.');
    const base = `${context.file.name}::${qualifiedName}`; const count = ids.get(base) ?? 0; ids.set(base, count + 1);
    const { contract, ...annotation } = annotationAt(context, nameRange ?? range);
    const definition: Definition = { id: count ? `${base}#${count}` : base, name, qualifiedName, kind: defKind,
      range, references: [], signature: nameRange ? tooltip(context, nameRange) : undefined,
      ...(annotation.title || annotation.samples || annotation.notes.length ? { annotation } : {}),
      ...(defKind === 'union' && contract ? { contract } : {}), ...(privateScope ? { private: true } : {}), ...extras };
    definitions.push({ definition, context, symbolKey: resolved?.key, expression });
    return definition;
  };
  const unsupported = (value: unknown, prefix: string[], reason: string, nameValue?: unknown, fullRange?: SourceRange): void => {
    const range = fullRange ?? rangeOf(value, context.file.name);
    if (!range) return;
    create(nameValue, prefix, 'unsupported', range,
      { body: { kind: 'unsupported', text: sourceAt(context.file, range), range } });
    subset(context, range, `Not yet visualized: ${reason}. Its source remains available.`);
  };
  const typeDefinition = (value: unknown, prefix: string[]): void => {
    const t = fields(value); const info = fields(t[0]); const name = list(info[3]).at(-1);
    const range = rangeOf(value, context.file.name)!;
    const repr = fields(t[1])[0]; const rf = fields(repr);
    if (kind(t[1]) === 'Simple' && (kind(repr) === 'Record' || kind(repr) === 'Union')) {
      const record = kind(repr) === 'Record';
      const members = list(rf[1]).map(member => {
        const mf = fields(member);
        if (record) {
          const typeRange = rangeOf(mf[3], context.file.name);
          if (mf[4] === true) {
            subset(context, rangeOf(member, context.file.name) ?? range,
              `Mutable record field ${identifier(mf[2])?.name ?? 'field'} is outside the immutable domain subset. The field contract is shown; mutation behavior is not visualized.`,
              'FSBOARD_MUTABLE_FIELD');
          }
          return { name: identifier(mf[2])?.name ?? 'field', type: typeRange ? sourceAt(context.file, typeRange) : 'unknown' };
        }
        const caseName = identifier(fields(mf[1])[0])?.name ?? 'case';
        const payloadTypes = kind(mf[2]) === 'Fields' ? list(fields(mf[2])[0]).map(field => fields(field)[3]) : [];
        const typeRanges = payloadTypes.map(type => rangeOf(type, context.file.name));
        let payload = payloadTypes[0];
        while (kind(payload) === 'Paren') payload = fields(payload)[0];
        const tuplePayload = payloadTypes.length > 1 || kind(payload) === 'Tuple';
        return { name: caseName, type: typeRanges.filter((r): r is SourceRange => !!r).map(r => sourceAt(context.file, r)).join(' * '),
          ...(tuplePayload ? { tuplePayload } : {}) };
      });
      const definition = create(name, prefix, record ? 'record' : 'union', range, {
        members, private: privateScope || kind(info[6]) === 'Private' || undefined,
        privateRepresentation: kind(rf[0]) === 'Private' || undefined,
      });
      // Nominal declaration identity does not distinguish closed generic instances.
      if (info[1] && definition.contract === 'message') delete definition.contract;
      if (list(t[2]).length) subset(context, range, 'Additional type members are retained in source but are not projected.');
      return;
    }
    const measure = list(info[0]).some(attributeList => list(object(attributeList)?.Attributes).some(attr =>
      longIdentifiers(object(attr)?.TypeName).some(id => identifier(id)?.name === 'Measure')));
    if (kind(t[1]) === 'Simple' && kind(repr) === 'None' && measure) { create(name, prefix, 'measure', range); return; }
    unsupported(value, prefix, `type representation ${kind(repr) || kind(t[1])}`, name);
  };
  const declarations = (values: unknown, prefix: string[]): void => {
    for (const value of list(values)) {
      const f = fields(value);
      switch (kind(value)) {
        case 'Types': list(f[0]).forEach(t => typeDefinition(t, prefix)); break;
        case 'Let':
          for (const binding of list(f[1])) {
            const b = fields(binding); const nameValue = bindingName(b[7]);
            const idInfo = identifier(nameValue); const nameRange = idInfo ? decodeRange(idInfo.packedRange, context.file.name) : undefined;
            const expressionRange = rangeOf(b[9], context.file.name); const headRange = rangeOf(b[7], context.file.name);
            const start = rangeOf(object(b[12])?.LeadingKeyword, context.file.name) ?? headRange;
            const fullRange = start && expressionRange ? mergeRanges(start, expressionRange) : undefined;
            const resolved = nameRange ? atRange(context, nameRange, 'Binding') : undefined;
            // Constructor returns inside the body are also captured as Binding.
            // Only declaration case ranges inside this binding head identify its AP.
            const activePattern = headRange && resolved?.key ? context.resolutions.find(r => r.occurrence === 'Binding'
              && contains(headRange, r.range) && r.activePattern?.key === resolved.key)?.activePattern : undefined;
            if (!expressionRange || !headRange || !nameValue || b[3] === true || (idInfo?.name.includes('|') && !activePattern)) {
              unsupported(binding, prefix, b[3] === true ? 'mutable binding' : 'binding pattern', nameValue, fullRange); continue;
            }
            const range = fullRange ?? mergeRanges(headRange, expressionRange);
            const head = unwrapPat(b[7]);
            const headAccess = kind(head) === 'LongIdent' ? fields(head)[4] : fields(head)[2];
            const isPrivate = privateScope || kind(b[0]) === 'Private' || kind(headAccess) === 'Private' || undefined;
            if (activePattern) {
              const definition = create(nameValue, prefix, 'active-pattern', range, { private: isPrivate }, b[9]);
              definition.activePattern = { partial: activePattern.partial, cases: activePattern.cases.map(c => ({
                id: `${definition.id}::case:${c.index}`, name: c.name, index: c.index,
                range: decodeRange(c.packedRange, context.file.name)!,
              })) };
              continue;
            }
            const isFunction = resolved?.isFunction || (kind(b[7]) === 'LongIdent' && list(fields(fields(b[7])[3])[0]).length > 0);
            const params = kind(b[7]) === 'LongIdent' ? list(fields(fields(b[7])[3])[0]) : [];
            const pat = unwrapPat(params[0]);
            const input = params.length === 1 && kind(pat) === 'Typed' ? explicitTypeText(fields(pat)[1], context.file) : '';
            const output = kind(b[8]) === 'SynBindingReturnInfo' ? explicitTypeText(fields(b[8])[0], context.file) : '';
            create(nameValue, prefix, isFunction ? 'function' : 'value', range, {
              private: isPrivate,
              explicitSignature: input && output ? { input, output, parameter: identifier(bindingName(pat))?.name } : undefined,
            }, b[9]);
            if (isFunction && kind(b[7]) === 'LongIdent') {
              const keys = params.flatMap(param => {
                const token = identifier(bindingName(param));
                const paramRange = decodeRange(token?.packedRange, context.file.name);
                const key = paramRange && atRange(context, paramRange, 'Binding')?.key;
                return key ? [key] : [];
              });
              definitions.at(-1)!.parameterKeys = new Set(keys);
            }
          }
          break;
        case 'NestedModule': {
          const names = list(fields(f[0])[3]).map(id => identifier(id)?.name ?? '');
          const enclosingScope = privateScope;
          privateScope ||= kind(fields(f[0])[6]) === 'Private';
          declarations(f[2], [...prefix, ...names]);
          privateScope = enclosingScope;
          break;
        }
        case 'Open': break; // FCS resolves opens; no domain behavior to draw.
        case 'HashDirective': {
          const name = fields(f[0])[0]; const range = rangeOf(value, context.file.name);
          if (!range) break;
          create(undefined, prefix, 'unsupported', range,
            { body: { kind: 'unsupported', text: sourceAt(context.file, range), range } });
          const reference = name === 'r' || name === 'load' || name === 'I';
          context.diagnostics.push({ source: 'subset', severity: reference ? 'warning' : 'info',
            code: reference ? 'FSBOARD_REFERENCE_NOT_LOADED' : 'FSBOARD_DIRECTIVE', range,
            message: reference ? `#${name} does not load additional files or references in this workspace.` : `#${name} is retained in source and has no board representation.`,
            help: reference ? 'Add relevant source files explicitly and order them before their consumers. Only the compiler reference assemblies bundled with fsboard are available; no package, URL or local path is fetched.' : undefined });
          break;
        }
        default: unsupported(value, prefix, kind(value) || 'declaration');
      }
    }
  };
  for (const mod of list(fields(fields(tree)[0])[4])) {
    if (kind(mod) !== 'SynModuleOrNamespace') throw new Error('Unsupported FCS module AST schema.');
    const m = fields(mod); const names = list(m[0]).map(id => identifier(id)?.name ?? '');
    declarations(m[3], names);
  }
  return definitions;
}

export function projectSourceTrees(manager: FcsManager, inputs: { file: WorkspaceFile; result: unknown }[]): {
  definitions: Definition[]; diagnostics: Diagnostic[];
} {
  if (manager.Version !== EXPECTED_COMPILER_VERSION) throw new Error('Compiler version changed; the source AST adapter needs revalidation.');
  const contexts = inputs.map(({ file, result }): FileContext => ({ file, result, manager,
    lines: file.content.split(/\r?\n/), resolutions: readResolutions(result, file.name), diagnostics: [], activePatternUses: [] }));
  const pending = contexts.flatMap(collectDefinitions);
  const targets = new Map<string, string>();
  for (const p of pending) if (p.symbolKey) targets.set(p.symbolKey, p.definition.id);
  const definitions = new Map(pending.map(p => [p.definition.id, p.definition]));
  for (const context of contexts) {
    for (const resolution of context.resolutions) {
      if (resolution.occurrence !== 'Pattern' || !resolution.activePattern) continue;
      const targetId = targets.get(resolution.activePattern.key);
      const targetCase = targetId ? definitions.get(targetId)?.activePattern?.cases[resolution.activePattern.caseIndex] : undefined;
      if (targetId && targetCase) {
        const use = { definitionId: targetId, caseId: targetCase.id, range: resolution.range };
        if (!context.activePatternUses.some(existing => existing.caseId === use.caseId && sameRange(existing.range, use.range))) context.activePatternUses.push(use);
      } else {
        subset(context, resolution.range, 'This active pattern is defined outside the projected source definitions. Its pattern remains visible in source; no case link is inferred.', 'FSBOARD_EXTERNAL_ACTIVE_PATTERN');
      }
    }
  }
  for (const p of pending) {
    p.definition.references = [...new Set(p.context.resolutions.filter(r => r.occurrence !== 'Binding'
      && r.key && contains(p.definition.range, r.range)).map(r => targets.get(r.key!))
      .filter((id): id is string => !!id && id !== p.definition.id))];
    const activePatternUses = p.context.activePatternUses.filter(use => contains(p.definition.range, use.range));
    if (activePatternUses.length) p.definition.activePatternUses = activePatternUses;
    if (p.expression) {
      p.definition.body = expressionView(p.expression, p.context, targets, definitions, 0, p.definition.name === 'decide' ? 6 : 1, p.parameterKeys);
      if (p.definition.name === 'decide' && p.definition.body.kind === 'expression') {
        p.definition.body.returnCase = returnedCase(p.expression, p.context, targets);
      }
      if (p.definition.body.kind === 'unsupported') continue;
      const accepts = acceptedMessageCases(p, targets, definitions);
      const returns = returnedMessageCases(p.expression, p.context, targets, definitions);
      if (accepts.length) p.definition.acceptsCases = accepts;
      if (returns.length) p.definition.returnsCases = returns;
    }
  }
  return { definitions: pending.map(p => p.definition), diagnostics: contexts.flatMap(c => c.diagnostics) };
}

export function compilerDiagnostics(manager: FcsManager, result: unknown): Diagnostic[] {
  const internal = object(object(result)?.checkProjectResults)?.diagnostics;
  return manager.GetErrors(result).map((error, index) => {
    const diagnostic = Array.isArray(internal) ? object(internal[index]) : undefined;
    const code = typeof diagnostic?.errorNum === 'number' ? `FS${String(diagnostic.errorNum).padStart(4, '0')}` : 'FCS';
    const incompleteMessage = code === 'FS0025' && error.Message.trim().startsWith('internal error:');
    const unreachableMessage = code === 'FS0026' && error.Message.trim().startsWith('internal error:');
    return { source: 'compiler', severity: error.IsWarning ? 'warning' : 'error', code,
      message: incompleteMessage ? 'The F# compiler reports an incomplete match.'
        : unreachableMessage ? 'The F# compiler reports an unreachable pattern rule.' : error.Message,
      range: { fileName: error.FileName, startLine: error.StartLine, startColumn: error.StartColumn,
        endLine: error.EndLine, endColumn: error.EndColumn },
      help: code === 'FS0039' ? 'This name could be misspelled or defined in a file/reference outside this selected workspace. Check included files and their order.'
        : code === 'FS0025' ? `F# reports incomplete pattern matching. Inspect all patterns and guards; no missing-case list is inferred.${incompleteMessage ? ` Original compiler message: ${error.Message}` : ''}`
        : code === 'FS0026' ? `F# reports that this pattern rule will never be matched. Inspect the pattern order and surrounding match.${unreachableMessage ? ` Original compiler message: ${error.Message}` : ''}` : undefined };
  });
}

const EXTERNAL_EFFECT = /^(?:global\.)?(?:System\.(?:Console|IO|Net|Random|Diagnostics|Reflection|Environment|Threading|Runtime\.InteropServices)|Microsoft\.FSharp\.Reflection)(?:\.|$)/;
const FABLE_INTEROP = /^(?:global\.)?Fable\.Core(?:\.|$)/;
const FORBIDDEN_SYNTAX = new Map<string, string>([
  ['While', 'while loop'],
  ['For', 'for loop'],
  ['ForEach', 'for..in loop'],
  ['TryWith', 'try/with side-effect handler'],
  ['TryFinally', 'try/finally block'],
  ['ComputationExpr', 'async/task/computation expression'],
  ['ObjExpr', 'OOP object expression'],
  ['Set', 'imperative mutation (<-)'],
  ['DotSet', 'property mutation (<-)'],
  ['LongIdentSet', 'mutable identifier assignment (<-)'],
  ['New', 'object instantiation (new)'],
]);

function unwrapPat(pat: unknown): unknown {
  return kind(pat) === 'Paren' ? unwrapPat(fields(pat)[0]) : pat;
}

function explicitTypeText(synType: unknown, file: WorkspaceFile): string {
  const r = rangeOf(synType, file.name);
  return r ? sourceAt(file, r).replace(/\s+/g, ' ').trim() : '';
}

function parseMemberPayload(raw: string): { name: string; payloadType?: string } {
  const idx = raw.indexOf(' of ');
  if (idx === -1) return { name: raw.trim() };
  return { name: raw.slice(0, idx).trim(), payloadType: raw.slice(idx + 4).trim() };
}

function resolveSocketType(
  rawType: string,
  definitions: Definition[],
  role: 'input' | 'output',
): { kind: SocketProjection['inputKind'] | SocketProjection['outputKind']; fields?: { name: string; type: string }[]; cases?: { name: string; payloadType?: string }[] } {
  const clean = rawType.replace(/^.*\./, '').trim();
  if (role === 'output') {
    if (/^Result\s*</i.test(clean) || /^Result\s+/i.test(clean)) {
      return { kind: 'result', cases: [{ name: 'Ok', payloadType: 'value' }, { name: 'Error', payloadType: 'error' }] };
    }
    if (/^Option\s*</i.test(clean) || /\boption$/i.test(clean)) {
      return { kind: 'option', cases: [{ name: 'Some', payloadType: 'value' }, { name: 'None' }] };
    }
  }
  const match = definitions.find(d => d.name === clean || d.qualifiedName.endsWith(`.${clean}`));
  if (match?.kind === 'record') {
    return { kind: 'record', fields: match.members ?? [] };
  }
  if (match?.kind === 'union') {
    return { kind: 'union', cases: (match.members ?? []).map(m => parseMemberPayload(m.type ? `${m.name} of ${m.type}` : m.name)) };
  }
  return { kind: 'primitive' };
}

/** Validate a single self-contained F# Custom Block against Pure F# Block Contract v1 (RULE-01..04). */
export function checkBlockContract(manager: FcsManager, file: WorkspaceFile, result: unknown, entrypoint = 'evaluate'): BlockContractReport {
  const diagnostics = compilerDiagnostics(manager, result);
  const projected = projectSourceTrees(manager, [{ file, result }]);
  const allDiagnostics = [...diagnostics, ...projected.diagnostics];
  const definitions = projected.definitions;
  const resolutions = readResolutions(result, file.name);
  const tree = object(object(result)?.parseFileResultsOpt)?.input;

  let moduleName = file.name.replace(/\.fsx?$/i, '');
  let evalFound = false;
  let evalRange: SourceRange | undefined;
  let inputTypeName = '';
  let outputTypeName = '';
  let explicitSigOk = false;
  const purityIssues: { text: string; range?: SourceRange }[] = [];
  let hasWildcardMatch = false;

  const inspectDecls = (values: unknown) => {
    for (const value of list(values)) {
      const f = fields(value);
      const declKind = kind(value);
      if (declKind === 'Types') {
        for (const t of list(f[0])) {
          const tf = fields(t);
          if (kind(tf[1]) === 'ObjectModel') {
            purityIssues.push({ text: 'OOP class/interface/struct types are forbidden inside pure blocks.', range: rangeOf(t, file.name) });
          }
        }
      } else if (declKind === 'NestedModule') {
        inspectDecls(f[2]);
      } else if (declKind === 'Let') {
        for (const binding of list(f[1])) {
          const b = fields(binding);
          const id = identifier(bindingName(b[7]));
          if (b[3] === true) {
            purityIssues.push({ text: 'Mutable `let mutable` binding is forbidden; return transformed values instead.', range: rangeOf(binding, file.name) });
          }
          if (id?.name === entrypoint) {
            evalFound = true;
            evalRange = rangeOf(binding, file.name);
            const args = kind(b[7]) === 'LongIdent' ? list(fields(fields(b[7])[3])[0]) : [];
            const retInfo = b[8];
            const hasExplicitReturn = kind(retInfo) === 'SynBindingReturnInfo';
            if (hasExplicitReturn) {
              outputTypeName = explicitTypeText(fields(retInfo)[0], file);
            }
            const argTypes = args.map(arg => {
              const pat = unwrapPat(arg);
              if (kind(pat) === 'Typed') return explicitTypeText(fields(pat)[1], file);
              if (kind(pat) === 'Const' && kind(fields(pat)[0]) === 'Unit') return 'unit';
              return '';
            });
            explicitSigOk = args.length === 1 && Boolean(argTypes[0]) && hasExplicitReturn && Boolean(outputTypeName);
            inputTypeName = argTypes[0] ?? '';
          }
        }
      } else if (declKind === 'HashDirective') {
        purityIssues.push({ text: 'Compiler directives (#r/#load) are forbidden inside self-contained blocks.', range: rangeOf(value, file.name) });
      }
    }
  };

  if (tree) {
    for (const mod of list(fields(fields(tree)[0])[4])) {
      if (kind(mod) !== 'SynModuleOrNamespace') continue;
      const m = fields(mod);
      const names = list(m[0]).map(id => identifier(id)?.name ?? '').filter(Boolean);
      if (names.length) moduleName = names.join('.');
      inspectDecls(m[3]);
    }
    walkSyntax(tree, node => {
      const k = kind(node);
      const forbidden = FORBIDDEN_SYNTAX.get(k);
      if (forbidden) {
        purityIssues.push({ text: `Impure/imperative construct (${forbidden}) is blocked in Pure F# Contract.`, range: rangeOf(node, file.name) });
      }
      if (k === 'SynLongIdent') {
        const path = longIdentifiers(node).map(id => identifier(id)?.name).join('.');
        if (FABLE_INTEROP.test(path)) {
          purityIssues.push({ text: 'Fable interop and raw JavaScript emission are outside the Pure F# Contract.', range: rangeOf(node, file.name) });
        }
        if (EXTERNAL_EFFECT.test(path) || /^Console\./.test(path)) {
          purityIssues.push({ text: `External effect reference \`${path}\` is outside the Pure F# Contract.`, range: rangeOf(node, file.name) });
        }
      }
      if (k === 'LetOrUse' && node.fields[1] === true) {
        purityIssues.push({ text: '`use` disposable binding is forbidden; move resources outside this block.', range: rangeOf(node, file.name) });
      }
      if (k === 'SynBinding' && node.fields[3] === true) {
        purityIssues.push({ text: '`let mutable` is forbidden inside pure contract blocks.', range: rangeOf(node, file.name) });
      }
      if (k === 'SynMatchClause' && kind(unwrapPat(node.fields[0])) === 'Wild') {
        hasWildcardMatch = true;
      }
    });
  }

  for (const r of resolutions) {
    if (r.occurrence !== 'Use') continue;
    const fq = [r.entity, r.name].filter(Boolean).join('.');
    if (r.assembly === 'Fable.Core' || FABLE_INTEROP.test(fq)) {
      purityIssues.push({ text: 'Fable interop and raw JavaScript emission are outside the Pure F# Contract.', range: r.range });
    } else if (EXTERNAL_EFFECT.test(fq) ||
        /\bDateTime\.(Now|UtcNow|Today)\b/.test(fq) ||
        /\.(ref|op_ColonEquals|op_Dereference)$/.test(fq) ||
        /\b(printf|printfn|eprintfn|Console\.)/.test(fq)) {
      purityIssues.push({ text: `Impure reference \`${fq}\` is blocked in Pure Core Subset.`, range: r.range });
    }
  }

  const compilerErrors = diagnostics.filter(d => d.severity === 'error');
  const routingBlockers = diagnostics.filter(d => d.code === 'FS0025' || d.code === 'FS0026');

  const inputResolved = inputTypeName ? resolveSocketType(inputTypeName, definitions, 'input') : { kind: 'primitive' as const };
  const outputResolved = outputTypeName ? resolveSocketType(outputTypeName, definitions, 'output') : { kind: 'primitive' as const };

  const sockets: SocketProjection | undefined = explicitSigOk
    ? {
        inputTypeName,
        inputKind: inputResolved.kind as SocketProjection['inputKind'],
        inputFields: inputResolved.fields,
        outputTypeName,
        outputKind: outputResolved.kind as SocketProjection['outputKind'],
        outputCases: outputResolved.cases,
      }
    : undefined;

  const rules: ContractRuleResult[] = [
    {
      id: 'RULE-01',
      label: 'Explicit Signature',
      status: explicitSigOk ? 'pass' : 'fail',
      range: evalRange,
      message: explicitSigOk
        ? `${entrypoint} : ${inputTypeName} -> ${outputTypeName}`
        : evalFound
          ? 'Add explicit `(input: InputType) : OutputType` on `let evaluate` so sockets can be wired.'
          : 'Declare `let evaluate (input: InputType) : OutputType = ...` inside the block module.',
    },
    {
      id: 'RULE-02',
      label: 'Pure Core Subset',
      status: purityIssues.length === 0 && compilerErrors.length === 0 ? 'pass' : 'fail',
      range: purityIssues[0]?.range ?? compilerErrors[0]?.range,
      message: purityIssues.length > 0
        ? purityIssues[0].text
        : compilerErrors.length > 0
          ? `F# compiler error (${compilerErrors[0].code}): ${compilerErrors[0].message}`
          : 'Passed the sandbox syntax and reference checks.',
    },
    {
      id: 'RULE-03',
      label: 'Exhaustive Match',
      status: routingBlockers.length > 0 ? 'fail' : hasWildcardMatch ? 'info' : 'pass',
      range: routingBlockers[0]?.range,
      message: routingBlockers.length > 0
        ? `Contract blocker (${routingBlockers[0].code}): ${routingBlockers[0].message}`
        : hasWildcardMatch
          ? 'Exhaustive, with wildcard `_` fallback (consider explicit Union cases for clarity).'
          : 'All pattern matches are exhaustive without dead branches.',
    },
    {
      id: 'RULE-04',
      label: 'Socket Projection',
      status: sockets ? 'pass' : 'fail',
      message: sockets?.outputCases?.length
        ? `Projects ${sockets.outputCases.length} Docked Output Arms (${sockets.outputCases.map(c => c.name).join(' | ')}).`
        : sockets
          ? `Projects 1 Input (${sockets.inputTypeName}) -> 1 Output (${sockets.outputTypeName}).`
          : 'Waiting for valid RULE-01 signature to project Board sockets.',
    },
  ];

  const valid = rules.every(r => r.status !== 'fail');
  return {
    valid,
    moduleName,
    entrypointName: entrypoint,
    signatureText: explicitSigOk ? `${inputTypeName} -> ${outputTypeName}` : 'Unverified signature',
    rules,
    sockets,
    diagnostics: allDiagnostics,
  };
}
