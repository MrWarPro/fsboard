import { createContext, Script } from 'node:vm';
import { readFileSync } from 'node:fs';
import { types } from 'node:util';
import { parentPort, workerData } from 'node:worker_threads';
import type { RopAction } from '../analysis/sandboxRunner';
import type { LiveRopStage } from '../analysis/liveRop';
import type { SandboxExecutionResult } from '../analysis/types';

export type NodeSandboxRequest = {
  emittedJs: string;
} & (
  { inputTypeName: string; action: { kind: 'block'; input: unknown }; stages?: never } |
  { stages: LiveRopStage[]; action: RopAction; inputTypeName?: never }
);

const request = workerData as NodeSandboxRequest;
const limit = 150;
const context = createContext(Object.create(null), {
  codeGeneration: { strings: false, wasm: false },
  microtaskMode: 'afterEvaluate',
});
const literal = (value: unknown) => JSON.stringify(JSON.stringify(value));
const run = (code: string) => new Script(code).runInContext(context, { timeout: limit });
try {
  // All Fable libraries and callback functions are evaluated in the compartment.
  // Only JSON strings cross into it; there are no host functions or network APIs.
  run('globalThis.performance = { now: () => Date.now() };');
  run(readFileSync(new URL('./runtime.js', import.meta.url), 'utf8'));
  const factory = run(`FsBoardRuntime.sandboxFactorySource(JSON.parse(${literal(request.emittedJs)}))`) as string;
  const input = `JSON.parse(${literal(request.action)})`;
  const type = JSON.stringify(request.inputTypeName);
  const call = request.action.kind === 'block'
    ? `executeSandboxedBlock("", ${input}.input, ${type}, (${factory}))`
    : `executeLiveRop("", JSON.parse(${literal(request.stages)}), ${input}, (${factory}))`;
  const output = run(`JSON.stringify(FsBoardRuntime.${call})`) as string;
  parentPort?.postMessage(JSON.parse(output));
} catch (error) {
  // Inspect data properties only. An exception can originate inside the context.
  const nativeError = types.isNativeError(error);
  const code: unknown = nativeError ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
  const message: unknown = nativeError ? Object.getOwnPropertyDescriptor(error, 'message')?.value : undefined;
  const timedOut = code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
  parentPort?.postMessage({
    ok: false, elapsedMs: timedOut ? limit : 0, timedOut,
    displayText: timedOut ? 'Timeout (>150ms)' : 'Runtime Error',
    error: typeof message === 'string' ? message : 'The local execution worker failed.',
  } satisfies SandboxExecutionResult);
}
