// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createAnalysisEngine } from '../src/analysis/engine';
import { sourceAt, type FcsManager } from '../src/analysis/fcs-adapter';
import type { WorkspaceFile } from '../src/analysis/types';
import { hasInlineDiagnostic, matchArmDiagnosticPart, stageHasDiagnostic } from '../src/components/diagnosticDisplay';
import { EXAMPLES } from '../src/workspace/examples';
import { LEGACY_EXAMPLES, legacyWorkspace } from './fixtures/workspaceExamples';
import { definitionGraph } from '../src/graph/definitionGraph';

let analyze: ReturnType<typeof createAnalysisEngine>;
beforeAll(async () => {
  await import('@fable-org/fable-standalone');
  const manager = (globalThis as typeof globalThis & { __FABLE_STANDALONE__: { init(): FcsManager } }).__FABLE_STANDALONE__.init();
  const directory = resolve('node_modules/@fable-org/fable-metadata/lib');
  const assemblies = new Map(readdirSync(directory).filter(name => name.endsWith('.dll') && !name.startsWith('Browser.') && name !== 'Fable.Repl.Lib.dll')
    .map(name => [name, new Uint8Array(readFileSync(resolve(directory, name)))]));
  analyze = createAnalysisEngine(manager, assemblies);
});
function file(content: string, name = 'Domain.fs'): WorkspaceFile { return { name, content }; }

describe('pinned FCS source AST → subset IR', () => {
  it('checks F# types without evaluating the source and retains diagnostic positions/codes', () => {
    const result = analyze([file('module Domain\nlet bad : int = "wrong"\n')], 1);
    expect(result.checker).toBe('fcs');
    expect(result.revision).toBe(1);
    expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({
      source: 'compiler', severity: 'error', code: 'FS0001', range: expect.objectContaining({ fileName: 'Domain.fs', startLine: 2 }),
    })]));
  });

  it('uses AST spans for inline/multiline records, unions, measures and guarded match bodies', () => {
    const source = file(`module Domain
[<Measure>] type usd
type Order = { Id: string; Amount: decimal<usd> }
type State = Draft | Paid of Order
let route state =
    match state with
    | Draft -> "draft"
    | Paid order when order.Amount > 0M<usd> ->
        let label = order.Id
        label
    | Paid _ -> "empty"
`);
    const result = analyze([source], 2);
    expect(result.definitions.map(d => [d.name, d.kind])).toEqual([
      ['usd', 'measure'], ['Order', 'record'], ['State', 'union'], ['route', 'function'],
    ]);
    expect(result.definitions.find(d => d.name === 'Order')?.members).toEqual([
      { name: 'Id', type: 'string' }, { name: 'Amount', type: 'decimal<usd>' },
    ]);
    const route = result.definitions.find(d => d.name === 'route')!;
    expect(route.body?.kind).toBe('match');
    expect(route.body?.arms?.[1].guard).toBe('order.Amount > 0M<usd>');
    expect(route.body?.arms?.[1].body).toContain('let label = order.Id');
    expect(sourceAt(source, route.range)).toContain('let route state =');
    expect(route.signature).toContain('State');
  });

  it('links cross-file type/function uses by compiler identity, not matching names', () => {
    const result = analyze([
      file('module Domain\ntype Order = { Amount: int }\nlet inc x = x + 1\n'),
      file('module Flow\nopen Domain\nlet inc x = x * 2\nlet run (o: Order) = o.Amount |> Domain.inc |> inc\n', 'Flow.fs'),
    ], 3);
    const run = result.definitions.find(d => d.qualifiedName === 'Flow.run')!;
    expect(run.references.sort()).toEqual(['Domain.fs::Domain.Order', 'Domain.fs::Domain.inc', 'Flow.fs::Flow.inc'].sort());
    expect(run.body?.stages?.map(s => s.targetId)).toEqual(['Domain.fs::Domain.Order', 'Domain.fs::Domain.inc', 'Flow.fs::Flow.inc']);
  });

  it('retains both directions of mutual recursion while omitting self references', () => {
    const result = analyze([file(`module Recursive
let rec even n = if n = 0 then true else odd (n - 1)
and odd n = if n = 0 then false else even (n - 1)
let rec count n = if n = 0 then 0 else count (n - 1)
`)], 31);
    expect(result.diagnostics).toEqual([]);
    expect(result.definitions.find(d => d.name === 'even')?.references).toEqual(['Domain.fs::Recursive.odd']);
    expect(result.definitions.find(d => d.name === 'odd')?.references).toEqual(['Domain.fs::Recursive.even']);
    expect(result.definitions.find(d => d.name === 'count')?.references).toEqual([]);
  });

  it('distinguishes function composition from applying a pipeline, preserving partial application', () => {
    const result = analyze([file(`module Domain
let add amount x = x + amount
let double x = x * 2
let composed = add 1 >> double
let applied x = x |> add 1 |> double
`)], 4);
    const composition = result.definitions.find(d => d.name === 'composed')!;
    const pipeline = result.definitions.find(d => d.name === 'applied')!;
    expect(composition.kind).toBe('function');
    expect(composition.body?.kind).toBe('composition');
    expect(composition.body?.stages?.map(s => s.label)).toEqual(['add 1', 'double']);
    expect(pipeline.body?.kind).toBe('pipeline');
    expect(pipeline.body?.stages?.map(s => s.label)).toEqual(['x', 'add 1', 'double']);
    expect(pipeline.body?.stages?.every(s => s.kind === 'application')).toBe(true);
  });

  it('specializes only genuine FSharp.Core Result functions and built-in operators', () => {
    const result = analyze([file(`module Domain
let inc x = x + 1
let accept x = if x > 0 then Ok x else Error "negative"
let railway x = Ok x |> Result.bind accept |> Result.map inc
module Result =
    let map f x = f x
let ordinary x = x |> Result.map inc
let (|>) x f = f x + 100
let shadowed x = x |> inc
`)], 5);
    expect(result.definitions.find(d => d.name === 'railway')?.body?.stages?.map(s => s.kind))
      .toEqual(['application', 'result-bind', 'result-map']);
    expect(result.definitions.find(d => d.name === 'ordinary')?.body?.stages?.map(s => s.kind))
      .toEqual(['application', 'application']);
    expect(result.definitions.find(d => d.name === 'shadowed')?.body?.kind).toBe('expression');
  });

  it('resolves total and partial active-pattern cases across files without confusing same-named cases', () => {
    const patterns = file(`module Patterns
let (|Even|Odd|) (n: int) =
    if n % 2 = 0 then Even else Odd
let (|Positive|_|) (n: int) =
    if n > 0 then Some n else None
let (|AtLeast|_|) (threshold: int) (n: int) =
    if n >= threshold then Some n else None
`, 'Patterns.fs');
    const other = file(`module OtherPatterns
let (|Even|Odd|) (n: int) =
    if n % 2 = 0 then Even else Odd
`, 'OtherPatterns.fs');
    const flow = file(`module Flow
let first value =
    match value with
    | Patterns.Even -> "even"
    | Patterns.Odd -> "odd"
let second value =
    match value with
    | OtherPatterns.Even -> "other even"
    | OtherPatterns.Odd -> "other odd"
let positive value =
    match value with
    | Patterns.Positive n -> n
    | _ -> 0
let minimum value =
    match value with
    | Patterns.AtLeast 10 n -> n
    | _ -> 0
`, 'Flow.fs');
    const result = analyze([patterns, other, flow], 6);
    expect(result.diagnostics).toEqual([]);
    const activePatterns = result.definitions.filter(d => d.kind === 'active-pattern');
    expect(activePatterns).toHaveLength(4);
    const total = activePatterns.find(d => d.qualifiedName === 'Patterns.|Even|Odd|')!;
    const sameNames = activePatterns.find(d => d.qualifiedName === 'OtherPatterns.|Even|Odd|')!;
    const partial = activePatterns.find(d => d.qualifiedName === 'Patterns.|Positive|_|')!;
    const parameterized = activePatterns.find(d => d.qualifiedName === 'Patterns.|AtLeast|_|')!;
    expect(total.activePattern?.partial).toBe(false);
    expect(total.activePattern?.cases.map(c => [c.name, c.index])).toEqual([['Even', 0], ['Odd', 1]]);
    expect(partial.activePattern?.partial).toBe(true);
    expect(partial.activePattern?.cases.map(c => c.name)).toEqual(['Positive']);
    expect(parameterized.activePattern?.partial).toBe(true);
    expect(parameterized.activePattern?.cases.map(c => c.name)).toEqual(['AtLeast']);
    expect(new Set(activePatterns.flatMap(d => d.activePattern!.cases.map(c => c.id))).size).toBe(6);
    for (const definition of activePatterns) {
      const source = definition.range.fileName === patterns.name ? patterns : other;
      for (const c of definition.activePattern!.cases) expect(sourceAt(source, c.range)).toBe(c.name);
    }
    for (const [name, target] of [['first', total], ['second', sameNames], ['positive', partial], ['minimum', parameterized]] as const) {
      const definition = result.definitions.find(d => d.name === name)!;
      expect(definition.references).toContain(target.id);
      expect(definition.activePatternUses?.map(use => use.caseId)).toEqual(target.activePattern!.cases.map(c => c.id));
      expect(definition.activePatternUses?.every(use => use.definitionId === target.id)).toBe(true);
      for (const [index, use] of definition.activePatternUses!.entries()) {
        const arm = definition.body!.arms![index];
        expect(arm.activePatternUses).toEqual([use]);
        expect(sourceAt(flow, use.range)).toBe(`${target.qualifiedName.split('.')[0]}.${target.activePattern!.cases[index].name}`);
      }
    }
    expect(result.definitions.find(d => d.name === 'positive')?.body?.arms?.[1].activePatternUses).toBeUndefined();
    expect(result.definitions.find(d => d.name === 'first')?.references).not.toContain(sameNames.id);
    expect(result.definitions.find(d => d.name === 'second')?.references).not.toContain(total.id);
  });

  it('does not guess an unresolved active-pattern target from an available case name', () => {
    const result = analyze([
      file('module Patterns\nlet (|Positive|_|) (n: int) = if n > 0 then Some n else None\n', 'Patterns.fs'),
      file('module Flow\nlet route value = match value with | Missing.Positive n -> n | _ -> 0\n', 'Flow.fs'),
    ], 6);
    expect(result.diagnostics.some(d => d.source === 'compiler' && d.code === 'FS0039')).toBe(true);
    const route = result.definitions.find(d => d.name === 'route')!;
    const pattern = result.definitions.find(d => d.kind === 'active-pattern')!;
    expect(route.body?.arms?.[0].pattern).toBe('Missing.Positive n');
    expect(route.body?.arms?.[0].activePatternUses).toBeUndefined();
    expect(route.activePatternUses).toBeUndefined();
    expect(route.references).not.toContain(pattern.id);
  });

  it('preserves unsupported active-pattern implementation bodies without discarding case identity', () => {
    const source = file(`module Patterns
let (|SafeDivide|_|) (n: int) =
    try Some (10 / n) with _ -> None
let route value = match value with | SafeDivide n -> n | _ -> 0
`, 'Patterns.fs');
    const result = analyze([source], 6);
    const definition = result.definitions.find(d => d.kind === 'active-pattern')!;
    expect(definition.activePattern?.cases.map(c => c.name)).toEqual(['SafeDivide']);
    expect(definition.body?.kind).toBe('unsupported');
    expect(definition.body?.text).toBe('try Some (10 / n) with _ -> None');
    expect(result.diagnostics.some(d => d.source === 'subset' && d.range.startLine === 3)).toBe(true);
    expect(result.definitions.find(d => d.name === 'route')?.body?.arms?.[0].activePatternUses?.[0].definitionId).toBe(definition.id);
  });

  it('retains unsupported expressions with source-linked explanations rather than impurity claims', () => {
    const result = analyze([file(`module Domain
let attempt x =
    try x / 2 with _ -> 0
let mutable count = 0
`)], 6);
    expect(result.definitions.find(d => d.name === 'attempt')?.body?.kind).toBe('unsupported');
    expect(result.definitions.find(d => d.name === 'count')?.kind).toBe('unsupported');
    expect(result.diagnostics.filter(d => d.source === 'subset')).toHaveLength(2);
    expect(result.diagnostics.filter(d => d.source === 'subset').every(d => d.range.fileName === 'Domain.fs')).toBe(true);
  });

  it('keeps whole unsupported mutable and destructuring bindings, including multiline bodies', () => {
    const source = file(`module Domain
let mutable count =
    let initial = 1
    initial + 2
let (first, second) =
    (10, 20)
`);
    const result = analyze([source], 6);
    const bindings = result.definitions.filter(d => d.kind === 'unsupported');
    expect(bindings).toHaveLength(2);
    expect(bindings[0].body?.text).toBe('let mutable count =\n    let initial = 1\n    initial + 2');
    expect(bindings[1].body?.text).toBe('let (first, second) =\n    (10, 20)');
    for (const binding of bindings) {
      expect(sourceAt(source, binding.range)).toBe(binding.body?.text);
      expect(result.diagnostics.some(d => d.source === 'subset' && d.range.startLine === binding.range.startLine
        && d.range.endLine === binding.range.endLine)).toBe(true);
    }
  });

  it('flags mutable record fields while preserving their type contracts and source anchors', () => {
    const source = file(`module Domain
type Counter = {
    mutable Value: int
    Label: string
}
`);
    const result = analyze([source], 6);
    const counter = result.definitions.find(d => d.name === 'Counter')!;
    expect(counter.kind).toBe('record');
    expect(counter.members).toEqual([{ name: 'Value', type: 'int' }, { name: 'Label', type: 'string' }]);
    const notices = result.diagnostics.filter(d => d.code === 'FSBOARD_MUTABLE_FIELD');
    expect(notices).toHaveLength(1);
    expect(notices[0].message).toContain('mutation behavior is not visualized');
    expect(notices[0].range).toMatchObject({ fileName: 'Domain.fs', startLine: 3, endLine: 3 });
    expect(sourceAt(source, notices[0].range)).toContain('Value: int');
  });

  it('reports missing context and incomplete editing as compiler diagnostics, never a verified state', () => {
    const result = analyze([file('module Domain\nlet run (x: MissingType) =\n    x |>\n')], 7);
    expect(result.diagnostics.some(d => d.source === 'compiler' && d.severity === 'error')).toBe(true);
    expect(JSON.stringify(result)).not.toContain('isExhaustive');
  });

  it('retains the genuine incomplete-match warning even when this bundle cannot format its message', () => {
    const result = analyze([file('module Domain\ntype State = A | B\nlet f x = match x with | A -> 1\n')], 8);
    const warning = result.diagnostics.find(d => d.code === 'FS0025');
    expect(warning?.source).toBe('compiler');
    expect(warning?.severity).toBe('warning');
    expect(warning?.help).toContain('incomplete pattern matching');
    expect(result.definitions.find(d => d.name === 'f')?.body?.arms).toHaveLength(1);
  });

  it('explains the genuine unreachable-rule warning while retaining its source and raw compiler detail', () => {
    const source = file(`module Domain
type State = Draft | Paid
let route (state: State) =
    match state with
    | _ -> 0
    | Paid -> 1
`);
    const result = analyze([source], 8);
    const warning = result.diagnostics.find(d => d.code === 'FS0026');
    expect(warning).toMatchObject({ source: 'compiler', severity: 'warning',
      message: 'The F# compiler reports an unreachable pattern rule.',
      range: { fileName: 'Domain.fs', startLine: 6 } });
    expect(warning?.help).toContain('this pattern rule will never be matched');
    expect(warning?.help).toContain('Original compiler message: internal error:');
    expect(sourceAt(source, warning!.range)).toContain('Paid');
    expect(result.definitions.find(d => d.name === 'route')?.body?.arms?.map(arm => arm.pattern)).toEqual(['_', 'Paid']);
  });

  it('enforces bounded local filenames and source volume', () => {
    expect(() => analyze([file('module A', '../A.fs')], 8)).toThrow('unique local');
    expect(() => analyze([file('x'.repeat(200_001))], 8)).toThrow('200,000');
  });

  it('checks the shipped examples and resolves their designated entry points', () => {
    for (const example of [...EXAMPLES, ...LEGACY_EXAMPLES.filter(e => e.id !== 'guided')]) {
      const result = analyze(example.workspace.files, 9);
      expect(result.diagnostics.filter(d => d.source === 'compiler' && d.severity === 'error'), example.id).toEqual([]);
      expect(result.definitions.some(d => d.qualifiedName === example.workspace.entryPoint), example.id).toBe(true);
      if (example.id === 'patterns') {
        expect(result.diagnostics.filter(d => d.source === 'subset')).toEqual(expect.arrayContaining([
          expect.objectContaining({ code: 'FSBOARD_UNSUPPORTED' }),
        ]));
        expect(result.definitions.find(d => d.name === 'adapterBoundary')?.body?.kind).toBe('unsupported');
      } else {
        expect(result.diagnostics.filter(d => d.source === 'subset'), example.id).toEqual([]);
      }
    }
    const incomplete = legacyWorkspace('guided');
    expect(analyze(incomplete.files, 10).diagnostics.some(d => d.code === 'FS0039')).toBe(true);
    const pricing = legacyWorkspace('pricing');
    const repaired = analyze([incomplete.files[0], pricing.files[1], incomplete.files[1]], 11);
    expect(repaired.diagnostics).toEqual([]);
    expect(repaired.definitions.find(definition => definition.qualifiedName === incomplete.entryPoint)?.references)
      .toEqual(expect.arrayContaining(['Pricing.fs::Pricing.price']));
  });

  it('preserves Review branch order and exact source anchors for the guard and outcomes', () => {
    const workspace = legacyWorkspace('review');
    const review = workspace.files.find(source => source.name === 'Review.fs')!;
    const result = analyze(workspace.files, 11);
    const arms = result.definitions.find(definition => definition.qualifiedName === 'Review.decide')?.body?.arms;
    expect(arms?.map(arm => [arm.pattern, arm.guard, arm.body])).toEqual([
      ['Blocked', undefined, 'Hold'],
      ['Clear', 'order.Discount > 0.12M', 'FinanceReview'],
      ['Clear', undefined, 'Ready'],
    ]);
    expect(arms?.map(arm => sourceAt(review, arm.range))).toEqual([
      'Blocked -> Hold', 'Clear when order.Discount > 0.12M -> FinanceReview', 'Clear -> Ready',
    ]);
    expect(sourceAt(review, arms![1].guardRange!)).toBe('order.Discount > 0.12M');
    expect(arms![1].guardPipe).toBeUndefined();
    expect(sourceAt(review, arms![1].bodyView!.range)).toBe('FinanceReview');
  });

  it('distinguishes the bound threshold of a partial application from the threshold passed directly in a guard', () => {
    const { files } = legacyWorkspace('channel-discounts');
    const approval = files.find(source => source.name === 'Approval.fs')!;
    const policy = files.find(source => source.name === 'DiscountPolicy.fs')!;
    const result = analyze(files, 14);
    expect(result.diagnostics).toEqual([]);
    const decision = result.definitions.find(definition => definition.qualifiedName === 'Approval.decide')!;
    const predicate = result.definitions.find(definition => definition.qualifiedName === 'DiscountPolicy.hasDiscountAbove')!;
    const standard = result.definitions.find(definition => definition.qualifiedName === 'DiscountPolicy.exceedsStandardDiscount')!;
    expect(predicate.signature).toMatch(/threshold\s*:\s*decimal -> order\s*:\s*Order -> bool$/);
    expect(standard.signature).toMatch(/Order -> bool/);
    expect(decision.references).toEqual(expect.arrayContaining([predicate.id, standard.id]));
    const bound = standard.body!.application!;
    expect(bound.callee.targetId).toBe(predicate.id);
    expect(bound.arguments.map(arg => sourceAt(policy, arg.range))).toEqual(['0.12M']);
    const guards = decision.body!.arms!.slice(0, 2).map(arm => arm.guardPipe!);
    expect(guards.map(guard => ({
      input: sourceAt(approval, guard.input.range),
      predicate: guard.predicate.callee.targetId,
      args: guard.predicate.arguments.map(arg => sourceAt(approval, arg.range)),
    }))).toEqual([
      { input: 'order', predicate: standard.id, args: [] },
      { input: 'order', predicate: predicate.id, args: ['0.08M'] },
    ]);

    const shadowed = analyze(files.map(source => source === approval ? {
      ...source, content: source.content.replace('let decide', 'let (|>) x f = f x\n\nlet decide'),
    } : source), 15);
    expect(shadowed.diagnostics).toEqual([]);
    const shadowedArms = shadowed.definitions.find(definition => definition.qualifiedName === 'Approval.decide')!.body!.arms!;
    expect(shadowedArms[0].guard).toBe('(order |> exceedsStandardDiscount)');
    expect(shadowedArms.every(arm => arm.guardPipe === undefined)).toBe(true);
  });

  it('anchors compiler feedback to the pattern and outcome of the invalid Review branch', () => {
    const workspace = legacyWorkspace('review');
    const files = workspace.files.map(source => source.name === 'Review.fs'
      ? { ...source, content: `${source.content.trimEnd()}\n    | None -> Really\n` }
      : source);
    const result = analyze(files, 13);
    const arms = result.definitions.find(definition => definition.qualifiedName === 'Review.decide')!.body!.arms!;
    expect(arms.slice(0, -1).flatMap(arm => result.diagnostics.filter(diagnostic => matchArmDiagnosticPart(arm, diagnostic)))).toEqual([]);
    const badArm = arms.at(-1)!;
    expect(result.diagnostics.map(diagnostic => [diagnostic.code, matchArmDiagnosticPart(badArm, diagnostic)]))
      .toEqual(expect.arrayContaining([
        ['FS0001', 'pattern'], ['FS0026', 'pattern'], ['FS0039', 'outcome'],
      ]));
  });

  it('finds a guard diagnostic after local bindings without attributing binding errors to an arm', () => {
    const workspace = legacyWorkspace('review');
    const files = workspace.files.map(source => source.name === 'Review.fs' ? {
      ...source,
      content: source.content
        .replace('    match order.Credit', '    let marker = UnknownValue\n    let credit = order.Credit\n    match credit')
        .replace('0.12M', 'ThresholdUnknown'),
    } : source);
    const review = files.find(source => source.name === 'Review.fs')!;
    const result = analyze(files, 16);
    const body = result.definitions.find(definition => definition.qualifiedName === 'Review.decide')!.body!;
    const match = body.binding!.continuation.binding!.continuation;
    const guard = result.diagnostics.find(diagnostic => sourceAt(review, diagnostic.range) === 'ThresholdUnknown')!;
    const binding = result.diagnostics.find(diagnostic => sourceAt(review, diagnostic.range) === 'UnknownValue')!;
    expect(hasInlineDiagnostic(body, guard)).toBe(true);
    expect(matchArmDiagnosticPart(match.arms![1], guard)).toBe('guard');
    expect(hasInlineDiagnostic(body, binding)).toBe(false);
  });

  it('attaches an unresolved name in a pipeline to its own stage', () => {
    const workspace = legacyWorkspace('pricing');
    const files = workspace.files.map(source => source.name === 'Workflow.fs' ? {
      ...source, content: source.content.replace('order |> quoteOrder', 'order |> quoteOrder |> test'),
    } : source);
    const workflow = files.find(source => source.name === 'Workflow.fs')!;
    const result = analyze(files, 17);
    const body = result.definitions.find(definition => definition.qualifiedName === 'Workflow.describeOrder')!.body!;
    const error = result.diagnostics.find(diagnostic => diagnostic.code === 'FS0039' && diagnostic.range.fileName === workflow.name)!;
    expect(sourceAt(workflow, error.range)).toBe('test');
    expect(hasInlineDiagnostic(body, error)).toBe(true);
    expect(body.stages!.filter(stage => stageHasDiagnostic(stage, error)).map(stage => stage.label)).toEqual(['test']);
    const chainError = { ...error, range: body.range };
    expect(hasInlineDiagnostic(body, chainError)).toBe(false);
  });

  it('checks the five eShop entry points and projects only the two modeled message handoffs', () => {
    const workspace = legacyWorkspace('eshop-lifecycle');
    const result = analyze(workspace.files, 11);
    expect(result.diagnostics).toEqual([]);
    const stages = workspace.entryPoints!.map(name => result.definitions.find(d => d.qualifiedName === name)!);
    const [submit, grace, stock, payment, fulfilment] = stages;
    expect(stages.every(d => d.annotation?.notes.some(note => note.kind === 'why'))).toBe(true);
    expect(stages.map(d => d.annotation?.title)).toEqual([
      'Place the order', 'Wait for the grace period', 'Check warehouse stock',
      'Settle payment, then deduct stock', 'Ship or cancel the order',
    ]);
    expect(submit.returnsCases?.map(site => site.name)).toEqual([
      'OrderStartedIntegrationEvent', 'OrderStatusChangedToSubmittedIntegrationEvent',
    ]);
    const messages = definitionGraph(result.definitions, false).links.filter(link => link.kind === 'message');
    expect(messages.filter(link => stages.some(stage => stage.id === link.target))).toMatchObject([
      { source: grace.id, target: stock.id, label: 'OrderStatusChangedToAwaitingValidationIntegrationEvent' },
      { source: stock.id, target: payment.id, label: 'OrderStatusChangedToStockConfirmedIntegrationEvent' },
    ]);
    expect(messages).toHaveLength(3);
    expect(messages.find(link => link.source === payment.id)).toMatchObject({
      target: 'OrderLifecycle.fs::OrderLifecycle.catalogDeductionRequest', label: 'OrderStatusChangedToPaidIntegrationEvent',
    });
    expect(stock.body?.arms?.[0].bodyView?.arms?.[0].bodyView?.outcome).toMatchObject({ tone: 'applied', events: [], detail: { text: 'Cancelled' } });
    expect(grace.body?.arms?.[1].bodyView?.outcome).toMatchObject({ tone: 'ignored' });
    expect(fulfilment.body?.arms?.[1].bodyView?.outcome).toMatchObject({ tone: 'rejected', detail: { text: '(CannotShipFrom status)' } });
    const pipeline = result.definitions.find(d => d.name === 'prepareOrderLines')?.body;
    expect(pipeline?.stages?.flatMap(s => s.application?.collection ?? [])).toEqual(['map', 'groupBy', 'map']);
    const edited = workspace.files.map(f => ({ ...f, content: f.content.replace('    | ShipOrder, _ -> Rejected (CannotShipFrom status)\n', '') }));
    expect(analyze(edited, 12).diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'FS0025' })]));
  });

  it('distinguishes identical message spelling by nominal identity and ignores local constructors and matches', () => {
    const result = analyze([file(`module CaseIdentity
module A =
    /// @board message
    type Msg = Message of int
module B =
    /// @board message
    type Msg = Message of int
let produce x = A.Message x
let consume (msg: A.Msg) = match msg with | A.Message n -> n
let other (msg: B.Msg) = match msg with | B.Message n -> n
let local x = match A.Message x with | A.Message n -> n
let discard x = let item = A.Message x in x
/// @board message
type GenericMsg<'a> = GenericMessage of 'a
let sendInt x : GenericMsg<int> = GenericMessage x
let readString (msg: GenericMsg<string>) = match msg with | GenericMessage text -> text
let realError text : Result<int, string> = Error text
type Custom = Error of string
let fakeError text = Error text
module List =
    let map f x = f x
let sameSpelling x = List.map id x
`)], 13);
    expect(result.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const name = (short: string) => result.definitions.find(d => d.name === short)?.id;
    expect(definitionGraph(result.definitions, false).links.filter(link => link.kind === 'message')).toMatchObject([
      { source: name('produce'), target: name('consume'), label: 'Message' },
    ]);
    expect(result.definitions.find(d => d.name === 'sameSpelling')?.body?.application?.collection).toBeUndefined();
    expect(result.definitions.find(d => d.name === 'realError')?.body?.outcome).toMatchObject({ tone: 'rejected' });
    expect(result.definitions.find(d => d.name === 'fakeError')?.body?.outcome).toBeUndefined();
  });

  it('retains structured arguments and bounded nested match pockets without guessing targets', () => {
    const result = analyze([file(`module Pockets
let add n x = x + n
let round x = x
let decide flag value =
    match flag with
    | true -> value |> add 2 |> round
    | false -> match value with | 0 -> 0 | _ -> add 3 value
let callbacks input = input |> Result.bind (fun x -> Ok x)
let full = add 1 2
`)], 50);
    expect(result.diagnostics).toEqual([]);
    const decision = result.definitions.find(d => d.name === 'decide')!.body!;
    expect(decision.subject?.text).toBe('flag');
    expect(decision.arms?.[0].bodyView?.stages?.[1].application?.arguments[0].text).toBe('2');
    expect(decision.arms?.[1].bodyView?.kind).toBe('match');
    const full = result.definitions.find(d => d.name === 'full')!.body!.application!;
    expect(full.arguments.map(arg => arg.text)).toEqual(['1', '2']);
    const callback = result.definitions.find(d => d.name === 'callbacks')!.body!.stages![1].application!.arguments[0];
    expect(callback.targetId).toBeUndefined(); expect(callback.isFunction).toBe(true);
  });

  it('caps nested match expansion and keeps imperative bodies as source fallback', () => {
    const result = analyze([file(`module Boundaries
let nested x = match x with | 0 -> match x with | 0 -> match x with | _ -> 1 | _ -> 2 | _ -> 3
let adapter x =
    let mutable v = x
    v <- v + 1
    v
`)], 51);
    const nested = result.definitions.find(d => d.name === 'nested')!.body!;
    expect(nested.arms?.[0].bodyView?.arms?.[0].bodyView?.kind).toBe('expression');
    expect(result.definitions.find(d => d.name === 'adapter')!.body?.kind).toBe('unsupported');
  });

  it('accepts source scripts but retains ignored #r/#load boundaries without fetching their targets', () => {
    const result = analyze([file(`#r "https://example.invalid/user.dll"
#load "Missing.fsx"
let inc x = x + 1
let composed = inc >> inc
`, 'Shared.fsx')], 11);
    expect(result.definitions.find(d => d.name === 'composed')?.body?.kind).toBe('composition');
    expect(result.diagnostics.filter(d => d.code === 'FSBOARD_REFERENCE_NOT_LOADED')).toHaveLength(2);
    expect(result.definitions.filter(d => d.kind === 'unsupported')).toHaveLength(2);
  });
});
