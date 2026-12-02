import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createAnalysisRuntime } from './engine';
import type { FcsManager } from './fcs-adapter';

export async function createLocalAnalysisRuntime() {
  await import('@fable-org/fable-standalone');
  const metadata = await import('@fable-org/fable-metadata') as { getAssembliesDir(): string };
  const manager = (globalThis as typeof globalThis & { __FABLE_STANDALONE__?: { init(): FcsManager } })
    .__FABLE_STANDALONE__?.init();
  if (!manager) throw new Error('The bundled F# compiler could not initialize.');
  const directory = metadata.getAssembliesDir();
  const assemblies = new Map(readdirSync(directory)
    .filter(name => name.endsWith('.dll') && !name.startsWith('Browser.') && name !== 'Fable.Repl.Lib.dll')
    .map(name => [name, new Uint8Array(readFileSync(join(directory, name)))]));
  return createAnalysisRuntime(manager, assemblies);
}
