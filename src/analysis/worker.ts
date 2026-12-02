import compilerUrl from '@fable-org/fable-standalone/dist/bundle.min.js?url&no-inline';
import { createAnalysisRuntime } from './engine';
import type { FcsManager } from './fcs-adapter';
import type { AnalysisWorkerReply, WorkspaceFile } from './types';

// Vite emits these installed, pinned assemblies as same-origin static assets.
// User code cannot add URLs, resolve #r/#load from the network, or execute.
const assemblyUrls = import.meta.glob(['/node_modules/@fable-org/fable-metadata/lib/*.dll',
  '!/node_modules/@fable-org/fable-metadata/lib/Browser.*.dll',
  '!/node_modules/@fable-org/fable-metadata/lib/Fable.Repl.Lib.dll'],
  { eager: true, query: '?url&no-inline', import: 'default' }) as Record<string, string>;
type RuntimeGlobal = typeof globalThis & { __FABLE_STANDALONE__?: { init(): FcsManager } };
type Runtime = ReturnType<typeof createAnalysisRuntime>;
let runtimePromise: Promise<Runtime> | undefined;

function sameOrigin(url: string): string {
  const resolved = new URL(url, self.location.href);
  if (resolved.origin !== self.location.origin) throw new Error('Compiler assets must be hosted alongside this app.');
  return resolved.href;
}
async function initialize(): Promise<Runtime> {
  await import(/* @vite-ignore */ sameOrigin(compilerUrl));
  const manager = (globalThis as RuntimeGlobal).__FABLE_STANDALONE__?.init();
  if (!manager) throw new Error('The bundled F# compiler could not initialize.');
  const entries = Object.entries(assemblyUrls);
  if (!entries.length) throw new Error('Bundled compiler reference assemblies are missing.');
  const assemblies = new Map<string, Uint8Array>();
  const controller = new AbortController();
  let next = 0;
  try {
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (next < entries.length) {
        const [path, url] = entries[next++];
        const response = await fetch(sameOrigin(url), {
          signal: controller.signal, credentials: 'omit', redirect: 'error',
        });
        if (!response.ok) throw new Error('A bundled F# reference assembly failed to load.');
        assemblies.set(path.split('/').at(-1)!, new Uint8Array(await response.arrayBuffer()));
      }
    }));
  } finally { controller.abort(); }
  return createAnalysisRuntime(manager, assemblies);
}
type WorkerRequest =
  | { files: WorkspaceFile[]; revision: number; live?: boolean }
  | { kind: 'compile-block'; file: WorkspaceFile; revision: number };

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    if (!runtimePromise) {
      self.postMessage({ type: 'status', revision: req.revision, phase: 'loading',
        message: 'Loading local F# compiler and reference assemblies…' } satisfies AnalysisWorkerReply);
      runtimePromise = initialize();
    }
    const runtime = await runtimePromise;
    self.postMessage({ type: 'status', revision: req.revision, phase: 'checking',
      message: 'kind' in req ? 'Checking block contract & emitting pure JS…' : 'Checking the selected files locally…' } satisfies AnalysisWorkerReply);
    if ('kind' in req && req.kind === 'compile-block') {
      const report = await runtime.compileBlock(req.file);
      self.postMessage({ type: 'block-compiled', revision: req.revision, report } satisfies AnalysisWorkerReply);
    } else if ('files' in req) {
      const analysis = runtime.analyze(req.files, req.revision);
      self.postMessage({ type: 'result', analysis: req.live ? await runtime.prepareLive(req.files, analysis) : analysis } satisfies AnalysisWorkerReply);
    }
  } catch (error) {
    self.postMessage({ type: 'error', revision: req.revision,
      message: error instanceof Error ? error.message : 'Local analysis failed.' } satisfies AnalysisWorkerReply);
  }
};
