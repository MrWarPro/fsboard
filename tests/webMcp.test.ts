import { expect, it, vi } from 'vitest';
import { registerWebMcp } from '../src/mcp/webAdapter';

it('registers on document-only WebMCP and reports malformed or failed scenario calls', async () => {
  type Handler = (args?: unknown, options?: { signal: AbortSignal }) => Promise<{ isError?: boolean }>;
  const tools = new Map<string, Handler>();
  const unregisterTool = vi.fn((name: string) => tools.delete(name));
  Object.defineProperty(document, 'modelContext', { configurable: true, value: {
    registerTool: (tool: { name: string; execute: Handler }) => tools.set(tool.name, tool.execute),
    unregisterTool,
  } });
  const runScenario = vi.fn(async () => ({ ok: false, elapsedMs: 0, displayText: 'Runtime Error', error: 'Invalid field.' }));
  const dispose = registerWebMcp({
    getSpec: () => 'spec',
    loadFiles: vi.fn(),
    getProjection: vi.fn(),
    runScenario,
  });
  try {
    expect(tools.size).toBe(4);
    const run = tools.get('run_scenario')!;
    expect(await run({})).toMatchObject({ isError: true });
    expect(await run({ input: [] })).toMatchObject({ isError: true });
    expect(runScenario).not.toHaveBeenCalled();
    const { signal } = new AbortController();
    expect(await run({ input: { Qty: 1 } }, { signal })).toMatchObject({
      isError: true, content: [{ type: 'text', text: expect.stringContaining('Invalid field.') }],
    });
    expect(runScenario).toHaveBeenCalledWith({ Qty: 1 }, signal);
  } finally {
    dispose?.();
    Reflect.deleteProperty(document, 'modelContext');
  }
  expect(tools.size).toBe(0);
});
