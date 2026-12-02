import type { LiveRopArtifact } from './liveRop';
import type { RopAction } from './sandboxRunner';
import type { SandboxExecutionResult } from './types';
import type { SandboxWorkerReply, SandboxWorkerRequest } from './sandbox-worker';

export const SANDBOX_TIMEOUT_MS = 150;
const SANDBOX_STARTUP_TIMEOUT_MS = 30_000;

/**
 * Execute compiled Fable pure JS in a disposable, isolated Web Worker.
 * Terminates and discards the worker if execution exceeds 150ms (infinite recursion/loop guard).
 */
export function runBlockInSandbox(
  emittedJs: string,
  sampleInput: unknown,
  inputTypeName?: string,
  timeoutMs = SANDBOX_TIMEOUT_MS,
): Promise<SandboxExecutionResult> {
  return run({ emittedJs, sampleInput, inputTypeName }, timeoutMs);
}

export function runRopInSandbox(artifact: LiveRopArtifact, rop: RopAction, signal?: AbortSignal) {
  return run({ emittedJs: artifact.emittedJs, sampleInput: undefined, rop: { stages: artifact.stages, action: rop } },
    SANDBOX_TIMEOUT_MS, signal);
}

function run(request: Omit<SandboxWorkerRequest, 'runId'>, timeoutMs: number, signal?: AbortSignal): Promise<SandboxExecutionResult> {
  return new Promise(resolve => {
    const started = performance.now();
    let executing = false;
    let settled = false;
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (result: SandboxExecutionResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      worker?.terminate();
      worker = undefined;
      resolve(result);
    };

    const abort = () => finish({ ok: false, displayText: 'Canceled', elapsedMs: performance.now() - started });
    if (signal?.aborted) { abort(); return; }
    try {
      worker = new Worker(new URL('./sandbox-worker.ts', import.meta.url), { type: 'module' });
      const runId = Date.now();
      signal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => finish({
        ok: false, timedOut: true, elapsedMs: performance.now() - started,
        displayText: 'Worker startup timeout',
        error: 'The local execution worker could not start in 30 seconds. Check your connection and retry.',
      }), SANDBOX_STARTUP_TIMEOUT_MS);

      worker.onmessage = (event: MessageEvent<SandboxWorkerReply>) => {
        const reply = event.data;
        if (reply.type === 'ready' && !executing) {
          executing = true;
          clearTimeout(timer);
          const executionStarted = performance.now();
          timer = setTimeout(() => finish({
            ok: false, timedOut: true, elapsedMs: performance.now() - executionStarted,
            displayText: `Timeout (>${timeoutMs}ms)`,
            error: `Sandboxed block execution exceeded ${timeoutMs}ms limit and was terminated.`,
          }), timeoutMs);
          try {
            worker?.postMessage({ runId, ...request } satisfies SandboxWorkerRequest);
          } catch {
            finish({ ok: false, elapsedMs: performance.now() - started,
              displayText: 'Invalid worker input', error: 'The input could not be sent to the execution worker.' });
          }
        } else if (reply.type === 'result' && reply.runId === runId) {
          finish(reply.result);
        }
      };

      worker.onerror = worker.onmessageerror = () => {
        finish({
          ok: false, elapsedMs: performance.now() - started,
          displayText: 'Worker Error', error: 'Sandboxed execution worker failed unexpectedly.',
        });
      };
    } catch (error) {
      finish({
        ok: false,
        elapsedMs: performance.now() - started,
        displayText: 'Sandbox Unavailable',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
