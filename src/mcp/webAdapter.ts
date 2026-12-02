import type { SandboxExecutionResult } from '../analysis/types';
import { filesArguments, noArguments, scenarioArguments, toolArguments, toolError, toolResult } from './contract';

export interface WebMcpActions {
  getSpec(): string;
  loadFiles(files: unknown): unknown;
  runScenario(input: unknown, signal?: AbortSignal): Promise<SandboxExecutionResult>;
  getProjection(): unknown;
}

interface WebTool {
  name: string;
  description: string;
  inputSchema: object;
  execute(args?: unknown, options?: { signal?: AbortSignal }): Promise<ReturnType<typeof toolResult>>;
}
interface ModelContext {
  registerTool?(tool: WebTool, options?: { signal: AbortSignal }): void;
  unregisterTool?(name: string): void;
}

export function registerWebMcp(actions: WebMcpActions) {
  const modern = typeof document !== 'undefined' && 'modelContext' in document
    ? document.modelContext as ModelContext | undefined : undefined;
  const context = typeof modern?.registerTool === 'function' ? modern
    : typeof navigator !== 'undefined' && 'modelContext' in navigator
      ? navigator.modelContext as ModelContext | undefined : undefined;
  if (typeof context?.registerTool !== 'function') return;

  const execute = (
    schema: Parameters<typeof toolArguments>[1],
    fn: (args: Record<string, unknown>, signal?: AbortSignal) => ReturnType<typeof toolResult> | Promise<ReturnType<typeof toolResult>>,
  ): WebTool['execute'] =>
    async (args, options) => {
      try {
        options?.signal?.throwIfAborted();
        return await fn(toolArguments(args, schema), options?.signal);
      }
      catch (error) { return toolError(error); }
    };

  const tools: WebTool[] = [
    { name: 'get_contract_spec', description: 'Read the FsBoard ROP-CONTRACT-v1 two-layer F# lifting contract & protocol.', inputSchema: noArguments,
      execute: execute(noArguments, () => toolResult(actions.getSpec())) },
    { name: 'load_files', description: 'Open trusted F# source in the board. Eligible policies may run automatically. Refuses to overwrite unsaved edits.',
      inputSchema: filesArguments, execute: execute(filesArguments, ({ files }) => toolResult(actions.loadFiles(files))) },
    { name: 'run_scenario', description: 'Run a typed scenario against the current checked F# policy in a local worker.',
      inputSchema: scenarioArguments, execute: execute(scenarioArguments, async ({ input }, signal) => {
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Provide an input record.');
        const result = await actions.runScenario(input, signal);
        return result.ok ? toolResult(result) : toolError(result);
      }) },
    { name: 'get_projection', description: 'Read ROP-CONTRACT-v1 validity, ROP-01..ROP-06 violations, diagnostics, and stage projection from the current F# check.',
      inputSchema: noArguments, execute: execute(noArguments, () => toolResult(actions.getProjection())) },
  ];
  const controller = new AbortController();
  const registered: string[] = [];
  const dispose = () => {
    controller.abort();
    for (const name of registered.splice(0)) {
      try { context.unregisterTool?.(name); }
      catch { /* The signal may already have removed this tool. */ }
    }
  };
  try {
    for (const tool of tools) {
      context.registerTool(tool, { signal: controller.signal });
      registered.push(tool.name);
    }
    return dispose;
  } catch {
    dispose();
  }
}
