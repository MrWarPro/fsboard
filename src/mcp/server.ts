import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { createLocalAnalysisRuntime } from '../analysis/nodeRuntime';
import { ROP_CONTRACT_VERSION, type RopContractViolation, type SandboxExecutionResult, type WorkspaceFile } from '../analysis/types';
import { boardLink, fileArgument, filesArguments, filesWorkspace, noArguments, projectForAgent, toolArguments, toolError, toolResult } from './contract';
import type { NodeSandboxRequest } from './nodeSandbox';

const tools = [
  { name: 'get_symbolic_facade_spec', description: `Read the FsBoard ${ROP_CONTRACT_VERSION} two-layer F# lifting contract & verification protocol.`, inputSchema: noArguments },
  { name: 'validate_symbolic_core', description: `Strictly validate a self-contained F# file against ${ROP_CONTRACT_VERSION} (ROP-01..ROP-06) and run typed scenarios. Fails with isError and violations if any rule or sample fails.`,
    inputSchema: { type: 'object', properties: { files: fileArgument, sampleInputs: { type: 'array', maxItems: 50, items: { type: 'object' } } },
      required: ['files'], additionalProperties: false } },
  { name: 'export_board_url', description: `Validate F# source against ${ROP_CONTRACT_VERSION} and build a read-only URL fragment for FsBoard.`, inputSchema: filesArguments },
];
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
let runtime: ReturnType<typeof createLocalAnalysisRuntime> | undefined;
let revision = 0;
const defaultBoardUrl = 'http://127.0.0.1:5222/';
const specUrl = new URL('../../public/lift-spec.md', import.meta.url);

function runInLocalSandbox(workerData: NodeSandboxRequest): Promise<SandboxExecutionResult> {
  return new Promise(resolve => {
    const worker = new Worker(new URL('./sandbox.mjs', import.meta.url), {
      workerData, env: {}, resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
    });
    let settled = false;
    const fail = (error: string, timedOut = false) => finish({
      ok: false, elapsedMs: timedOut ? 1000 : 0, displayText: 'Worker Error', error, timedOut,
    });
    function finish(result: SandboxExecutionResult) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(result);
    }
    const timer = setTimeout(() => fail('The local sandbox worker did not reply.', true), 1000);
    worker.once('message', finish);
    worker.once('error', error => fail(error.message));
    worker.once('exit', code => fail(`The local sandbox worker exited (${code}).`));
  });
}

async function verifyPolicy(files: WorkspaceFile[], sampleInputs?: unknown[]) {
  runtime ??= createLocalAnalysisRuntime();
  const checker = await runtime;
  const analysis = await checker.prepareLive(files, checker.analyze(files, ++revision));
  const projection = projectForAgent(analysis);
  if (!analysis.live) {
    const violations: RopContractViolation[] = analysis.liveViolations?.length
      ? analysis.liveViolations
      : [{
          rule: 'ROP-01',
          message: analysis.liveReason ?? `Policy failed ${ROP_CONTRACT_VERSION}.`,
          fixHint: 'Call get_symbolic_facade_spec and resolve all reported violations.',
        }];
    return {
      ok: false as const,
      payload: { ...projection, valid: false, mode: 'invalid' as const, violations, scenarios: [] },
    };
  }

  const { emittedJs, stages } = analysis.live;
  const annotated = await runInLocalSandbox({ emittedJs, stages, action: { kind: 'samples' } });
  if (!annotated.ok || !annotated.scenarios?.length) {
    const violations: RopContractViolation[] = [{
      rule: 'ROP-06',
      message: annotated.error ?? 'Annotated `/// @board samples` must evaluate to at least one typed scenario.',
      fixHint: 'Ensure your `/// @board samples` list is non-empty, deterministic, and matches `(string * InputRecord) list`.',
    }];
    return {
      ok: false as const,
      payload: { ...projection, valid: false, mode: 'invalid' as const, violations, scenarios: [] },
    };
  }

  const scenarios = [];
  const sampleViolations: RopContractViolation[] = [];
  for (const { label, input } of annotated.scenarios) {
    const result = await runInLocalSandbox({ emittedJs, stages, action: { kind: 'scenario', input } });
    scenarios.push({ label, result });
    if (!result.ok) {
      sampleViolations.push({
        rule: 'ROP-06',
        message: `Scenario "${label}" failed: ${result.error ?? result.displayText}`,
        fixHint: 'Fix runtime exceptions, timeouts, or input schema mismatches so every scenario executes cleanly.',
      });
    }
  }
  let returnedScenarios = scenarios;
  if (sampleInputs !== undefined) {
    returnedScenarios = [];
    for (const [index, input] of sampleInputs.entries()) {
      const label = `Sample ${index + 1}`;
      const result = await runInLocalSandbox({ emittedJs, stages, action: { kind: 'scenario', input } });
      returnedScenarios.push({ label, result });
      if (!result.ok) {
        sampleViolations.push({
          rule: 'ROP-06',
          message: `Scenario "${label}" failed: ${result.error ?? result.displayText}`,
          fixHint: 'Fix runtime exceptions, timeouts, or input schema mismatches so every scenario executes cleanly.',
        });
      }
    }
  }
  if (sampleViolations.length > 0) {
    return {
      ok: false as const,
      payload: { ...projection, valid: false, mode: 'invalid' as const, violations: sampleViolations, scenarios: returnedScenarios },
    };
  }

  return {
    ok: true as const,
    payload: { ...projection, valid: true, mode: 'live-rop' as const, violations: [] as RopContractViolation[], scenarios: returnedScenarios },
  };
}

async function callTool(name: unknown, args: Record<string, unknown>) {
  if (name === 'get_symbolic_facade_spec') return toolResult(readFileSync(specUrl, 'utf8'));
  const { files } = filesWorkspace(args.files);
  if (name === 'export_board_url') {
    const verified = await verifyPolicy(files);
    if (!verified.ok) {
      return toolError({
        contract: ROP_CONTRACT_VERSION,
        valid: false,
        error: `Refused to export board URL: policy failed ${ROP_CONTRACT_VERSION}.`,
        violations: verified.payload.violations,
        diagnostics: verified.payload.diagnostics,
      });
    }
    return toolResult({
      contract: ROP_CONTRACT_VERSION,
      valid: true,
      url: boardLink(files, process.env.FSBOARD_URL ?? defaultBoardUrl),
      readOnly: true,
      scenarioCount: verified.payload.scenarios.length,
    });
  }
  const samples = args.sampleInputs;
  if (samples !== undefined && (!Array.isArray(samples) || samples.length > 50
    || samples.some(input => !input || typeof input !== 'object' || Array.isArray(input)))) {
    throw new Error('Provide at most 50 input records in sampleInputs.');
  }
  const verified = await verifyPolicy(files, samples);
  return verified.ok ? toolResult(verified.payload) : toolError(verified.payload);
}

type RpcId = string | number | null;
function reply(id: RpcId, result: unknown) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}
function rpcError(id: RpcId, code: number, message: string) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  if (!line.trim()) continue;
  if (line.length > 1_000_000) { rpcError(null, -32600, 'Request exceeds the local size limit.'); continue; }
  let request: Record<string, unknown>;
  try { request = JSON.parse(line); }
  catch { rpcError(null, -32700, 'Parse error'); continue; }
  if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string'
    || (request.id !== undefined && request.id !== null && !['number', 'string'].includes(typeof request.id))) {
    rpcError(null, -32600, 'Invalid Request');
    continue;
  }
  if (request.id === undefined) continue;
  const id = request.id as RpcId;
  const params = request.params as Record<string, unknown> | undefined;
  switch (request.method) {
    case 'initialize': {
      const requested = params?.protocolVersion;
      reply(id, {
        protocolVersion: typeof requested === 'string' && versions.includes(requested) ? requested : versions[0],
        capabilities: { tools: {} }, serverInfo: { name: 'fsboard-mcp', version: '0.1.0' },
      });
      break;
    }
    case 'ping': reply(id, {}); break;
    case 'tools/list': reply(id, { tools }); break;
    case 'tools/call': {
      const tool = tools.find(tool => tool.name === params?.name);
      if (!tool) { rpcError(id, -32602, 'Unknown tool'); break; }
      try { reply(id, await callTool(tool.name, toolArguments(params?.arguments, tool.inputSchema))); }
      catch (error) { reply(id, toolError(error)); }
      break;
    }
    default: rpcError(id, -32601, 'Method not found');
  }
}
