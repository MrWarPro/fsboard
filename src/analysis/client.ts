import type { Analysis, AnalysisClient, AnalysisPhase, AnalysisWorkerReply, BlockContractReport, WorkspaceFile } from './types';

type Request =
  | { files: WorkspaceFile[]; revision: number; live?: boolean }
  | { kind: 'compile-block'; file: WorkspaceFile; revision: number };
export const CHECKER_STARTUP_TIMEOUT_MS = 120_000;
export const ANALYSIS_TIMEOUT_MS = 30_000;

/** One worker, one in-flight check, and at most one replaceable pending revision. */
export function createAnalysisClient(
  onResult: (analysis: Analysis) => void,
  onError: (message: string) => void,
  onStatus?: (message: string, phase: AnalysisPhase) => void,
  onBlockCompiled?: (report: BlockContractReport, revision: number) => void,
): AnalysisClient {
  let worker: Worker | undefined; let pending: Request | undefined; let active: Request | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined; let disposed = false;
  let checkerReady = false;
  const stop = () => {
    clearTimeout(timeout); timeout = undefined;
    worker?.terminate(); worker = undefined; active = undefined; checkerReady = false;
  };
  const startDeadline = (ready: boolean) => {
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      pending = undefined;
      stop();
      onError(ready
        ? 'Local F# analysis exceeded 30 seconds and was stopped. Reduce the selected slice, then retry.'
        : 'Loading and starting the F# checker exceeded 120 seconds. Check your connection, then retry.');
    }, ready ? ANALYSIS_TIMEOUT_MS : CHECKER_STARTUP_TIMEOUT_MS);
  };
  const send = (request: Request) => {
    if (disposed) return;
    try {
      if (!worker) {
        worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
        const currentWorker = worker;
        worker.onmessage = (event: MessageEvent<AnalysisWorkerReply>) => {
          if (disposed || !active || currentWorker !== worker) return;
          const reply = event.data;
          const revision = reply.type === 'result' ? reply.analysis.revision : reply.revision;
          if (revision !== active.revision) return;
          if (reply.type === 'status') {
            if (reply.phase === 'checking' && !checkerReady) {
              checkerReady = true;
              startDeadline(true);
            }
            onStatus?.(reply.message, reply.phase);
            return;
          }
          clearTimeout(timeout); timeout = undefined;
          active = undefined;
          const newer = pending; pending = undefined;
          if (reply.type === 'error') stop();
          if (!newer) {
            if (reply.type === 'result') onResult(reply.analysis);
            else if (reply.type === 'block-compiled') onBlockCompiled?.(reply.report, reply.revision);
            else onError(reply.message);
          }
          if (newer) send(newer);
        };
        worker.onerror = () => {
          if (currentWorker !== worker || disposed) return;
          pending = undefined; stop(); onError('The local compiler worker stopped. Edit or retry to start a fresh check.');
        };
      }
      active = request;
      startDeadline(checkerReady);
      worker.postMessage(request);
    } catch (error) {
      stop(); onError(error instanceof Error ? error.message : 'Local worker analysis is unavailable.');
    }
  };
  const enqueue = (request: Request) => {
    if (disposed) return;
    if (active) pending = request; else send(request);
  };
  return {
    analyze(files, revision, live) {
      enqueue({ files: files.map(file => ({ ...file })), revision, live });
    },
    compileBlock(file, revision) {
      enqueue({ kind: 'compile-block', file: { ...file }, revision });
    },
    dispose() { disposed = true; pending = undefined; stop(); },
  };
}
