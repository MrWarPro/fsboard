import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANALYSIS_TIMEOUT_MS, CHECKER_STARTUP_TIMEOUT_MS, createAnalysisClient } from '../src/analysis/client';
import type { Analysis } from '../src/analysis/types';

const workers: WorkerDouble[] = [];
class WorkerDouble {
  onmessage: ((event: { data: unknown }) => void) | undefined;
  onerror: (() => void) | undefined;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() { workers.push(this); }
  status(revision: number, phase: 'loading' | 'checking') {
    this.onmessage?.({ data: { type: 'status', revision, phase, message: phase } });
  }
  result(revision: number) {
    const analysis: Analysis = { revision, definitions: [], diagnostics: [], elapsedMs: 1, checker: 'fcs' };
    this.onmessage?.({ data: { type: 'result', analysis } });
  }
}
function setup() {
  vi.useFakeTimers(); vi.stubGlobal('Worker', WorkerDouble);
  const result = vi.fn(); const error = vi.fn(); const status = vi.fn();
  const client = createAnalysisClient(result, error, status);
  return { client, result, error, status };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); workers.length = 0; });

describe('analysis worker lifecycle', () => {
  it('reports loading and checking as separate phases for the active revision', () => {
    const { client, status } = setup();
    client.analyze([{ name: 'A.fs', content: 'module A' }], 2);
    workers[0].status(1, 'checking');
    workers[0].status(2, 'loading');
    workers[0].status(2, 'checking');
    expect(status.mock.calls).toEqual([['loading', 'loading'], ['checking', 'checking']]);
    client.dispose();
  });

  it('coalesces edits and suppresses results for obsolete source revisions', () => {
    const { client, result } = setup();
    const files = [{ name: 'A.fs', content: 'module A' }];
    client.analyze(files, 1); client.analyze(files, 2); client.analyze(files, 3);
    expect(workers).toHaveLength(1);
    expect(workers[0].postMessage).toHaveBeenCalledTimes(1);
    workers[0].status(1, 'checking');
    workers[0].result(1);
    expect(result).not.toHaveBeenCalled();
    expect(workers[0].postMessage).toHaveBeenLastCalledWith({ files, revision: 3 });
    workers[0].result(3);
    expect(result).toHaveBeenCalledWith(expect.objectContaining({ revision: 3 }));
    client.dispose();
  });

  it('allows 120 seconds for startup and can retry with a fresh worker', () => {
    const { client, result, error } = setup();
    client.analyze([{ name: 'A.fs', content: 'module A' }], 1);
    const old = workers[0];
    vi.advanceTimersByTime(ANALYSIS_TIMEOUT_MS);
    old.status(1, 'loading');
    expect(error).not.toHaveBeenCalled();
    vi.advanceTimersByTime(CHECKER_STARTUP_TIMEOUT_MS - ANALYSIS_TIMEOUT_MS);
    expect(old.terminate).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('checker exceeded 120 seconds'));
    client.analyze([{ name: 'A.fs', content: 'module A' }], 2);
    old.result(1);
    expect(result).not.toHaveBeenCalled();
    workers[1].status(2, 'checking');
    workers[1].result(2);
    expect(result).toHaveBeenCalledWith(expect.objectContaining({ revision: 2 }));
    client.dispose();
  });

  it('starts a fresh 30-second check deadline after a slow startup', () => {
    const { client, error } = setup();
    client.analyze([{ name: 'A.fs', content: 'module A' }], 1);
    vi.advanceTimersByTime(CHECKER_STARTUP_TIMEOUT_MS - 500);
    workers[0].status(1, 'checking');
    vi.advanceTimersByTime(ANALYSIS_TIMEOUT_MS - 1);
    expect(error).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('analysis exceeded 30 seconds'));
    client.dispose();
  });

  it('keeps the warm deadline when checking status arrives late', () => {
    const { client, error } = setup();
    const files = [{ name: 'A.fs', content: 'module A' }];
    client.analyze(files, 1);
    workers[0].status(1, 'checking');
    workers[0].result(1);
    client.analyze(files, 2);
    vi.advanceTimersByTime(10_000);
    workers[0].status(2, 'checking');
    vi.advanceTimersByTime(ANALYSIS_TIMEOUT_MS - 10_000);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('analysis exceeded 30 seconds'));
    client.dispose();
  });

  it('disposes the worker and pending work without publishing late results', () => {
    const { client, result, error } = setup();
    client.analyze([{ name: 'A.fs', content: 'module A' }], 1);
    client.analyze([{ name: 'A.fs', content: 'module A' }], 2);
    client.dispose(); workers[0].result(1);
    vi.advanceTimersByTime(CHECKER_STARTUP_TIMEOUT_MS);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(result).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled();
  });
});
