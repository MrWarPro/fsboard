// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createAnalysisRuntime } from '../src/analysis/engine';
import type { FcsManager } from '../src/analysis/fcs-adapter';
import { executeSandboxedBlock } from '../src/analysis/sandboxRunner';
import { runBlockInSandbox } from '../src/analysis/sandboxClient';

let runtime: ReturnType<typeof createAnalysisRuntime>;

beforeAll(async () => {
  await import('@fable-org/fable-standalone');
  const manager = (globalThis as typeof globalThis & { __FABLE_STANDALONE__: { init(): FcsManager } })
    .__FABLE_STANDALONE__.init();
  const directory = resolve('node_modules/@fable-org/fable-metadata/lib');
  const assemblies = new Map(
    readdirSync(directory)
      .filter(name => name.endsWith('.dll') && !name.startsWith('Browser.') && name !== 'Fable.Repl.Lib.dll')
      .map(name => [name, new Uint8Array(readFileSync(resolve(directory, name)))]),
  );
  runtime = createAnalysisRuntime(manager, assemblies);
});

describe('Pure F# Block Contract v1 + Fable JS Sandbox', () => {
  it('passes all contract rules, projects Union sockets, emits JS, and runs sample inputs accurately', async () => {
    const code = `module CustomPromoRule

type PromoRequest = { Channel: string; DiscountPct: decimal; OrderTotal: decimal }

type PromoDecision =
    | AutoApproved of netTotal: decimal
    | NeedsFinanceReview of discountPct: decimal * reason: string
    | Rejected of reason: string

let evaluate (req: PromoRequest) : PromoDecision =
    if req.DiscountPct < 0m || req.OrderTotal <= 0m then
        Rejected "Invalid order value or negative discount"
    elif req.DiscountPct <= 0.12m then
        AutoApproved (req.OrderTotal * (1m - req.DiscountPct))
    else
        NeedsFinanceReview (req.DiscountPct, "Exceeds 12% policy threshold")
`;
    const report = await runtime.compileBlock({ name: 'CustomPromoRule.fs', content: code });
    expect(report.valid).toBe(true);
    expect(report.moduleName).toBe('CustomPromoRule');
    expect(report.signatureText).toBe('PromoRequest -> PromoDecision');
    expect(report.rules.every(r => r.status === 'pass')).toBe(true);
    expect(report.sockets?.inputKind).toBe('record');
    expect(report.sockets?.outputKind).toBe('union');
    expect(report.sockets?.outputCases?.map(c => c.name)).toEqual([
      'AutoApproved', 'NeedsFinanceReview', 'Rejected',
    ]);
    expect(report.emittedJs).toContain('export function evaluate');

    const approved = executeSandboxedBlock(
      report.emittedJs!,
      { Channel: 'Direct', DiscountPct: 0.1, OrderTotal: 200 },
      report.sockets?.inputTypeName,
    );
    expect(approved.error).toBeUndefined();
    expect(approved.ok).toBe(true);
    expect(approved.caseName).toBe('AutoApproved');
    expect(approved.displayText).toBe('AutoApproved (180)');

    const review = executeSandboxedBlock(
      report.emittedJs!,
      { Channel: 'Partner', DiscountPct: 0.18, OrderTotal: 500 },
      report.sockets?.inputTypeName,
    );
    expect(review.ok).toBe(true);
    expect(review.caseName).toBe('NeedsFinanceReview');
  });

  it('rejects missing explicit input/output annotations under RULE-01', async () => {
    const code = `module InferredRule
let evaluate x = x + 1
`;
    const report = await runtime.compileBlock({ name: 'InferredRule.fs', content: code });
    expect(report.valid).toBe(false);
    expect(report.rules.find(r => r.id === 'RULE-01')?.status).toBe('fail');
    expect(report.emittedJs).toBeUndefined();
  });

  it('blocks impure mutable bindings, loops, and OOP classes under RULE-02', async () => {
    const code = `module ImpureRule
type BadClass() = member _.X = 1
let evaluate (n: int) : int =
    let mutable acc = n
    for i in 1..3 do acc <- acc + i
    acc
`;
    const report = await runtime.compileBlock({ name: 'ImpureRule.fs', content: code });
    expect(report.valid).toBe(false);
    expect(report.rules.find(r => r.id === 'RULE-02')?.status).toBe('fail');
  });

  it('promotes incomplete match warnings (FS0025) to RULE-03 Contract Blocker', async () => {
    const code = `module IncompleteRule
type Tier = Gold | Silver | Bronze
let evaluate (tier: Tier) : string =
    match tier with
    | Gold -> "15%"
    | Silver -> "5%"
`;
    const report = await runtime.compileBlock({ name: 'IncompleteRule.fs', content: code });
    expect(report.valid).toBe(false);
    const rule3 = report.rules.find(r => r.id === 'RULE-03');
    expect(rule3?.status).toBe('fail');
    expect(rule3?.message).toContain('FS0025');
  });

  it('blocks Fable interop references while allowing ordinary text about Fable.Core', async () => {
    const report = await runtime.compileBlock({ name: 'Interop.fs', content: `module Interop
open Fable.Core
let evaluate (n: int) : int = n` });
    expect(report.rules.find(r => r.id === 'RULE-02')).toMatchObject({
      status: 'fail', message: expect.stringContaining('Fable interop'),
    });

    const text = await runtime.compileBlock({ name: 'Text.fs', content: `module Text
let evaluate (n: int) : string = "Fable.Core"` });
    expect(text.valid).toBe(true);
  });

  it('terminates runaway sandbox execution worker after timeout guard', async () => {
    vi.useFakeTimers();
    const terminate = vi.fn();
    class HangingWorker {
      onmessage: ((e: { data: unknown }) => void) | undefined;
      onerror: (() => void) | undefined;
      postMessage = vi.fn();
      terminate = terminate;
    }
    let activeWorker: HangingWorker | undefined;
    class TestWorker extends HangingWorker {
      constructor() { super(); activeWorker = this; }
    }
    vi.stubGlobal('Worker', TestWorker);
    const promise = runBlockInSandbox('export function evaluate(x){ while(true){} }', 1, 'int', 150);
    await vi.advanceTimersByTimeAsync(750);
    expect(terminate).not.toHaveBeenCalled();
    expect(activeWorker?.postMessage).not.toHaveBeenCalled();
    activeWorker?.onmessage?.({ data: { type: 'ready' } });
    expect(activeWorker?.postMessage).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(150);
    const result = await promise;
    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(terminate).toHaveBeenCalledOnce();

    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
});
