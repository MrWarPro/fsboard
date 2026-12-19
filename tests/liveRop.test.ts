// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it, beforeAll } from 'vitest';
import { createAnalysisRuntime } from '../src/analysis/engine';
import type { FcsManager } from '../src/analysis/fcs-adapter';
import { liveRopSource } from '../src/analysis/liveRop';
import { executeLiveRop } from '../src/analysis/sandboxRunner';
import { changePromoThreshold, generatePromoFSharp, readPromoThreshold } from '../src/playground/promoFSharp';
import { createBlankPolicyWorkspace, EXAMPLES } from '../src/workspace/examples';

const directory = 'node_modules/@fable-org/fable-metadata/lib';
let runtime: ReturnType<typeof createAnalysisRuntime>;
const file = { name: 'Promo.fs', content: generatePromoFSharp().code };

beforeAll(async () => {
  await import('@fable-org/fable-standalone');
  const manager = (globalThis as typeof globalThis & { __FABLE_STANDALONE__: { init(): FcsManager } }).__FABLE_STANDALONE__.init();
  const assemblies = new Map(readdirSync(directory)
    .filter(name => name.endsWith('.dll') && !name.startsWith('Browser.') && name !== 'Fable.Repl.Lib.dll')
    .map(name => [name, new Uint8Array(readFileSync(`${directory}/${name}`))]));
  runtime = createAnalysisRuntime(manager, assemblies);
}, 15_000);

describe('Live ROP from checked F# source', () => {
  it('recognizes a negated predicate piped from the match input', () => {
    const checked = runtime.analyze([{ name: 'Guard.fs', content: `module Guard
type Request = { Qty: int }
let hasUnits (request: Request) = request.Qty > 0
let decide (request: Request) =
    match request with
    | _ when not (request |> hasUnits) -> "Empty"
    | _ -> "Ready"
` }], 1);
    expect(checked.diagnostics).toEqual([]);
    const decide = checked.definitions.find(d => d.name === 'decide');
    expect(decide?.body?.arms?.[0].guardPipe?.negated).toBe(true);
  });

  it('projects private mechanics and order boundaries, then runs all 17 annotated scenarios', async () => {
    const checked = runtime.analyze([file], 1);
    expect(checked.diagnostics).toEqual([]);
    expect(checked.definitions.filter(d => d.qualifiedName.includes('OrderMechanics')).every(d => d.private)).toBe(true);
    const parseChannel = checked.definitions.find(d => d.name === 'parseChannel');
    const salesChannel = checked.definitions.find(d => d.name === 'salesChannel');
    const orderData = checked.definitions.find(d => d.name === 'orderData');
    expect(salesChannel?.private).toBe(true);
    expect(orderData?.private).toBe(true);
    const validate = checked.definitions.find(d => d.name === 'validateOrder');
    const evaluate = checked.definitions.find(d => d.name === 'evaluatePromoPolicy');
    expect(validate?.body?.subject?.pipeline?.stages?.at(-1)).toMatchObject({ label: 'parseChannel', targetId: parseChannel?.id });
    expect(evaluate?.body?.binding?.continuation.subject?.pipeline?.stages?.at(-1))
      .toMatchObject({ label: 'salesChannel', targetId: salesChannel?.id });
    expect(validate?.body?.arms?.[1].guard).toBe('(input.Qty |> isOutsideRange 1 500)');
    expect(validate?.body?.arms?.[2].guard).toBe('(input |> hasNonPositiveTotal)');
    expect(validate?.annotation?.notes[0].kind).toBe('why');
    const analysis = await runtime.prepareLive([file], checked);
    expect(analysis.live, analysis.liveReason).toBeDefined();
    expect(analysis.live).toMatchObject({
      stages: [{ kind: 'call', inputType: 'OrderInput', successType: 'ValidatedOrder', errorType: 'ValidationError' }, { kind: 'result-map', inputType: 'ValidatedOrder' }], outcomeType: 'PromoDecision', errorType: 'ValidationError',
      featuredSamples: [3, 4, 5, 6, 9, 8],
    });
    const { emittedJs, stages } = analysis.live!;
    const samples = executeLiveRop(emittedJs, stages, { kind: 'samples' });
    expect(samples.ok, samples.error).toBe(true);
    expect(samples.scenarios).toHaveLength(17);
    const results = samples.scenarios!.map(({ input }) => executeLiveRop(emittedJs, stages, { kind: 'scenario', input }));
    expect(results.map(r => r.caseName)).toEqual([
      'AutoApproved', 'AutoApproved', 'InvalidOrder', 'AutoApproved', 'AutoApproved', 'NeedsReview',
      'NeedsReview', 'NeedsReview', 'InvalidOrder', 'AutoApproved', 'NeedsReview', 'AutoApproved',
      'AutoApproved', 'InvalidOrder', 'InvalidOrder', 'InvalidOrder', 'Rejected',
    ]);
    expect(results[2].trace).toEqual({ track: 'Error', stages: [
      { stageId: stages[0].stageId, status: 'error', armIndex: 1 }, { stageId: stages[1].stageId, status: 'bypassed' },
    ] });
    expect(results[4].trace).toEqual({ track: 'Ok', stages: [
      { stageId: stages[0].stageId, status: 'ok', armIndex: 3 }, { stageId: stages[1].stageId, status: 'ok', armIndex: 3 },
    ] });
    expect(results[5].trace?.stages[1].armIndex).toBe(1);
    expect(results[10].trace?.stages[1].armIndex).toBe(2);
    expect(results[11].displayText).toBe('AutoApproved (900)');
    const midpoint = executeLiveRop(emittedJs, stages, { kind: 'scenario',
      input: { Channel: 'Direct', DiscountPct: '0', OrderTotal: '1.005', Qty: 1 } });
    expect(midpoint.displayText).toBe('AutoApproved (1.01)');
    const oversized = executeLiveRop(emittedJs, stages, { kind: 'scenario',
      input: { Channel: 'Direct', DiscountPct: '0', OrderTotal: '79228162514264337593543950336', Qty: 1 } });
    expect(oversized).toMatchObject({ ok: false, error: 'Input field OrderTotal does not match System.Decimal.' });
  }, 15_000);

  it('roundtrips an authored decimal smaller than the runtime exponential notation threshold', async () => {
    const file = { name: 'Precision.fs', content: `module Precision
type Input = { Value: decimal }
type Outcome = NonZero | Zero
let decide (input: Input) : Outcome =
    match input.Value with
    | 0m -> Zero
    | _ -> NonZero
/// @board samples
let samples : (string * Input) list = [ "Tiny", { Value = 0.0000000000000000000000000001m } ]` };
    const analysis = await runtime.prepareLive([file], runtime.analyze([file], 1));
    expect(analysis.live, analysis.liveReason).toBeDefined();
    const { emittedJs, stages } = analysis.live!;
    const samples = executeLiveRop(emittedJs, stages, { kind: 'samples' });
    expect(samples.scenarios?.[0].input).toEqual({ Value: '0.0000000000000000000000000001' });
    expect(executeLiveRop(emittedJs, stages, { kind: 'scenario', input: samples.scenarios?.[0].input }))
      .toMatchObject({ ok: true, caseName: 'NonZero' });
  });

  it('checks the edited source again and improves 14% without changing Partner policy', async () => {
    expect(readPromoThreshold(file.content)).toBe(12);
    const modified = { ...file, content: changePromoThreshold(file.content, 1500) };
    expect(readPromoThreshold(modified.content)).toBe(15);
    const checked = await runtime.prepareLive([modified], runtime.analyze([modified], 2));
    expect(checked.live, checked.liveReason).toBeDefined();
    const { emittedJs, stages } = checked.live!;
    const results = ['Direct', 'Partner'].map(Channel => executeLiveRop(emittedJs, stages, {
      kind: 'scenario', input: { Channel, DiscountPct: Channel === 'Direct' ? '0.14' : '0.1501', OrderTotal: '250', Qty: 3 },
    }));
    expect(results.map(r => r.caseName)).toEqual(['AutoApproved', 'NeedsReview']);
    const direct = executeLiveRop(emittedJs, stages, { kind: 'scenario',
      input: { Channel: 'Direct', DiscountPct: '0.1501', OrderTotal: '250', Qty: 3 } });
    expect(direct.valueJson).toEqual(results[1].valueJson);
    expect(direct.trace?.stages[1].armIndex).toBe(1);
    expect(results[1].trace?.stages[1].armIndex).toBe(2);
  });

  it('reports structured ROP-01..ROP-06 contract violations for invalid shapes, effects, and multi-file input', async () => {
    const nonParam = await runtime.prepareLive(
      [{ ...file, content: file.content.replace('input |> validateOrder |> Result.map evaluatePromoPolicy', 'Unchecked.defaultof<OrderInput> |> validateOrder |> Result.map evaluatePromoPolicy') }],
      runtime.analyze([{ ...file, content: file.content.replace('input |> validateOrder |> Result.map evaluatePromoPolicy', 'Unchecked.defaultof<OrderInput> |> validateOrder |> Result.map evaluatePromoPolicy') }], 3),
    );
    expect(nonParam.live).toBeUndefined();
    expect(nonParam.liveViolations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'ROP-04' })]));

    const noSamples = [{ ...file, content: file.content.replace('    /// @board samples', '    // samples') }];
    const noSamplesRes = await runtime.prepareLive(noSamples, runtime.analyze(noSamples, 3));
    expect(noSamplesRes.live).toBeUndefined();
    expect(noSamplesRes.liveViolations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'ROP-06' })]));

    const lambda = [{ ...file, content: file.content.replace('input |> validateOrder |> Result.map evaluatePromoPolicy', 'input |> validateOrder |> Result.map (fun order -> evaluatePromoPolicy order)') }];
    const lambdaRes = await runtime.prepareLive(lambda, runtime.analyze(lambda, 3));
    expect(lambdaRes.live).toBeUndefined();
    expect(lambdaRes.liveViolations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'ROP-04' })]));

    const effectful = [{ ...file, content: file.content.replace('module OrderPromoPolicy =',
      '    let readFile () = System.IO.File.ReadAllText "order.txt"\n\nmodule OrderPromoPolicy =') }];
    const effects = await runtime.prepareLive(effectful, runtime.analyze(effectful, 4));
    expect(effects.diagnostics).toEqual([]);
    expect(effects.live).toBeUndefined();
    expect(effects.liveReason).toContain('External effect reference');
    expect(effects.liveViolations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'ROP-01' })]));

    const multi = [file, { name: 'Other.fs', content: 'module Other\nlet value = 1' }];
    const multiRes = await runtime.prepareLive(multi, runtime.analyze(multi, 4));
    expect(multiRes.live).toBeUndefined();
    expect(multiRes.liveViolations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'ROP-01' })]));

    const badInput = { name: 'BadInput.fs', content: `module BadInput
type Input = { Tags: string list }
type Decision = OkDecision | AltDecision
let decide (input: Input) : Decision = OkDecision
/// @board samples
let samples : (string * Input) list = [ "A", { Tags = [] } ]` };
    const badInputRes = await runtime.prepareLive([badInput], runtime.analyze([badInput], 4));
    expect(badInputRes.live).toBeUndefined();
    expect(badInputRes.liveViolations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'ROP-03' })]));

    const missingDecide = { name: 'NoDecide.fs', content: `module NoDecide
type Input = { X: int }
let run (input: Input) : int = input.X
/// @board samples
let samples : (string * Input) list = [ "A", { X = 1 } ]` };
    const missingDecideRes = await runtime.prepareLive([missingDecide], runtime.analyze([missingDecide], 4));
    expect(missingDecideRes.live).toBeUndefined();
    expect(missingDecideRes.liveViolations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'ROP-02' })]));
  });

  it('runs a one-stage decision with reflected DU fields and units of measure', async () => {
    const single = { name: 'Credit.fs', content: `module CreditPolicy
[<Measure>] type usd
[<Measure>] type item
type Credit = Clear | Blocked
type Order = { Credit: Credit; Total: decimal<usd>; Qty: int<item> }
type Decision = Hold | Review | Ready
let evaluate (order: Order) : Decision =
    match order.Credit with
    | Blocked -> Hold
    | Clear when order.Total > 100m<usd> && order.Qty > 0<item> -> Review
    | Clear -> Ready
let decide (order: Order) : Decision = order |> evaluate
/// @board samples
let samples : (string * Order) list =
    [ "Heavy", { Credit = Clear; Total = 125m<usd>; Qty = 1<item> } ]` };
    const files = [single];
    const checked = runtime.analyze(files, 5);
    expect(checked.diagnostics).toEqual([]);
    const output = await runtime.prepareLive(files, checked);
    expect(output.live, output.liveReason).toBeDefined();
    const { emittedJs, stages, inputFields } = output.live!;
    expect(stages).toMatchObject([{ kind: 'call', inputType: 'Order', successType: 'Decision' }]);
    expect(inputFields).toEqual([
      { name: 'Credit', type: 'Credit', cases: ['Clear', 'Blocked'] },
      { name: 'Total', type: 'decimal<usd>' }, { name: 'Qty', type: 'int<item>' },
    ]);
    const input = executeLiveRop(emittedJs, stages, { kind: 'samples' }).scenarios?.[0].input;
    expect(input).toEqual({ Credit: { case: 'Clear' }, Total: '125', Qty: 1 });
    expect(executeLiveRop(emittedJs, stages, { kind: 'scenario', input })).toMatchObject({
      caseName: 'Review', valueJson: { case: 'Review' }, trace: {
        track: 'Decision', stages: [{ stageId: stages[0].stageId, status: 'ok', armIndex: 1 }],
      },
    });
    const run = (Credit: unknown, Qty = 1) => executeLiveRop(emittedJs, stages, { kind: 'scenario', input: { ...input, Credit, Qty } });
    expect(run('Blocked').caseName).toBe('Hold');
    expect(run({ case: 'Unknown' }).error).toContain('Credit needs one of: Clear, Blocked');
    expect(run({ case: 'Clear', fields: [] }).ok).toBe(false);
    expect(run('Clear', 1.5).ok).toBe(false);

    const direct = { ...single, content: single.content.replace('order |> evaluate', 'evaluate order') };
    const directOutput = await runtime.prepareLive([direct], runtime.analyze([direct], 6));
    expect(directOutput.live?.stages[0].targetId).toBe(stages[0].targetId);
  }, 15_000);

  it('records arm indices at every stage and bypasses only the stages after the first error', async () => {
    const railway = { name: 'Railway.fs', content: `module Railway
type Input = { Product: string; Qty: int }
type Invalid = UnknownProduct | InvalidQuantity | NoStock
type Accepted = Confirmed | Waiting
type ProductChecked = private ProductChecked of Input
let checkProduct (input: Input) : Result<ProductChecked, Invalid> =
    match input.Product with
    | "" -> Error UnknownProduct
    | _ -> Ok (ProductChecked input)
let checkQuantity (product: ProductChecked) : Result<Input, Invalid> =
    let (ProductChecked input) = product
    match input.Qty with
    | 0 -> Error InvalidQuantity
    | _ -> Ok input
let finalize (input: Input) : Result<Accepted, Invalid> =
    match input.Product with
    | "reserved" -> Error NoStock
    | "backlog" -> Ok Waiting
    | _ -> Ok Confirmed
let decide (input: Input) : Result<Accepted, Invalid> =
    input |> checkProduct |> Result.bind checkQuantity |> Result.bind finalize
/// @board samples
let samples : (string * Input) list = ["Valid", { Product = "paper"; Qty = 2 }]` };
    const files = [railway];
    const checked = runtime.analyze(files, 7);
    expect(checked.diagnostics).toEqual([]);
    const output = await runtime.prepareLive(files, checked);
    expect(output.live, output.liveReason).toBeDefined();
    const { emittedJs, stages } = output.live!;
    expect(stages.map(stage => stage.kind)).toEqual(['call', 'result-bind', 'result-bind']);
    const run = (Product: string, Qty: number) => executeLiveRop(emittedJs, stages, { kind: 'scenario', input: { Product, Qty } });
    for (const [product, qty, expectedCase, expected] of [
      ['', 0, 'UnknownProduct', [['error', 0], ['bypassed', undefined], ['bypassed', undefined]]],
      ['paper', 0, 'InvalidQuantity', [['ok', 1], ['error', 0], ['bypassed', undefined]]],
      ['reserved', 2, 'NoStock', [['ok', 1], ['ok', 1], ['error', 0]]],
      ['backlog', 2, 'Waiting', [['ok', 1], ['ok', 1], ['ok', 1]]],
    ] as const) {
      const result = run(product, qty);
      expect(result.caseName, result.error).toBe(expectedCase);
      expect(result.trace?.stages.map(stage => [stage.status, stage.armIndex])).toEqual(expected);
      expect(JSON.stringify(result)).not.toContain('ProductChecked');
    }
    // Simulate an instrumentation range mismatch without changing the checked source.
    const imprecise = structuredClone(checked);
    const range = imprecise.definitions.find(d => d.name === 'checkProduct')!.body!.arms![0].bodyView!.range;
    range.startColumn += 1;
    const candidate = liveRopSource(railway, imprecise);
    expect(candidate.ok).toBe(true);
    if (candidate.ok) expect(candidate.tracedFile).toBeDefined();
    const retried = await runtime.prepareLive(files, imprecise);
    expect(retried.live, retried.liveReason).toBeDefined();
    const fallback = executeLiveRop(retried.live!.emittedJs, stages, { kind: 'scenario', input: { Product: 'paper', Qty: 2 } });
    expect(fallback.caseName).toBe('Confirmed');
    expect(fallback.trace?.stages.map(stage => stage.armIndex)).toEqual([1, 1, undefined]);
  }, 15_000);

  it('changes only the pending over-limit outcome when applying the guided refund edit', async () => {
    const { workspace, tryIt } = EXAMPLES.find(e => e.id === 'partial-refund')!;
    const experiment = tryIt.experiment!;
    const source = workspace.files[0];
    expect(source.content.split(tryIt.find)).toHaveLength(2);
    const outcomes = async (content: string) => {
      const files = [{ ...source, content }];
      const checked = await runtime.prepareLive(files, runtime.analyze(files, 8));
      expect(checked.live, checked.liveReason).toBeDefined();
      const { emittedJs, stages } = checked.live!;
      const samples = executeLiveRop(emittedJs, stages, { kind: 'samples' }).scenarios!;
      return samples.map(({ label, input }) => {
        const result = executeLiveRop(emittedJs, stages, { kind: 'scenario', input });
        expect(result.ok, label).toBe(true);
        return { label, input, outcome: result.caseName };
      });
    };
    const before = await outcomes(source.content);
    const after = await outcomes(source.content.replace(tryIt.find, experiment.replacement));
    expect(before.find(s => s.label === experiment.scenario)?.outcome).toBe('Rejected');
    expect(after).toEqual(before.map(s => s.label === experiment.scenario ? { ...s, outcome: 'Frozen' } : s));
  }, 15_000);

  it('runs each curated live sample', async () => {
    const expected: Record<string, string[]> = {
      review: ['Ready', 'Ready', 'FinanceReview', 'Hold'],
      validation: ['Accepted', 'MissingProduct', 'InvalidQuantity', 'MissingProduct', 'Accepted', 'InvalidQuantity'],
      'partial-refund': ['Approved', 'Frozen', 'Rejected', 'Rejected', 'Rejected', 'InvalidAmounts', 'InvalidAmounts'],
      'saas-plan-change': [
        'ImmediateUpgradeCharged',
        'RequiresPoApproval',
        'DowngradeScheduled',
        'DowngradeOrSeatCapBlocked',
        'AnnualEarlyTerminationFee',
        'RejectedChange',
        'DowngradeOrSeatCapBlocked',
        'ImmediateUpgradeCharged',
        'ImmediateUpgradeCharged',
        'CancelAtPeriodEnd',
        'CancelAtPeriodEnd',
        'AnnualEarlyTerminationFee',
        'AnnualEarlyTerminationFee',
        'DowngradeScheduled',
        'DowngradeScheduled',
        'RejectedChange',
        'RejectedChange',
        'RejectedChange',
        'RejectedChange',
        'RejectedChange',
        'RejectedChange',
      ],
      'pr-release-gate': [
        'AutoSquashMerge',
        'StandardMerge',
        'StagedMigrationMerge',
        'FastTrackMerge',
        'BlockedByFreeze',
        'RejectedPr',
        'RejectedPr',
        'AutoSquashMerge',
        'StandardMerge',
        'AwaitingReviewers',
        'StandardMerge',
        'RejectedPr',
        'RejectedPr',
        'RejectedPr',
        'AwaitingReviewers',
        'AwaitingReviewers',
        'HotfixBlocked',
        'HotfixBlocked',
        'AwaitingDbaReview',
        'AwaitingReviewers',
        'FastTrackMerge',
        'AwaitingDbaReview',
        'AwaitingReviewers',
        'StagedMigrationMerge',
      ],
    };
    for (const { id, workspace } of EXAMPLES.filter(example => example.id !== 'advent-promo-policy')) {
      const { files } = workspace;
      const checked = await runtime.prepareLive(files, runtime.analyze(files, 8));
      expect(checked.diagnostics, id).toEqual([]);
      expect(checked.live, checked.liveReason).toBeDefined();
      const { emittedJs, stages } = checked.live!;
      const samples = executeLiveRop(emittedJs, stages, { kind: 'samples' }).scenarios!;
      const results = samples.map(({ input }) => executeLiveRop(emittedJs, stages, { kind: 'scenario', input }));
      expect(results.map(result => result.caseName), id).toEqual(expected[id]);
      if (id === 'partial-refund') {
        const statuses = (label: string) => results[samples.findIndex(s => s.label === label)].trace?.stages.map(s => s.status);
        expect(statuses('$70 · Pending')).toEqual(['ok', 'error', 'bypassed']);
        expect(statuses('$75 · Pending')).toEqual(['error', 'bypassed', 'bypassed']);
      }
    }
  }, 15_000);

  it('allows pure [a .. b] range expressions and executes multi-way DU router stages', async () => {
    const multiWay = {
      name: 'TriageRouter.fs',
      content: `module TriageRouter

type OrderInput = { Amount: decimal; Vip: bool }
type Route = FastTrack of OrderInput | ManualEscalation of OrderInput | Invalid of string
type FinalDecision = AutoApproved | ExecutiveSignOff | FinanceReview | Rejected of string

module private Helpers =
    let tiers (count: int) = [ 1 .. count ]

let triageOrder (input: OrderInput) : Route =
    match input.Amount with
    | a when a <= 0m -> Invalid "Amount must be positive"
    | a when input.Vip && a <= 500m -> FastTrack input
    | _ -> ManualEscalation input

let priceFastTrack (order: OrderInput) : FinalDecision =
    match order.Amount with
    | a when a <= 100m -> AutoApproved
    | _ -> ExecutiveSignOff

let routeEscalation (order: OrderInput) : FinalDecision =
    match order.Amount with
    | a when a > 1000m -> ExecutiveSignOff
    | _ -> FinanceReview

let decide (input: OrderInput) : FinalDecision =
    match input |> triageOrder with
    | FastTrack order -> order |> priceFastTrack
    | ManualEscalation order -> order |> routeEscalation
    | Invalid reason -> Rejected reason

/// @board samples
let samples : (string * OrderInput) list =
    [ ("Tier probe", { Amount = decimal (Helpers.tiers 3 |> List.sum); Vip = true })
      ("Escalate finance", { Amount = 750m; Vip = false })
      ("Invalid zero", { Amount = 0m; Vip = false }) ]`,
    };
    const checked = runtime.analyze([multiWay], 9);
    expect(checked.diagnostics).toEqual([]);
    const output = await runtime.prepareLive([multiWay], checked);
    expect(output.live, output.liveReason).toBeDefined();
    const { emittedJs, stages } = output.live!;
    expect(stages.map(s => ({ kind: s.kind, column: s.column, routeCase: s.routeCase }))).toEqual([
      { kind: 'call', column: 0, routeCase: undefined },
      { kind: 'du-branch', column: 1, routeCase: 'FastTrack' },
      { kind: 'du-branch', column: 1, routeCase: 'ManualEscalation' },
    ]);
    expect(stages[0].routes).toEqual([
      { caseName: 'FastTrack', targetStageIndex: 1 },
      { caseName: 'ManualEscalation', targetStageIndex: 2 },
      { caseName: 'Invalid', outcomeCase: 'Rejected' },
    ]);

    const s = executeLiveRop(emittedJs, stages, { kind: 'samples' });
    expect(s.ok, s.error).toBe(true);
    const runs = s.scenarios!.map(({ input }) => executeLiveRop(emittedJs, stages, { kind: 'scenario', input }));
    expect(runs.map(r => r.caseName)).toEqual(['AutoApproved', 'FinanceReview', 'Rejected']);
    expect(runs[0].trace).toEqual({
      track: 'Decision',
      stages: [
        { stageId: stages[0].stageId, status: 'ok', armIndex: 1, routedCase: 'FastTrack' },
        { stageId: stages[1].stageId, status: 'ok', armIndex: 0 },
        { stageId: stages[2].stageId, status: 'bypassed' },
      ],
    });
    expect(runs[1].trace).toEqual({
      track: 'Decision',
      stages: [
        { stageId: stages[0].stageId, status: 'ok', armIndex: 2, routedCase: 'ManualEscalation' },
        { stageId: stages[1].stageId, status: 'bypassed' },
        { stageId: stages[2].stageId, status: 'ok', armIndex: 1 },
      ],
    });
    expect(runs[2].trace).toEqual({
      track: 'Decision',
      stages: [
        { stageId: stages[0].stageId, status: 'ok', armIndex: 0, routedCase: 'Invalid' },
        { stageId: stages[1].stageId, status: 'bypassed' },
        { stageId: stages[2].stageId, status: 'bypassed' },
      ],
    });
  }, 15_000);

  it('supports arbitrary-length pipelines, gates before routers, multi-step DU branches, and nested DU routers', async () => {
    const pure4Stage = {
      name: 'PureFour.fs',
      content: `module PureFour
type Input = { Score: int }
type Step1 = { Score: int; Normalized: int }
type Step2 = { Adjusted: int }
type Step3 = { Tier: string; Adjusted: int }
type Outcome = Reject | Review | Approve of string

let normalize (input: Input) : Step1 =
    match input.Score with
    | s when s < 0 -> { Score = s; Normalized = 0 }
    | s -> { Score = s; Normalized = s }

let weight (s: Step1) : Step2 =
    match s.Normalized with
    | n when n > 100 -> { Adjusted = 100 }
    | n -> { Adjusted = n }

let classify (s: Step2) : Step3 =
    match s.Adjusted with
    | a when a >= 80 -> { Tier = "Gold"; Adjusted = a }
    | a -> { Tier = "Standard"; Adjusted = a }

let finalize (s: Step3) : Outcome =
    match s.Adjusted with
    | a when a < 40 -> Reject
    | a when a < 70 -> Review
    | _ -> Approve s.Tier

let decide (input: Input) : Outcome =
    input |> normalize |> weight |> classify |> finalize

/// @board samples
let samples : (string * Input) list = [ ("High", { Score = 90 }); ("Low", { Score = 20 }) ]`,
    };
    const p4 = await runtime.prepareLive([pure4Stage], runtime.analyze([pure4Stage], 10));
    expect(p4.live, p4.liveReason).toBeDefined();
    expect(p4.live!.stages.map(s => ({ col: s.column, next: s.nextStageIndex }))).toEqual([
      { col: 0, next: 1 },
      { col: 1, next: 2 },
      { col: 2, next: 3 },
      { col: 3, next: undefined },
    ]);
    const p4Samples = executeLiveRop(p4.live!.emittedJs, p4.live!.stages, { kind: 'samples' }).scenarios!;
    expect(p4Samples.map(({ input }) => executeLiveRop(p4.live!.emittedJs, p4.live!.stages, { kind: 'scenario', input }).caseName))
      .toEqual(['Approve', 'Reject']);

    const gateThenRouter = {
      name: 'GateRouterMultiBranch.fs',
      content: `module GateRouterMultiBranch
type Input = { Amount: decimal; Risk: int; KnownDevice: bool }
type GateError = | InvalidAmount
type SafeInput = { Amount: decimal; Risk: int; KnownDevice: bool }
type Route = Fast of SafeInput | StepUp of SafeInput | HardDeny
type Decision = AutoApprove | DeviceCheckOk | StepUpRequired | Denied

let validateAmount (input: Input) : Result<SafeInput, GateError> =
    match input.Amount with
    | a when a <= 0m -> Error InvalidAmount
    | _ -> Ok { Amount = input.Amount; Risk = input.Risk; KnownDevice = input.KnownDevice }

let triage (safe: SafeInput) : Route =
    match safe.Risk with
    | r when r >= 90 -> HardDeny
    | r when r >= 50 -> StepUp safe
    | _ -> Fast safe

let fastApprove (safe: SafeInput) : Result<Decision, GateError> =
    match safe.Amount with
    | _ -> Ok AutoApprove

let checkDevice (safe: SafeInput) : SafeInput =
    match safe.KnownDevice with
    | true -> safe
    | false -> safe

let evaluate3DS (safe: SafeInput) : Result<Decision, GateError> =
    match safe.KnownDevice with
    | true -> Ok DeviceCheckOk
    | false -> Ok StepUpRequired

let decide (input: Input) : Result<Decision, GateError> =
    match input |> validateAmount with
    | Error e -> Error e
    | Ok safe ->
        match safe |> triage with
        | Fast s -> s |> fastApprove
        | StepUp s -> s |> checkDevice |> evaluate3DS
        | HardDeny -> Ok Denied

/// @board samples
let samples : (string * Input) list =
    [ ("Invalid", { Amount = 0m; Risk = 10; KnownDevice = true })
      ("Fast", { Amount = 50m; Risk = 20; KnownDevice = true })
      ("StepUp", { Amount = 50m; Risk = 60; KnownDevice = false })
      ("HardDeny", { Amount = 50m; Risk = 95; KnownDevice = true }) ]`,
    };
    const gateRes = await runtime.prepareLive([gateThenRouter], runtime.analyze([gateThenRouter], 11));
    expect(gateRes.live, gateRes.liveReason).toBeDefined();
    const gStages = gateRes.live!.stages;
    expect(gStages.map(s => ({ col: s.column, next: s.nextStageIndex, routeCase: s.routeCase, routes: s.routes }))).toEqual([
      { col: 0, next: 1, routeCase: undefined, routes: undefined },
      {
        col: 1,
        next: undefined,
        routeCase: undefined,
        routes: [
          { caseName: 'Fast', targetStageIndex: 2 },
          { caseName: 'StepUp', targetStageIndex: 3 },
          { caseName: 'HardDeny', outcomeCase: 'Denied' },
        ],
      },
      { col: 2, next: undefined, routeCase: 'Fast', routes: undefined },
      { col: 2, next: 4, routeCase: 'StepUp', routes: undefined },
      { col: 3, next: undefined, routeCase: undefined, routes: undefined },
    ]);
    const gSamples = executeLiveRop(gateRes.live!.emittedJs, gStages, { kind: 'samples' }).scenarios!;
    const gRuns = gSamples.map(({ input }) => executeLiveRop(gateRes.live!.emittedJs, gStages, { kind: 'scenario', input }));
    expect(gRuns.map(r => r.caseName)).toEqual(['InvalidAmount', 'AutoApprove', 'StepUpRequired', 'Denied']);
    expect(gRuns[0].trace?.stages.map(s => s.status)).toEqual(['error', 'bypassed', 'bypassed', 'bypassed', 'bypassed']);
    expect(gRuns[2].trace?.stages.map(s => s.status)).toEqual(['ok', 'ok', 'bypassed', 'ok', 'ok']);
    expect(gRuns[3].trace?.stages.map(s => s.status)).toEqual(['ok', 'ok', 'bypassed', 'bypassed', 'bypassed']);

    const nestedRouter = {
      name: 'NestedRouter.fs',
      content: `module NestedRouter
type Input = { A: int; B: int }
type L1 = GoL2 of Input | Exit1
type L2 = Leaf of Input | Exit2
type Decision = Done | Stopped1 | Stopped2

let route1 (input: Input) : L1 =
    match input.A with
    | a when a <= 0 -> Exit1
    | _ -> GoL2 input

let route2 (input: Input) : L2 =
    match input.B with
    | b when b <= 0 -> Exit2
    | _ -> Leaf input

let finish (input: Input) : Decision =
    match input.A + input.B with
    | _ -> Done

let decide (input: Input) : Decision =
    match input |> route1 with
    | Exit1 -> Stopped1
    | GoL2 x ->
        match x |> route2 with
        | Exit2 -> Stopped2
        | Leaf y -> y |> finish

/// @board samples
let samples : (string * Input) list =
    [ ("Done", { A = 1; B = 2 })
      ("Stop2", { A = 1; B = 0 })
      ("Stop1", { A = 0; B = 2 }) ]`,
    };
    const nestRes = await runtime.prepareLive([nestedRouter], runtime.analyze([nestedRouter], 12));
    expect(nestRes.live, nestRes.liveReason).toBeDefined();
    expect(nestRes.live!.stages.map(s => ({ col: s.column, routes: s.routes }))).toEqual([
      { col: 0, routes: [{ caseName: 'Exit1', outcomeCase: 'Stopped1' }, { caseName: 'GoL2', targetStageIndex: 1 }] },
      { col: 1, routes: [{ caseName: 'Exit2', outcomeCase: 'Stopped2' }, { caseName: 'Leaf', targetStageIndex: 2 }] },
      { col: 2, routes: undefined },
    ]);
    const nSamples = executeLiveRop(nestRes.live!.emittedJs, nestRes.live!.stages, { kind: 'samples' }).scenarios!;
    const nRuns = nSamples.map(({ input }) => executeLiveRop(nestRes.live!.emittedJs, nestRes.live!.stages, { kind: 'scenario', input }));
    expect(nRuns.map(r => r.caseName)).toEqual(['Done', 'Stopped2', 'Stopped1']);
  }, 20_000);

  it('rejects unverified payload bindings/transforms/rewrites and preserves Result/Ok/Error exit parity', async () => {
    const checkViolates = async (content: string, seq: number, rule = 'ROP-04') => {
      const f = { name: `Neg${seq}.fs`, content };
      const res = await runtime.prepareLive([f], runtime.analyze([f], 20 + seq));
      expect(res.live, content).toBeUndefined();
      expect(res.liveViolations).toEqual(expect.arrayContaining([expect.objectContaining({ rule })]));
    };

    // Transformed branch argument, fieldless literal, tuple splat, OR-pattern, and rewritten gate error
    await checkViolates(`module Neg1
type Input = { N: int }
type Route = A of Input | B of Input | Fieldless
type Decision = Paid of int
let route (i: Input) : Route = A i
let finish (i: Input) : Decision = match i.N with | n -> Paid n
let decide (i: Input) : Decision =
    match i |> route with
    | A x -> { N = x.N + 10 } |> finish
    | B x -> x |> finish
    | Fieldless -> Paid 0
/// @board samples
let samples : (string * Input) list = [ "1", { N = 1 } ]`, 1);

    await checkViolates(`module Neg2
type Input = { N: int }
type Route = A of Input | Fieldless
type Decision = Paid of int
let route (i: Input) : Route = Fieldless
let finish (i: Input) : Decision = match i.N with | n -> Paid n
let decide (i: Input) : Decision =
    match i |> route with
    | A x -> x |> finish
    | Fieldless -> finish { N = 7 }
/// @board samples
let samples : (string * Input) list = [ "1", { N = 1 } ]`, 2);

    await checkViolates(`module Neg3
type Input = { N: int }
type Route = Pair of int * int | Done
type Decision = Paid of int
let route (i: Input) : Route = Pair (i.N, 2)
let finish (n: int) : Decision = match n with | x -> Paid x
let decide (i: Input) : Decision =
    match i |> route with
    | Pair (a, b) -> a |> finish
    | Done -> Paid 0
/// @board samples
let samples : (string * Input) list = [ "1", { N = 1 } ]`, 3);

    await checkViolates(`module Neg4
type Input = { N: int }
type Route = A of Input | B of Input
type Decision = Paid of int
let route (i: Input) : Route = A i
let finish (i: Input) : Decision = match i.N with | n -> Paid n
let decide (i: Input) : Decision =
    match i |> route with
    | A x | B x -> x |> finish
/// @board samples
let samples : (string * Input) list = [ "1", { N = 1 } ]`, 4);

    await checkViolates(`module Neg5
type Input = { N: int }
type Err = Original of int | Rewritten of int
type Decision = Paid of int
let gate (i: Input) : Result<Input, Err> = match i.N with | n when n < 0 -> Error (Original n) | _ -> Ok i
let finish (i: Input) : Result<Decision, Err> = match i.N with | n -> Ok (Paid n)
let decide (i: Input) : Result<Decision, Err> =
    match i |> gate with
    | Error _ -> Error (Rewritten -9)
    | Ok ok -> ok |> finish
/// @board samples
let samples : (string * Input) list = [ "1", { N = -1 } ]`, 5);

    // Verified Ok-wrapper parity (pipe |> Ok and Ok (...) without prior gate)
    const pipeOk = {
      name: 'PipeOk.fs',
      content: `module PipeOk
type Input = { N: int }
type Err = | Bad
type Decision = Paid of int
let finish (i: Input) : Decision = match i.N with | n -> Paid n
let decide (i: Input) : Result<Decision, Err> = i |> finish |> Ok
/// @board samples
let samples : (string * Input) list = [ "1", { N = 1 } ]`,
    };
    const rPipeOk = await runtime.prepareLive([pipeOk], runtime.analyze([pipeOk], 30));
    expect(rPipeOk.live, rPipeOk.liveReason).toBeDefined();
    const resPipeOk = executeLiveRop(rPipeOk.live!.emittedJs, rPipeOk.live!.stages, { kind: 'scenario', input: { N: 1 } });
    expect(resPipeOk).toMatchObject({
      ok: true,
      caseName: 'Paid',
      valueJson: { case: 'Ok', fields: [{ case: 'Paid', fields: [1] }] },
      trace: { track: 'Ok', stages: [{ status: 'ok', armIndex: 0 }] },
    });

    // Router without prior Result stage returning Ok/Error exits + Ok (...) branch wrapping
    const routerResultNoGate = {
      name: 'RouterResultNoGate.fs',
      content: `module RouterResultNoGate
type Input = { N: int }
type Err = Denied | Empty
type Route = DirectPass of Input | DirectErr | WrappedBranch of Input
type Decision = Approved of int | Branched of int
let route (i: Input) : Route =
    match i.N with
    | n when n < 0 -> DirectErr
    | n when n = 0 -> DirectPass i
    | _ -> WrappedBranch i
let finish (i: Input) : Decision = match i.N with | n -> Branched (n + 5)
let decide (i: Input) : Result<Decision, Err> =
    match route (i) with
    | DirectPass _ -> Ok (Approved 1)
    | DirectErr -> Error Denied
    | WrappedBranch x -> Ok (finish x)
/// @board samples
let samples : (string * Input) list = [ "Zero", { N = 0 }; "Neg", { N = -1 }; "Pos", { N = 4 } ]`,
    };
    const rNoGate = await runtime.prepareLive([routerResultNoGate], runtime.analyze([routerResultNoGate], 31));
    expect(rNoGate.live, rNoGate.liveReason).toBeDefined();
    const noGateSamples = executeLiveRop(rNoGate.live!.emittedJs, rNoGate.live!.stages, { kind: 'samples' }).scenarios!;
    const noGateRuns = noGateSamples.map(({ input }) => executeLiveRop(rNoGate.live!.emittedJs, rNoGate.live!.stages, { kind: 'scenario', input }));
    expect(noGateRuns[0]).toMatchObject({
      caseName: 'Approved',
      valueJson: { case: 'Ok', fields: [{ case: 'Approved', fields: [1] }] },
      trace: { track: 'Ok', stages: [{ status: 'ok', armIndex: 1, routedCase: 'DirectPass' }, { status: 'bypassed' }] },
    });
    expect(noGateRuns[1]).toMatchObject({
      caseName: 'Denied',
      valueJson: { case: 'Error', fields: [{ case: 'Denied' }] },
      trace: { track: 'Error', stages: [{ status: 'ok', armIndex: 0, routedCase: 'DirectErr' }, { status: 'bypassed' }] },
    });
    expect(noGateRuns[2]).toMatchObject({
      caseName: 'Branched',
      valueJson: { case: 'Ok', fields: [{ case: 'Branched', fields: [9] }] },
      trace: { track: 'Ok', stages: [{ status: 'ok', armIndex: 2, routedCase: 'WrappedBranch' }, { status: 'ok', armIndex: 0 }] },
    });

    // Direct non-Result union literally named Ok/Error + private-helper fallback + direct gate Ok exit + fieldless original input
    const literalUnionAndHelpers = {
      name: 'LiteralUnion.fs',
      content: `module LiteralUnion
type Input = { N: int }
type Route = UseSelf | WrapLiteral
type CustomOutcome = Ok of int | Error of string
let route (i: Input) : Route =
    match i.N with
    | n when n > 0 -> UseSelf
    | _ -> WrapLiteral
let finish (i: Input) : CustomOutcome = match i.N with | n -> Ok (n * 2)
let decide (i: Input) : CustomOutcome =
    match i |> route with
    | UseSelf -> (i) |> finish
    | WrapLiteral -> Error "custom"
/// @board samples
let samples : (string * Input) list = [ "Pos", { N = 3 }; "Zero", { N = 0 } ]`,
    };
    const rLit = await runtime.prepareLive([literalUnionAndHelpers], runtime.analyze([literalUnionAndHelpers], 32));
    expect(rLit.live, rLit.liveReason).toBeDefined();
    const litRuns = executeLiveRop(rLit.live!.emittedJs, rLit.live!.stages, { kind: 'samples' }).scenarios!
      .map(({ input }) => executeLiveRop(rLit.live!.emittedJs, rLit.live!.stages, { kind: 'scenario', input }));
    expect(litRuns[0]).toMatchObject({ caseName: 'Ok', valueJson: { case: 'Ok', fields: [6] }, trace: { track: 'Decision' } });
    expect(litRuns[1]).toMatchObject({ caseName: 'Error', valueJson: { case: 'Error', fields: ['custom'] }, trace: { track: 'Decision' } });

    const privateFallback = {
      name: 'PrivateFallback.fs',
      content: `module PrivateFallback
type Input = { N: int }
type Decision = High | Low
let private classify (i: Input) : Decision =
    match i.N with
    | n when n >= 10 -> High
    | _ -> Low
let decide (i: Input) : Decision = classify (i)
/// @board samples
let samples : (string * Input) list = [ "High", { N = 12 } ]`,
    };
    const rPriv = await runtime.prepareLive([privateFallback], runtime.analyze([privateFallback], 33));
    expect(rPriv.live, rPriv.liveReason).toBeDefined();
    expect(executeLiveRop(rPriv.live!.emittedJs, rPriv.live!.stages, { kind: 'scenario', input: { N: 12 } }))
      .toMatchObject({ caseName: 'High', trace: { track: 'Decision', stages: [{ status: 'ok' }] } });

    const directGateOk = {
      name: 'DirectGateOk.fs',
      content: `module DirectGateOk
type Input = { N: int }
type Err = | Bad
type Decision = Idle | Active
let gate (i: Input) : Result<Input, Err> =
    match i.N with
    | n when n < 0 -> Error Bad
    | _ -> Ok i
let decide (i: Input) : Result<Decision, Err> =
    match i |> gate with
    | Error e -> Error e
    | Ok _ -> Ok Idle
/// @board samples
let samples : (string * Input) list = [ "Ok", { N = 1 }; "Err", { N = -1 } ]`,
    };
    const rDirectGate = await runtime.prepareLive([directGateOk], runtime.analyze([directGateOk], 34));
    expect(rDirectGate.live, rDirectGate.liveReason).toBeDefined();
    const dgRuns = executeLiveRop(rDirectGate.live!.emittedJs, rDirectGate.live!.stages, { kind: 'samples' }).scenarios!
      .map(({ input }) => executeLiveRop(rDirectGate.live!.emittedJs, rDirectGate.live!.stages, { kind: 'scenario', input }));
    expect(dgRuns[0]).toMatchObject({ caseName: 'Idle', valueJson: { case: 'Ok', fields: [{ case: 'Idle' }] }, trace: { track: 'Ok' } });
    expect(dgRuns[1]).toMatchObject({ caseName: 'Bad', valueJson: { case: 'Error', fields: [{ case: 'Bad' }] }, trace: { track: 'Error' } });
  }, 20_000);

  it('rejects tuple forwarding, nested Results, and opaque calls in decide', async () => {
    const fixtures = [
      ['TuplePayload', 'Decision', 'match i |> pair with\n    | Pair x -> finishPair x\n    | Stop -> Idle', 'tuple or multiple fields'],
      ['StructTuplePayload', 'Decision', 'match i |> structPair with\n    | Packed x -> finishStruct x\n    | Halt -> Idle', 'tuple or multiple fields'],
      ['WrappedRailway', 'Result<Result<Decision, Err>, Err>', 'i |> gate |> Result.map finish |> Ok', 'another `Result`'],
      ['DoubleOk', 'Result<Result<Decision, Err>, Err>', 'Ok (Ok (finish i))', 'another `Result`'],
      ['SynthesizedInput', 'Decision', 'privateFinish { N = i.N + 7 }', 'named pipeline of stages'],
      ['MultiArgument', 'Decision', 'add i 7', 'named pipeline of stages'],
      ['WrappedMultiArgument', 'Result<Decision, Err>', 'Ok (add i 7)', 'named pipeline of stages'],
    ];
    for (const [name, output, body, reason] of fixtures) {
      const policy = { name: `${name}.fs`, content: `module ${name}
type Input = { N: int }
type Decision = Paid of int | Idle
type Err = Denied | Blocked
type Route = Pair of (Input * Input) | Stop
type StructRoute = Packed of struct (Input * Input) | Halt
let pair (i: Input) : Route = if i.N = 0 then Stop else Pair (i, { N = 20 })
let structPair (i: Input) : StructRoute = if i.N = 0 then Halt else Packed (struct (i, { N = 20 }))
let finishPair (p: Input * Input) : Decision = match p with | a, b -> Paid (a.N + b.N)
let finishStruct (p: struct (Input * Input)) : Decision = match p with | struct (a, b) -> Paid (a.N + b.N)
let gate (i: Input) : Result<Input, Err> = if i.N < 0 then Error Denied else Ok i
let finish (i: Input) : Decision = Paid i.N
let private privateFinish (i: Input) : Decision = Paid i.N
let add (i: Input) (n: int) : Decision = Paid (i.N + n)
let decide (i: Input) : ${output} =
    ${body}
/// @board samples
let samples : (string * Input) list = [ "One", { N = 0 } ]` };
      const checked = runtime.analyze([policy], 35);
      expect(checked.diagnostics, name).toEqual([]);
      const result = await runtime.prepareLive([policy], checked);
      expect(result.live, name).toBeUndefined();
      expect(result.liveViolations, name).toEqual(expect.arrayContaining([
        expect.objectContaining({ rule: 'ROP-04', message: expect.stringContaining(reason) }),
      ]));
    }
  }, 20_000);

  it('preserves Ok across nested routers and dispatches after Result.map', async () => {
    const wrappedRouter = `match i |> route with
    | Forward x ->
        Ok (match x |> inner with
            | Forward y -> finish y
            | Stop -> Idle)
    | Stop -> Error Denied`;
    const mapThenRoute = `match i |> gate |> Result.map normalize with
    | Error e -> Error e
    | Ok x ->
        match x |> route with
        | Forward y -> Ok (finish y)
        | Stop -> Error failure`;
    const directMappedExit = `match i |> gate |> Result.map normalize with
    | Error e -> Error e
    | Ok _ -> Ok Idle`;
    for (const [name, body, scenarios] of [
      ['WrappedRouter', wrappedRouter, [
        [1, 'Ok', { case: 'Paid', fields: [1] }], [2, 'Ok', { case: 'Idle' }], [0, 'Error', { case: 'Denied' }],
      ]],
      ['MappedRouter', mapThenRoute, [
        [1, 'Ok', { case: 'Paid', fields: [2] }], [-1, 'Error', { case: 'Blocked' }], [0, 'Error', { case: 'Denied' }],
      ]],
      ['DirectMappedExit', directMappedExit, [[1, 'Ok', { case: 'Idle' }], [-1, 'Error', { case: 'Blocked' }]]],
    ] as const) {
      const policy = { name: `${name}.fs`, content: `module ${name}
type Input = { N: int }
type Decision = Paid of int | Idle
type Err = Denied | Blocked
type Route = Forward of Input | Stop
let failure : Err = Denied
let route (i: Input) : Route = match i.N with | 0 -> Stop | _ -> Forward i
let inner (i: Input) : Route = match i.N with | 2 -> Stop | _ -> Forward i
let gate (i: Input) : Result<Input, Err> = match i.N with | n when n < 0 -> Error Blocked | _ -> Ok i
let normalize (i: Input) : Input = match i.N with | 0 -> i | n -> { N = n + 1 }
let finish (i: Input) : Decision = match i.N with | n -> Paid n
let decide (i: Input) : Result<Decision, Err> =
    ${body}
/// @board samples
let samples : (string * Input) list = [ "One", { N = 1 } ]` };
      const checked = await runtime.prepareLive([policy], runtime.analyze([policy], 36));
      expect(checked.live, checked.liveReason).toBeDefined();
      const { stages, emittedJs } = checked.live!;
      for (const [N, track, decision] of scenarios) {
        const actual = executeLiveRop(emittedJs, stages, { kind: 'scenario', input: { N } });
        expect(actual, `${name} / ${N}`).toMatchObject({ ok: true, caseName: decision.case,
          valueJson: { case: track, fields: [decision] }, trace: { track } });
      }
      if (name === 'MappedRouter') {
        expect(stages[2].routes).toContainEqual({ caseName: 'Stop', outcomeChannel: 'Error' });
      }
    }
  }, 20_000);

  it('compiles the blank policy starter against ROP-CONTRACT-v1 and runs all 4 scenarios', async () => {
    const blank = createBlankPolicyWorkspace();
    const checked = runtime.analyze(blank.files, 37);
    expect(checked.diagnostics).toEqual([]);
    const prepared = await runtime.prepareLive(blank.files, checked);
    expect(prepared.live, prepared.liveReason).toBeDefined();
    expect(prepared.liveViolations ?? []).toEqual([]);
    const { emittedJs, stages } = prepared.live!;
    const samples = executeLiveRop(emittedJs, stages, { kind: 'samples' });
    expect(samples.ok, samples.error).toBe(true);
    expect(samples.scenarios).toHaveLength(4);
    const outcomes = samples.scenarios!.map(({ input }) => executeLiveRop(emittedJs, stages, { kind: 'scenario', input }).caseName);
    expect(outcomes).toEqual(['AutoApproved', 'NeedsApproval', 'AutoApproved', 'Rejected']);
  }, 15_000);
});
