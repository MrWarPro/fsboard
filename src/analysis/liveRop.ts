import { terminalExpression } from './expression';
import type { Analysis, Definition, ExpressionView, RopContractViolation, SourceRange, WorkspaceFile } from './types';

export interface LiveRopRoute {
  caseName: string;
  targetStageIndex?: number;
  passOriginalInput?: boolean;
  outcomeCase?: string;
  outcomeChannel?: 'Ok' | 'Error';
}

export interface LiveRopStage {
  stageId: string;
  targetId: string;
  kind: 'call' | 'result-bind' | 'result-map' | 'du-branch';
  column?: number;
  nextStageIndex?: number;
  routes?: LiveRopRoute[];
  routeCase?: string;
  wrapsOk?: boolean;
  directOkExit?: boolean;
  resultReturn?: boolean;
  inputType: string;
  outputType: string;
  successType: string;
  errorType?: string;
  armCases: (string | null)[];
}

export interface LiveRopPlan {
  entryId: string;
  stages: LiveRopStage[];
  inputId: string;
  inputType: string;
  inputFields: { name: string; type: string; cases?: string[] }[];
  outcomeType: string;
  outcomeId?: string;
  errorType?: string;
  errorId?: string;
  featuredSamples?: number[];
}

export interface LiveRopArtifact extends LiveRopPlan {
  emittedJs: string;
}

export interface LiveRopSourceSuccess {
  ok: true;
  plan: LiveRopPlan;
  file: WorkspaceFile;
  tracedFile?: WorkspaceFile;
}

export interface LiveRopSourceFailure {
  ok: false;
  violations: RopContractViolation[];
}

export type LiveRopSourceResult = LiveRopSourceSuccess | LiveRopSourceFailure;

export function formatRopViolationsSummary(violations: RopContractViolation[]): string {
  if (!violations.length) return '';
  const head = `[${violations[0].rule}] ${violations[0].message}`;
  return violations.length === 1 ? head : `${head} (+${violations.length - 1} more contract issues)`;
}

export const LIVE_ENTRY = 'fsboardRunDecision';
export const LIVE_SAMPLES = 'fsboardReadSamples';
export const LIVE_INPUT_TYPE = 'fsboardInputType';
export const stageExport = (index: number) => `fsboardStage${index}`;
export const traceExport = (index: number) => `fsboardTraceStage${index}`;

const identifier = /^[A-Za-z_]\w*$/;
const pathPattern = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/;
const inputTypes = /^(?:string|bool|float|(?:decimal|int)(?:\s*<[^<>]+>)?)$/;
const resultTypeId = 'Microsoft.FSharp.Core.Result`2';

function resultTypes(type: string): { successType: string; errorType: string } | undefined {
  const args = /^(?:Microsoft\.FSharp\.Core\.)?Result\s*<(.+)>$/.exec(type)?.[1];
  if (!args) return;
  let depth = 0;
  for (let index = 0; index < args.length; index++) {
    const value = args[index];
    if ('<(['.includes(value)) depth++;
    if ('>)]'.includes(value)) depth--;
    if (value === ',' && depth === 0) {
      return { successType: args.slice(0, index).trim(), errorType: args.slice(index + 1).trim() };
    }
  }
}

function resolveType(definitions: Definition[], owner: Definition, name: string) {
  if (!pathPattern.test(name)) return;
  const scopes = owner.qualifiedName.split('.').slice(0, -1);
  for (let count = scopes.length; count >= 0; count--) {
    const qualified = [...scopes.slice(0, count), name].join('.');
    const type = definitions.find(d => d.qualifiedName === qualified && ['record', 'union'].includes(d.kind));
    if (type) return type;
  }
  const matching = definitions.filter(d => d.name === name && owner.references.includes(d.id)
    && ['record', 'union'].includes(d.kind));
  return matching.length === 1 ? matching[0] : undefined;
}

/** Copy each match into its defining scope and tag the original arm result. */
function traceFile(file: WorkspaceFile, targets: Definition[]) {
  const lines = file.content.split('\n');
  const starts = [0];
  for (const line of lines) starts.push(starts.at(-1)! + line.length + 1);
  const offset = (line: number, column = 0) => starts[line - 1] + column;
  const startOf = (range: SourceRange) => offset(range.startLine, range.startColumn);
  const endOf = (range: SourceRange) => offset(range.endLine, range.endColumn);
  const insertions = targets.flatMap((target, index) => {
    const signature = target.explicitSignature!;
    const body = target.body;
    const terminal = terminalExpression(body);
    if (!body || terminal?.kind !== 'match' || !terminal.arms?.length
      || !signature.parameter || !identifier.test(signature.parameter)) return [];
    const start = startOf(body.range);
    const end = endOf(body.range);
    let traced = file.content.slice(start, end);
    for (const [arm, item] of [...terminal.arms.entries()].reverse()) {
      const range = item.bodyView?.range;
      if (!range || startOf(range) < start || endOf(range) > end) return [];
      const from = startOf(range) - start;
      const to = endOf(range) - start;
      traced = `${traced.slice(0, from)}(${arm}, (${traced.slice(from, to)}))${traced.slice(to)}`;
    }
    const declarationIndent = ' '.repeat(target.range.startColumn);
    const bodyIndent = ' '.repeat(body.range.startLine > target.range.startLine ? body.range.startColumn : target.range.startColumn + 4);
    const name = traceExport(index);
    return [{
      offset: Math.min(file.content.length, offset(target.range.endLine + 1)),
      source: `\n${declarationIndent}let ${name} (${signature.parameter}: ${signature.input}) : int * (${signature.output}) =\n${bodyIndent}${traced}\n`,
      wrapper: `let ${name} input = ${localPath(target, name)} input`,
      needsWrapper: target.qualifiedName.split('.').length > 2,
    }];
  });
  if (!insertions.length) return;
  let content = file.content;
  for (const insertion of insertions.sort((a, b) => b.offset - a.offset)) {
    content = `${content.slice(0, insertion.offset)}${insertion.source}${content.slice(insertion.offset)}`;
  }
  return { content, wrappers: insertions.filter(item => item.needsWrapper).map(item => item.wrapper) };
}

function localPath(definition: Definition, name = definition.name) {
  return [...definition.qualifiedName.split('.').slice(1, -1), name].join('.');
}

function resolveFunction(id: string | undefined, definitions: Definition[]): Definition | undefined {
  return id ? definitions.find(d => d.id === id && d.kind === 'function') : undefined;
}

interface ChainItem {
  kind: 'call' | 'result-bind' | 'result-map';
  definition?: Definition;
  range: SourceRange;
}

function stripOuterParens(text: string): string {
  let trimmed = text.trim();
  while (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < trimmed.length - 1; i++) {
      if (trimmed[i] === '(') depth++;
      else if (trimmed[i] === ')') depth--;
      if (depth === 0) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll) break;
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function rootOperand(view: ExpressionView | undefined): { text: string; inputParameter?: boolean } | undefined {
  if (!view) return undefined;
  if (view.wrappedOk) return rootOperand(view.wrappedOk);
  if (view.kind === 'pipeline' && view.stages?.length) {
    return { text: stripOuterParens(view.stages[0].label), inputParameter: view.stages[0].inputParameter };
  }
  if (view.kind === 'match') {
    if (view.subject?.pipeline) return rootOperand(view.subject.pipeline);
    if (view.subject?.application?.arguments.length === 1) {
      const arg = view.subject.application.arguments[0];
      return { text: stripOuterParens(arg.text), inputParameter: arg.inputParameter };
    }
    return undefined;
  }
  if (view.application?.arguments.length === 1) {
    const arg = view.application.arguments[0];
    return { text: stripOuterParens(arg.text), inputParameter: arg.inputParameter };
  }
  return undefined;
}

function extractChain(
  view: ExpressionView | undefined,
  definitions: Definition[],
  requireInputParam: boolean,
  fallbackRoot?: Definition,
): { items: ChainItem[]; hasOkWrapper: boolean } | undefined {
  if (!view) return undefined;
  if (view.kind === 'pipeline') {
    if (!view.stages || view.stages.length < 2) return undefined;
    if (requireInputParam && !view.stages[0]?.inputParameter) return undefined;
    const rawStages = view.stages.slice(1);
    let hasOkWrapper = false;
    if (rawStages.at(-1)?.isOkWrapper) {
      hasOkWrapper = true;
      rawStages.pop();
    }
    if (!rawStages.length) return undefined;
    const items: ChainItem[] = rawStages.map(stage => {
      if (stage.kind === 'application' && !stage.application) {
        return { kind: 'call', definition: resolveFunction(stage.targetId, definitions), range: stage.range };
      }
      if (stage.kind !== 'application' && stage.application?.arguments.length === 1) {
        return { kind: stage.kind, definition: resolveFunction(stage.application.arguments[0].targetId, definitions), range: stage.range };
      }
      return { kind: stage.kind === 'application' ? 'call' : stage.kind, definition: undefined, range: stage.range };
    });
    return { items, hasOkWrapper };
  }
  const app = view.application;
  if (app?.arguments.length === 1 && (!requireInputParam || app.arguments[0].inputParameter)) {
    const fn = resolveFunction(app.callee.targetId, definitions);
    if (fn && (!fallbackRoot || !fn.private)) {
      return { items: [{ kind: 'call', definition: fn, range: view.range }], hasOkWrapper: false };
    }
    if (fallbackRoot && fn?.private) {
      return { items: [{ kind: 'call', definition: fallbackRoot, range: view.range }], hasOkWrapper: false };
    }
  }
  if (fallbackRoot && (view.kind === 'match' || view.returnCase)) {
    return { items: [{ kind: 'call', definition: fallbackRoot, range: view.range }], hasOkWrapper: false };
  }
  return undefined;
}

function subflowFromArm(bodyView: ExpressionView | undefined, definitions: Definition[]): ExpressionView | undefined {
  if (!bodyView) return undefined;
  if (bodyView.kind === 'pipeline' || bodyView.kind === 'match') return bodyView;
  if (bodyView.wrappedOk) {
    const inner = subflowFromArm(bodyView.wrappedOk, definitions);
    return inner ? bodyView : undefined;
  }
  if (bodyView.application && resolveFunction(bodyView.application.callee.targetId, definitions)) {
    return bodyView;
  }
  return undefined;
}

export function liveRopSource(file: WorkspaceFile, analysis: Analysis): LiveRopSourceResult {
  const { definitions, diagnostics } = analysis;
  const violations: RopContractViolation[] = [];

  for (const d of diagnostics) {
    if (d.code === 'FS0025' || d.code === 'FS0026') {
      violations.push({
        rule: 'ROP-01',
        message: `${d.code}: ${d.message}`,
        range: d.range,
        fixHint: d.code === 'FS0025'
          ? 'Handle every case of the matched type so pattern matching is exhaustive (no FS0025).'
          : 'Remove or reorder the unreachable match arm (no FS0026).',
      });
    } else if (d.severity === 'error') {
      violations.push({
        rule: 'ROP-01',
        message: `${d.code}: ${d.message}`,
        range: d.range,
        fixHint: 'Fix the F# compiler error so the file compiles cleanly with warnings as errors.',
      });
    } else if (d.code === 'FSBOARD_UNSUPPORTED') {
      violations.push({
        rule: 'ROP-01',
        message: `${d.code}: ${d.message}`,
        range: d.range,
        fixHint: 'Replace unsupported or imperative constructs with pure F# records, unions, functions, and pattern matching.',
      });
    }
  }
  for (const def of definitions) {
    if (def.kind === 'unsupported') {
      violations.push({
        rule: 'ROP-01',
        message: `Unsupported top-level definition \`${def.name}\`.`,
        range: def.range,
        fixHint: 'Replace unsupported constructs with pure F# records, unions, functions, and values.',
      });
    }
    if (/^(?:fsboard(?:RunDecision|ReadSamples|InputType|(?:Trace)?Stage\d+))$/.test(def.name)) {
      violations.push({
        rule: 'ROP-01',
        message: `Reserved identifier \`${def.name}\` conflicts with FsBoard instrumentation.`,
        range: def.range,
        fixHint: 'Rename the binding so it does not use the reserved fsboard* wrapper prefix.',
      });
    }
  }

  const entries = definitions.filter(d => d.kind === 'function' && d.name === 'decide' && !d.private);
  const entry = entries.length === 1 ? entries[0] : undefined;
  const root = entry ? entry.qualifiedName.split('.')[0] : undefined;
  const withinRoot = (d: Definition) => Boolean(root) && pathPattern.test(d.qualifiedName) && d.qualifiedName.startsWith(root + '.');

  if (entries.length === 0) {
    violations.push({
      rule: 'ROP-02',
      message: 'Missing public `decide` function.',
      fixHint: 'Add a single public `let decide (input: InputRecord) : OutputType = ...` function.',
    });
  } else if (entries.length > 1) {
    violations.push({
      rule: 'ROP-02',
      message: 'Multiple public `decide` functions found; expected exactly one.',
      range: entries[1].range,
      fixHint: 'Keep exactly one public `decide` entrypoint and make any helpers private or differently named.',
    });
  } else if (entry) {
    if (!entry.explicitSignature || !entry.body) {
      violations.push({
        rule: 'ROP-02',
        message: 'Public `decide` must declare explicit `(input: InputType) : OutputType` parameter and return types.',
        range: entry.range,
        fixHint: 'Annotate `let decide (input: InputRecord) : OutputType = ...` with explicit parameter and return types.',
      });
    }
    if (!withinRoot(entry)) {
      violations.push({
        rule: 'ROP-02',
        message: 'Public `decide` must belong to a single named top-level module.',
        range: entry.range,
        fixHint: 'Place `module PolicyName` at the top of the file and define `decide` directly inside it.',
      });
    }
  }

  const samples = definitions.filter(d => d.annotation?.samples);
  const sample = samples.length === 1 ? samples[0] : undefined;
  if (samples.length === 0) {
    violations.push({
      rule: 'ROP-06',
      message: 'Missing `/// @board samples` value.',
      fixHint: 'Add one public `/// @board samples` value of type `(string * InputRecord) list` with representative and boundary cases.',
    });
  } else if (samples.length > 1) {
    violations.push({
      rule: 'ROP-06',
      message: 'Multiple `/// @board samples` declarations found; expected exactly one.',
      range: samples[1].range,
      fixHint: 'Combine scenarios into a single public `/// @board samples` list.',
    });
  } else if (sample) {
    if (sample.kind !== 'value' || sample.private) {
      violations.push({
        rule: 'ROP-06',
        message: 'The `/// @board samples` declaration must be a public value binding.',
        range: sample.range,
        fixHint: 'Declare `let samples : (string * InputRecord) list = [...]` publicly without parameters or `private`.',
      });
    }
    if (root && !withinRoot(sample)) {
      violations.push({
        rule: 'ROP-06',
        message: 'The `/// @board samples` value must live in the same top-level module as `decide`.',
        range: sample.range,
        fixHint: 'Move `samples` into the top-level module alongside `decide`.',
      });
    }
  }

  const signature = entry?.explicitSignature;
  let input: Definition | undefined;
  const inputFields: LiveRopPlan['inputFields'] = [];
  if (entry && signature && withinRoot(entry)) {
    input = resolveType(definitions, entry, signature.input);
    if (input?.kind !== 'record') {
      violations.push({
        rule: 'ROP-03',
        message: `Input type \`${signature.input}\` must be a public named F# record.`,
        range: entry.range,
        fixHint: 'Define a public `type InputRecord = { ... }` and use it as the sole parameter type of `decide`.',
      });
    } else if (input.private || input.privateRepresentation || !withinRoot(input) || !input.members?.length) {
      violations.push({
        rule: 'ROP-03',
        message: `Input record \`${input.name}\` must be public, non-empty, and declared in the top-level module.`,
        range: input.range,
        fixHint: 'Expose `type InputRecord = { ... }` publicly with at least one field in the same top-level module.',
      });
    } else {
      for (const field of input.members) {
        if (inputTypes.test(field.type)) {
          inputFields.push(field);
          continue;
        }
        const union = resolveType(definitions, input, field.type);
        if (union?.kind !== 'union' || union.private || union.privateRepresentation
          || !union.members?.length || union.members.some(item => item.type)) {
          violations.push({
            rule: 'ROP-03',
            message: `Input field \`${field.name}: ${field.type}\` uses an unsupported field type.`,
            range: input.range,
            fixHint: 'Use only string, decimal, int, bool, float, measured decimal<u>/int<u>, or a public fieldless discriminated union.',
          });
          continue;
        }
        inputFields.push({ ...field, cases: union.members.map(item => item.name) });
      }
    }
  }

  const result = signature ? resultTypes(signature.output) : undefined;
  if (entry && result && resultTypes(result.successType)) {
    violations.push({
      rule: 'ROP-04',
      message: 'A `Result` success payload cannot be another `Result` in `decide`.',
      range: entry.range,
      fixHint: 'Return one `Result` layer, with a business outcome on its `Ok` track.',
    });
  }
  const finalOutcomeDef = entry && signature ? resolveType(definitions, entry, result?.successType ?? signature.output) : undefined;
  const targets: Definition[] = [];
  const stages: LiveRopStage[] = [];
  let stageStructureValid = true;
  let sawResultStage = false;
  let sawOkWrapper = false;
  let sawRouter = false;

  const appendChain = (
    items: ChainItem[],
    startCol: number,
    initialRouteCase: string | undefined,
  ): { firstIndex: number; lastIndex: number; lastDef?: Definition; inRailway: boolean; ok: boolean } | undefined => {
    let inRailway = false;
    let firstIndex: number | undefined;
    let lastIndex: number | undefined;
    let prevIndex: number | undefined;
    let lastDef: Definition | undefined;
    let chainOk = true;
    for (const [index, item] of items.entries()) {
      if (!item.definition) {
        chainOk = false;
        stageStructureValid = false;
        violations.push({
          rule: 'ROP-04',
          message: `Stage ${index + 1} in \`decide\` must be a named function (inline lambdas and anonymous expressions are not allowed).`,
          range: item.range,
          fixHint: 'Extract the stage into a named public function with explicit `(x: In) : Out` types and reference it directly.',
        });
        continue;
      }
      const def = item.definition;
      if (!def.explicitSignature) {
        chainOk = false;
        stageStructureValid = false;
        violations.push({
          rule: 'ROP-04',
          message: `Stage \`${def.name}\` must declare explicit input and return type annotations.`,
          range: def.range,
          fixHint: `Add explicit types to \`let ${def.name} (x: InputType) : OutputType = ...\`.`,
        });
      }
      if (def.private || !withinRoot(def)) {
        chainOk = false;
        stageStructureValid = false;
        violations.push({
          rule: 'ROP-04',
          message: `Stage \`${def.name}\` must be public inside the top-level module.`,
          range: def.range,
          fixHint: `Make \`${def.name}\` public (remove \`private\` and keep it in the Layer 2 policy module).`,
        });
      }
      if (!def.explicitSignature || def.private || !withinRoot(def)) continue;
      const explicit = def.explicitSignature;
      const stageResult = item.kind === 'result-map' ? undefined : resultTypes(explicit.output);
      if (item.kind === 'call' && inRailway) {
        chainOk = false;
        violations.push({
          rule: 'ROP-04',
          message: `Stage \`${def.name}\` follows a \`Result\` stage without \`Result.bind\` or \`Result.map\`.`,
          range: def.range,
          fixHint: `Wire \`${def.name}\` using \`Result.bind\` (if it returns \`Result\`) or \`Result.map\` (if pure).`,
        });
      } else if (item.kind !== 'call' && !inRailway) {
        chainOk = false;
        violations.push({
          rule: 'ROP-04',
          message: `Stage \`${def.name}\` uses \`${item.kind === 'result-bind' ? 'Result.bind' : 'Result.map'}\` without a preceding \`Result\`-returning stage.`,
          range: def.range,
          fixHint: 'Ensure the stage before `Result.bind` or `Result.map` returns `Result<Success, Error>`.',
        });
      } else if (item.kind === 'result-bind' && !stageResult) {
        chainOk = false;
        violations.push({
          rule: 'ROP-04',
          message: `Stage \`${def.name}\` is wired with \`Result.bind\` so it must return \`Result<Success, Error>\`.`,
          range: def.range,
          fixHint: `Return \`Result<_, _>\` from \`${def.name}\` or use \`Result.map\` for pure non-Result transforms.`,
        });
      }
      const stageIndex = targets.length;
      targets.push(def);
      if (firstIndex === undefined) firstIndex = stageIndex;
      if (prevIndex !== undefined) stages[prevIndex].nextStageIndex = stageIndex;
      const output = resolveType(definitions, def, stageResult?.successType ?? explicit.output);
      const arms = terminalExpression(def.body)?.arms ?? [];
      const isBranchHead = index === 0 && Boolean(initialRouteCase);
      stages.push({
        stageId: `${stageIndex}:${def.id}`,
        targetId: def.id,
        kind: isBranchHead ? 'du-branch' : item.kind,
        column: startCol + index,
        ...(isBranchHead ? { routeCase: initialRouteCase } : {}),
        inputType: explicit.input,
        outputType: explicit.output,
        successType: stageResult?.successType ?? explicit.output,
        errorType: stageResult?.errorType,
        armCases: arms.map(arm => {
          const armCase = arm.returnCase;
          return armCase?.typeId === (stageResult ? resultTypeId : output?.id) ? armCase?.name ?? null : null;
        }),
      });
      if (stageResult) {
        inRailway = true;
        sawResultStage = true;
      }
      prevIndex = stageIndex;
      lastIndex = stageIndex;
      lastDef = def;
    }
    if (firstIndex === undefined || lastIndex === undefined) return undefined;
    return { firstIndex, lastIndex, lastDef, inRailway, ok: chainOk };
  };

  const parseExpr = (
    expr: ExpressionView,
    startCol: number,
    routeCase: string | undefined,
    requireInputParam: boolean,
    insideOk = false,
  ): { entryStageIndex?: number; ok: boolean } => {
    const rejectNestedResult = () => {
      stageStructureValid = false;
      violations.push({
        rule: 'ROP-04',
        message: '`Ok` can wrap a pure outcome or router, but cannot wrap another `Result` in `decide`.',
        range: expr.range,
        fixHint: 'Return the inner `Result` directly or map it to a business outcome in a named stage.',
      });
      return { ok: false };
    };
    if (expr.wrappedOk && (!requireInputParam || subflowFromArm(expr.wrappedOk, definitions))) {
      return insideOk ? rejectNestedResult() : parseExpr(expr.wrappedOk, startCol, routeCase, requireInputParam, true);
    }
    if (expr.kind === 'match' && (expr.subject?.pipeline || expr.subject?.application)) {
      const subjectView: ExpressionView = expr.subject.pipeline ?? {
        kind: 'expression',
        text: expr.subject.text,
        range: expr.subject.range,
        application: expr.subject.application,
      };
      const chain = extractChain(subjectView, definitions, requireInputParam);
      if (!chain) {
        stageStructureValid = false;
        violations.push({
          rule: 'ROP-04',
          message: 'Match dispatch in `decide` must pipe from its input into a named stage or pipeline.',
          range: expr.subject.range,
          fixHint: 'Write `match input |> triage with ...` or `match input |> validate |> Result.bind ... with ...`.',
        });
        return { ok: false };
      }
      if (chain.hasOkWrapper) {
        stageStructureValid = false;
        violations.push({
          rule: 'ROP-04',
          message: 'A match subject cannot end in `|> Ok`; match the named stage output directly.',
          range: expr.subject.range,
          fixHint: 'Remove `|> Ok` from the match subject and wrap the branch outcome if needed.',
        });
        return { ok: false };
      }
      const appended = appendChain(chain.items, startCol, routeCase);
      if (!appended || !appended.lastDef) return { ok: false };
      const lastStage = stages[appended.lastIndex];
      const lastDef = appended.lastDef;
      const lastOutput = lastDef.explicitSignature!.output;
      const nextCol = (lastStage.column ?? startCol) + 1;

      if (appended.inRailway) {
        if (insideOk) return rejectNestedResult();
        const arms = expr.arms ?? [];
        const hasArmIssue = arms.some(arm => Boolean(arm.guard) || /\|/.test(arm.pattern));
        const errArm = arms.find(arm => !arm.guard && !/\|/.test(arm.pattern) && arm.returnCase?.typeId === resultTypeId && arm.returnCase?.name === 'Error');
        const errBind = errArm?.pattern.trim().match(/^Error\s+(?:\(\s*)?([A-Za-z_]\w*)(?:\s*\))?$/);
        const errVar = errBind?.[1];
        const errForwardOk = Boolean(
          errVar && errVar !== '_'
          && new RegExp(`^Error\\s+(?:\\(\\s*)?${errVar}(?:\\s*\\))?$`).test(errArm!.body.trim()),
        );
        const okArm = arms.find(arm => !arm.guard && !/\|/.test(arm.pattern) && arm !== errArm && /^Ok\b/.test(arm.pattern.trim()));
        if (hasArmIssue || arms.length !== 2 || !errArm || !errForwardOk || !okArm?.bodyView) {
          stageStructureValid = false;
          violations.push({
            rule: 'ROP-04',
            message: `Matching on \`Result\` after \`${lastDef.name}\` requires \`| Error e -> Error e | Ok x -> ...\` with unmodified error forwarding.`,
            range: expr.range,
            fixHint: 'Forward the exact error binding (`| Error e -> Error e`) and continue cleanly inside `| Ok x -> ...`.',
          });
          return { entryStageIndex: appended.firstIndex, ok: false };
        }
        const okSubflow = subflowFromArm(okArm.bodyView, definitions);
        if (okSubflow) {
          const okBind = okArm.pattern.trim().match(/^Ok\s+(?:\(\s*)?([A-Za-z_]\w*)(?:\s*\))?$/);
          const okVar = okBind?.[1];
          const operand = rootOperand(okSubflow);
          if (!okVar || okVar === '_' || operand?.text !== okVar) {
            stageStructureValid = false;
            violations.push({
              rule: 'ROP-04',
              message: 'The `Ok` continuation must pass its matched binding directly into the next stage without inline transformations.',
              range: okArm.range,
              fixHint: 'Match `| Ok x -> x |> nextStage` (move any field transforms inside the stage function itself).',
            });
            return { entryStageIndex: appended.firstIndex, ok: false };
          }
          const sub = parseExpr(okSubflow, nextCol, undefined, false);
          if (sub.entryStageIndex !== undefined) {
            lastStage.nextStageIndex = sub.entryStageIndex;
          }
          return { entryStageIndex: appended.firstIndex, ok: appended.ok && sub.ok };
        }
        if (okArm.returnCase?.typeId === resultTypeId && okArm.returnCase.name === 'Ok') {
          sawOkWrapper = true;
          lastStage.directOkExit = true;
          return { entryStageIndex: appended.firstIndex, ok: appended.ok };
        }
        stageStructureValid = false;
        violations.push({
          rule: 'ROP-04',
          message: `The \`Ok\` branch after \`${lastDef.name}\` must continue to a named stage/router or return \`Ok ...\` directly.`,
          range: okArm.range,
          fixHint: 'Write `| Ok x -> x |> nextStage` or `| Ok _ -> Ok OutcomeCase`.',
        });
        return { entryStageIndex: appended.firstIndex, ok: false };
      }

      const routerUnion = resolveType(definitions, lastDef, lastOutput);
      if (routerUnion?.kind !== 'union' || routerUnion.private || routerUnion.privateRepresentation || (routerUnion.members?.length ?? 0) < 2) {
        stageStructureValid = false;
        violations.push({
          rule: 'ROP-04',
          message: `Router stage \`${lastDef.name}\` must return a public discriminated union with at least 2 cases.`,
          range: lastDef.range,
          fixHint: `Return a public multi-case union from \`${lastDef.name}\` (e.g. \`type Route = FastTrack of ... | Escalate of ... | Invalid of ...\`).`,
        });
        return { entryStageIndex: appended.firstIndex, ok: false };
      }
      sawRouter = true;
      const routes: LiveRopRoute[] = [];
      const seenCases = new Set<string>();
      const memberNames = new Set((routerUnion.members ?? []).map(m => m.name));
      for (const arm of expr.arms ?? []) {
        if (arm.guard) {
          stageStructureValid = false;
          violations.push({
            rule: 'ROP-04',
            message: 'Guards (`when`) are not supported inside a router dispatch; place guards inside the stage functions instead.',
            range: arm.range,
            fixHint: 'Keep router arms as clean 1-line routing per union case and move `when` conditions into the router or branch stage.',
          });
          continue;
        }
        if (/\|/.test(arm.pattern)) {
          stageStructureValid = false;
          violations.push({
            rule: 'ROP-04',
            message: 'Or-patterns (`| CaseA x | CaseB x`) are not supported in router dispatch; write one arm per union case.',
            range: arm.range,
            fixHint: 'Split combined cases into separate match arms so every route wire is represented on the switchboard.',
          });
          continue;
        }
        const caseName = arm.pattern.trim().match(/^([A-Za-z_]\w*)\b/)?.[1];
        if (!caseName || !memberNames.has(caseName) || seenCases.has(caseName)) {
          stageStructureValid = false;
          violations.push({
            rule: 'ROP-04',
            message: `Each branch in router \`${lastDef.name}\` must match a distinct case of \`${routerUnion.name}\`.`,
            range: arm.range,
            fixHint: `Match each \`${routerUnion.name}\` constructor explicitly (for example \`| CaseName payload -> payload |> nextStage\`).`,
          });
          continue;
        }
        seenCases.add(caseName);
        const member = (routerUnion.members ?? []).find(m => m.name === caseName);
        const subflow = subflowFromArm(arm.bodyView, definitions);
        if (subflow) {
          if (member?.tuplePayload) {
            stageStructureValid = false;
            violations.push({
              rule: 'ROP-04',
              message: `Case \`${caseName}\` has a tuple or multiple fields; use a record payload to route to a stage.`,
              range: arm.range,
              fixHint: `Define \`${caseName} of SomeRecord\` for stage routing, or return an outcome directly from \`| ${caseName} (...) -> ...\`.`,
            });
            continue;
          }
          const operand = rootOperand(subflow);
          let passOriginalInput = false;
          if (member?.type) {
            const bindMatch = arm.pattern.trim().match(new RegExp(`^${caseName}\\s+(?:\\(\\s*)?([A-Za-z_]\\w*)(?:\\s*\\))?$`));
            const boundVar = bindMatch?.[1];
            if (!boundVar || boundVar === '_' || operand?.text !== boundVar) {
              stageStructureValid = false;
              violations.push({
                rule: 'ROP-04',
                message: `Branch \`${caseName}\` must forward its matched payload variable directly into the stage without inline transforms.`,
                range: arm.range,
                fixHint: `Write \`| ${caseName} x -> x |> stageFn\` (move field transformations inside the stage function).`,
              });
              continue;
            }
          } else {
            if (arm.pattern.trim() !== caseName || !operand?.inputParameter) {
              stageStructureValid = false;
              violations.push({
                rule: 'ROP-04',
                message: `Fieldless route \`${caseName}\` cannot construct or synthesize a new stage argument inline.`,
                range: arm.range,
                fixHint: `Carry the payload in \`${caseName} of ...\`, forward \`${signature?.parameter ?? 'input'}\` unchanged, or return an outcome directly.`,
              });
              continue;
            }
            passOriginalInput = true;
          }
          const sub = parseExpr(subflow, nextCol, caseName, false, insideOk);
          if (sub.entryStageIndex !== undefined) {
            if (passOriginalInput && stages[sub.entryStageIndex]?.inputType !== signature?.input) {
              stageStructureValid = false;
              violations.push({
                rule: 'ROP-04',
                message: `Fieldless route \`${caseName}\` can only forward \`${signature?.parameter ?? 'input'}\` to a stage expecting \`${signature?.input}\`.`,
                range: arm.range,
                fixHint: `Carry the expected record inside \`${caseName} of ...\` on \`${routerUnion.name}\`.`,
              });
              continue;
            }
            routes.push({ caseName, targetStageIndex: sub.entryStageIndex, ...(passOriginalInput ? { passOriginalInput: true } : {}) });
          }
        } else if (arm.innerReturnCase?.name || arm.returnCase?.name) {
          const isResultWrapper = arm.returnCase?.typeId === resultTypeId;
          if (insideOk && isResultWrapper) return rejectNestedResult();
          if (result && !isResultWrapper && !insideOk) {
            stageStructureValid = false;
            violations.push({
              rule: 'ROP-04',
              message: `Direct exit in branch \`${caseName}\` must return \`Ok ...\` or \`Error ...\` to match \`decide\`.`,
              range: arm.range,
              fixHint: `Return \`Ok OutcomeCase\` or \`Error ErrorCase\` from branch \`${caseName}\`.`,
            });
            continue;
          }
          if (!result && isResultWrapper) {
            stageStructureValid = false;
            violations.push({
              rule: 'ROP-04',
              message: `Direct exit in branch \`${caseName}\` returns \`Result\` while \`decide\` returns \`${signature?.output}\`.`,
              range: arm.range,
              fixHint: `Return \`${signature?.output}\` directly from branch \`${caseName}\`, or change \`decide\` to return \`Result<_, _>\`.`,
            });
            continue;
          }
          if (isResultWrapper || insideOk) sawOkWrapper = true;
          const outcomeChannel: 'Ok' | 'Error' = isResultWrapper && arm.returnCase?.name === 'Error' ? 'Error' : 'Ok';
          const outcomeCase = isResultWrapper ? arm.innerReturnCase?.name : arm.returnCase?.name;
          routes.push({
            caseName,
            ...(outcomeCase ? { outcomeCase } : {}),
            ...(outcomeChannel === 'Error' || !outcomeCase ? { outcomeChannel } : {}),
          });
        } else {
          stageStructureValid = false;
          violations.push({
            rule: 'ROP-04',
            message: `Branch \`${caseName}\` in \`decide\` must route to a named public stage or return an outcome case directly.`,
            range: arm.range,
            fixHint: `Write \`| ${caseName} x -> x |> stageFn\` or \`| ${caseName} x -> OutcomeCase x\`.`,
          });
        }
      }
      if (stageStructureValid && !routes.some(r => r.targetStageIndex !== undefined)) {
        stageStructureValid = false;
        violations.push({
          rule: 'ROP-04',
          message: 'Multi-way `decide` routing must route at least one union case to a subsequent named stage.',
          range: expr.range,
          fixHint: 'Route at least one case to a named stage (`| Case x -> x |> nextStage`), or place the match directly in a single stage.',
        });
      }
      if (stageStructureValid) {
        lastStage.routes = routes;
      }
      return { entryStageIndex: appended.firstIndex, ok: appended.ok && stageStructureValid };
    }

    const fallbackRoot = requireInputParam && !insideOk ? entry : undefined;
    const chain = extractChain(expr, definitions, requireInputParam, fallbackRoot);
    if (!chain) {
      stageStructureValid = false;
      const isShortPipeline = expr.kind === 'pipeline' && (!expr.stages?.[0]?.inputParameter || (expr.stages?.length ?? 0) < 2);
      violations.push({
        rule: 'ROP-04',
        message: isShortPipeline
          ? 'Pipeline in `decide` must start from its input parameter and pipe into at least one named stage.'
          : '`decide` must delegate to a single decision function or a named pipeline of stages.',
        range: expr.range,
        fixHint: isShortPipeline
          ? 'Start `decide` with `input |> stage1 |> Result.bind stage2 |> Result.map stage3`.'
          : 'Use `input |> validate |> Result.map evaluate`, `match input |> triage with ...`, `input |> evaluate`, or a direct `match` inside `decide`.',
      });
      return { ok: false };
    }
    if (chain.hasOkWrapper && insideOk) return rejectNestedResult();
    const pathWrapsOk = chain.hasOkWrapper || insideOk;
    const appended = appendChain(chain.items, startCol, routeCase);
    if (!appended) return { ok: false };
    if (pathWrapsOk && appended.inRailway) return rejectNestedResult();
    const leafStage = stages[appended.lastIndex];
    const leafDef = appended.lastDef;
    if (pathWrapsOk) {
      sawOkWrapper = true;
      leafStage.wrapsOk = true;
    }
    if (leafDef && leafStage.errorType && !pathWrapsOk && !result) {
      violations.push({
        rule: 'ROP-04',
        message: `Stage \`${leafDef.name}\` returns \`Result\` while \`decide\` returns \`${signature?.output}\`.`,
        range: leafDef.range,
        fixHint: `Return \`${signature!.output}\` directly from \`${leafDef.name}\`, or change \`decide\` to return \`Result<_, _>\`.`,
      });
    } else if (leafDef && pathWrapsOk && !result) {
      violations.push({
        rule: 'ROP-04',
        message: `Branch wraps output in \`Ok\` while \`decide\` returns \`${signature?.output}\`.`,
        range: expr.range,
        fixHint: `Remove the \`Ok\` wrapper or change \`decide\` return type to \`Result<_, _>\`.`,
      });
    }
    if (leafDef && finalOutcomeDef && !leafStage.errorType && (pathWrapsOk || !result)) {
      const leafArms = terminalExpression(leafDef.body)?.arms ?? [];
      leafStage.armCases = leafArms.map(arm => arm.returnCase?.typeId === finalOutcomeDef.id ? arm.returnCase.name : null);
    }
    return { entryStageIndex: appended.firstIndex, ok: appended.ok };
  };

  if (entry && signature && entry.body && withinRoot(entry)) {
    parseExpr(entry.body, 0, undefined, true);
    if (stages.length > 0 && result) stages[0].resultReturn = true;
    if (stageStructureValid && signature && stages.length > 0) {
      const expectsResult = Boolean(result);
      const usesResult = sawResultStage || sawOkWrapper;
      if (sawRouter && !expectsResult && sawResultStage) {
        // Already surfaced stage-level violation above if any non-result decide returned Result inside a branch.
      } else if (expectsResult !== usesResult) {
        violations.push({
          rule: 'ROP-04',
          message: `\`decide\` return type \`${signature.output}\` does not match whether its stages return a \`Result<_, _>\` railway.`,
          range: entry?.range,
          fixHint: usesResult
            ? 'Declare the return type of `decide` as `Result<SuccessType, ErrorType>` to match the railway.'
            : 'Declare a direct outcome return type on `decide` (or return `Result<_, _>` from Stage 1).',
        });
      }
    }
  }

  const outcomeType = signature ? (result?.successType ?? signature.output) : '';
  const outcome = entry && signature && withinRoot(entry) ? resolveType(definitions, entry, outcomeType) : undefined;
  const error = entry && signature && withinRoot(entry) && result ? resolveType(definitions, entry, result.errorType) : undefined;
  if (outcome?.privateRepresentation) {
    violations.push({
      rule: 'ROP-05',
      message: `Outcome type \`${outcome.name}\` cannot use a private constructor.`,
      range: outcome.range,
      fixHint: `Remove \`private\` from type \`${outcome.name}\` so its outcome cases are inspectable and serializable.`,
    });
  }
  if (error?.privateRepresentation) {
    violations.push({
      rule: 'ROP-05',
      message: `Error type \`${error.name}\` cannot use a private constructor.`,
      range: error.range,
      fixHint: `Remove \`private\` from error type \`${error.name}\` so its error cases are inspectable and serializable.`,
    });
  }

  if (violations.length > 0 || !entry || !sample || !signature || !input || !targets.length) {
    return {
      ok: false,
      violations: violations.length ? violations : [{
        rule: 'ROP-02',
        message: 'Policy does not satisfy the ROP-CONTRACT-v1 two-layer F# shape.',
        fixHint: 'Call get_symbolic_facade_spec and follow the canonical Layer 1 / Layer 2 F# skeleton.',
      }],
    };
  }

  const inputPath = localPath(input);
  const output = result ? 'Microsoft.FSharp.Core.Result<_,_>' : '_';
  const appendWrappers = (content: string) => `${content.trimEnd()}\n
let ${LIVE_ENTRY} (input: ${inputPath}) : ${output} = ${localPath(entry)} input
let ${LIVE_SAMPLES} () : (string * ${inputPath}) list = ${localPath(sample)}
let ${LIVE_INPUT_TYPE} () = typeof<${inputPath}>
${targets.map((target, index) => `let ${stageExport(index)} input : ${stages[index].errorType ? 'Microsoft.FSharp.Core.Result<_,_>' : '_'} = ${localPath(target)} input`).join('\n')}
`;
  const trace = /\b__(?:LINE|SOURCE_FILE|SOURCE_DIRECTORY)__\b/.test(file.content) ? undefined : traceFile(file, targets);
  const plan: LiveRopPlan = {
    entryId: entry.id, stages, inputId: input.id, inputType: input.name, inputFields,
    outcomeType, outcomeId: outcome?.id, errorType: result?.errorType, errorId: error?.id,
    featuredSamples: sample.annotation?.featuredSamples,
  };
  return {
    ok: true,
    plan,
    file: { ...file, content: appendWrappers(file.content) },
    tracedFile: trace ? { ...file, content: `${appendWrappers(trace.content)}${trace.wrappers.join('\n')}\n` } : undefined,
  };
}
