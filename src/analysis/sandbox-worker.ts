import { executeSandboxedBlock, executeLiveRop, type RopAction } from './sandboxRunner';
import type { LiveRopStage } from './liveRop';
import type { SandboxExecutionResult } from './types';

export interface SandboxWorkerRequest {
  runId: number;
  emittedJs: string;
  sampleInput: unknown;
  inputTypeName?: string;
  rop?: { stages: LiveRopStage[]; action: RopAction };
}

export type SandboxWorkerReply =
  | { type: 'ready' }
  | { type: 'result'; runId: number; result: SandboxExecutionResult };

self.onmessage = (event: MessageEvent<SandboxWorkerRequest>) => {
  const { runId, emittedJs, sampleInput, inputTypeName, rop } = event.data;
  const result = rop ? executeLiveRop(emittedJs, rop.stages, rop.action) : executeSandboxedBlock(emittedJs, sampleInput, inputTypeName);
  self.postMessage({ type: 'result', runId, result } satisfies SandboxWorkerReply);
};

self.postMessage({ type: 'ready' } satisfies SandboxWorkerReply);
