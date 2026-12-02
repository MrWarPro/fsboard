// @vitest-environment node
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { workspaceFromHash } from '../src/workspace/model';

let server: ChildProcessWithoutNullStreams;
let lines: AsyncIterator<string>;
let nextId = 0;
let stderr = '';

beforeAll(() => {
  execFileSync(process.execPath, ['mcp/build.mjs']);
  const serverArgs = [process.execPath, 'output/mcp/fsboard-mcp.mjs'];
  const traceFile = process.env.FSBOARD_MCP_TRACE;
  server = traceFile
    ? spawn('strace', ['-f', '-e', 'trace=network', '-o', traceFile, ...serverArgs])
    : spawn(serverArgs[0], serverArgs.slice(1));
  server.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
  lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
});

afterAll(async () => {
  if (!server) return;
  const exited = new Promise<void>(resolve => server.once('exit', () => resolve()));
  server.stdin.end();
  if (server.exitCode === null) await exited;
});

async function rpc(method: string, params?: object) {
  const id = ++nextId;
  server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  const { value } = await lines.next();
  expect(value, stderr).toBeDefined();
  const message = JSON.parse(value);
  expect(message).toMatchObject({ jsonrpc: '2.0', id });
  return message.result;
}

async function callRaw(name: string, args: object = {}) {
  const reply = await rpc('tools/call', { name, arguments: args });
  return { isError: Boolean(reply.isError), text: reply.content[0].text as string };
}

async function call(name: string, args: object = {}) {
  const reply = await rpc('tools/call', { name, arguments: args });
  expect(reply.isError, reply.content[0].text).toBeUndefined();
  return reply.content[0].text;
}

it('runs the installed compiler and enforces ROP-CONTRACT-v1 over the offline stdio protocol', async () => {
  const initialized = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  expect(initialized).toMatchObject({ protocolVersion: '2025-11-25', capabilities: { tools: {} },
    serverInfo: { name: 'fsboard-mcp' } });
  server.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  expect((await rpc('tools/list')).tools.map((tool: { name: string }) => tool.name)).toEqual([
    'get_symbolic_facade_spec', 'validate_symbolic_core', 'export_board_url',
  ]);
  const specText = await call('get_symbolic_facade_spec');
  expect(specText).toContain('ROP-CONTRACT-v1');
  expect(specText).toContain('/// @board samples');
  expect(await callRaw('get_symbolic_facade_spec', { extra: true })).toEqual({
    isError: true, text: 'Unexpected tool argument: extra.',
  });
  const files = [{ name: 'Promo.fs', content: readFileSync('src/playground/Promo.fs', 'utf8') }];
  const projected = JSON.parse(await call('validate_symbolic_core', { files }));
  expect(projected.contract).toBe('ROP-CONTRACT-v1');
  expect(projected.valid).toBe(true);
  expect(projected.violations).toEqual([]);
  expect(projected.mode, JSON.stringify(projected)).toBe('live-rop');
  expect(projected.diagnostics).toEqual([]);
  expect(projected.scenarios).toHaveLength(17);
  expect(projected.links.length).toBeGreaterThan(0);
  expect(projected.scenarios[5].result).toMatchObject({ caseName: 'NeedsReview', trace: { track: 'Ok', stages: [{ status: 'ok', armIndex: 3 }, { status: 'ok', armIndex: 1 }] } });
  expect(projected.scenarios[2].result).toMatchObject({ caseName: 'InvalidOrder', trace: { track: 'Error', stages: [{ status: 'error', armIndex: 1 }, { status: 'bypassed' }] } });
  expect(JSON.stringify(projected)).not.toContain('emittedJs');

  const extra = [{ Channel: 'Direct', DiscountPct: '0', OrderTotal: '1.005', Qty: 1 }];
  const custom = JSON.parse(await call('validate_symbolic_core', { files, sampleInputs: extra }));
  expect(custom.valid).toBe(true);
  expect(custom.scenarios[0].result.displayText).toBe('AutoApproved (1.01)');

  for (const [name, expected] of [
    ['Review.fs', ['Ready', 'Ready', 'FinanceReview', 'Hold']],
    ['Validation.fs', ['Accepted', 'MissingProduct', 'InvalidQuantity', 'MissingProduct', 'Accepted', 'InvalidQuantity']],
  ] as const) {
    const files = [{ name, content: readFileSync(`src/workspace/examples/${name}`, 'utf8') }];
    const reply = JSON.parse(await call('validate_symbolic_core', { files }));
    expect(reply.valid).toBe(true);
    expect(reply.mode, JSON.stringify(reply)).toBe('live-rop');
    expect(reply.live.stages).toHaveLength(name === 'Review.fs' ? 1 : 3);
    expect(reply.scenarios.map(({ result }: { result: { caseName: string } }) => result.caseName)).toEqual(expected);
    if (name === 'Validation.fs') {
      expect(reply.scenarios[2].result.trace).toMatchObject({
        track: 'Error', stages: [{ status: 'ok', armIndex: 0 }, { status: 'error', armIndex: 1 }, { status: 'bypassed' }],
      });
    }
  }

  // Strict ROP-CONTRACT-v1 rejections (no silent static/pure-block downgrade)
  const missingContract = await callRaw('validate_symbolic_core', {
    files: [{ name: 'Block.fs', content: 'module Block\nlet evaluate (input: int) : int = input + 1' }],
  });
  expect(missingContract.isError).toBe(true);
  const missingPayload = JSON.parse(missingContract.text);
  expect(missingPayload.valid).toBe(false);
  expect(missingPayload.mode).toBe('invalid');
  expect(missingPayload.violations).toEqual(expect.arrayContaining([
    expect.objectContaining({ rule: 'ROP-02' }),
    expect.objectContaining({ rule: 'ROP-06' }),
  ]));

  const policyWithMatch = (body: string) => [{
    name: 'Policy.fs',
    content: `module Policy
type Input = { Code: int }
type Decision = Zero | Other
let decide (input: Input) : Decision =
    ${body}
/// @board samples
let samples : (string * Input) list = [ "Zero", { Code = 0 } ]`,
  }];
  for (const [code, body] of [['FS0025', 'match input.Code with | 0 -> Zero'], ['FS0026', 'match input.Code with | _ -> Other | 0 -> Zero']]) {
    const res = await callRaw('validate_symbolic_core', { files: policyWithMatch(body) });
    expect(res.isError).toBe(true);
    const parsed = JSON.parse(res.text);
    expect(parsed.valid).toBe(false);
    expect(parsed.violations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'ROP-01' })]));
    expect(parsed.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code })]));
  }

  const emptySamples = await callRaw('validate_symbolic_core', {
    files: [{
      name: 'EmptySamples.fs',
      content: `module EmptySamples
type Input = { Code: int }
type Decision = Done | Skip
let evaluate (input: Input) : Decision = Done
let decide (input: Input) : Decision = input |> evaluate
/// @board samples
let samples : (string * Input) list = []`,
    }],
  });
  expect(emptySamples.isError).toBe(true);
  expect(JSON.parse(emptySamples.text).violations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'ROP-06' })]));

  // Passing custom sampleInputs never skips failing authored @board samples
  const failingSampleWithOverride = await callRaw('validate_symbolic_core', {
    files: [{
      name: 'FailingAuthored.fs',
      content: `module FailingAuthored
type Input = { Code: int }
type Decision = Zero | NonZero
let evaluate (input: Input) : Decision =
    match input.Code with
    | 0 -> failwith "authored boom"
    | _ -> NonZero
let decide (input: Input) : Decision = input |> evaluate
/// @board samples
let samples : (string * Input) list = [ "AuthoredBoom", { Code = 0 } ]`,
    }],
    sampleInputs: [{ Code: 1 }],
  });
  expect(failingSampleWithOverride.isError).toBe(true);
  expect(JSON.parse(failingSampleWithOverride.text).violations).toEqual(
    expect.arrayContaining([expect.objectContaining({ rule: 'ROP-06' })]),
  );

  const multiFile = await callRaw('validate_symbolic_core', {
    files: [
      { name: 'One.fs', content: 'module One\nlet v = 1' },
      { name: 'Two.fs', content: 'module Two\nlet x = One.v + 1' },
    ],
  });
  expect(multiFile.isError).toBe(true);
  expect(JSON.parse(multiFile.text).violations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'ROP-01' })]));

  // export_board_url refuses invalid policies
  const rejectedExport = await callRaw('export_board_url', {
    files: [{ name: 'Broken.fs', content: 'module Broken\nlet x = 1' }],
  });
  expect(rejectedExport.isError).toBe(true);
  const rejectedPayload = JSON.parse(rejectedExport.text);
  expect(rejectedPayload.valid).toBe(false);
  expect(rejectedPayload.url).toBeUndefined();
  expect(rejectedPayload.violations.length).toBeGreaterThan(0);

  const validationFiles = [{ name: 'Validation.fs', content: readFileSync('src/workspace/examples/Validation.fs', 'utf8') }];
  const { valid, url, readOnly, scenarioCount } = JSON.parse(await call('export_board_url', { files: validationFiles }));
  expect(valid).toBe(true);
  expect(readOnly).toBe(true);
  expect(scenarioCount).toBe(6);
  const parsed = new URL(url);
  expect(parsed.search).toBe('');
  expect(workspaceFromHash(parsed.hash)?.files).toEqual(validationFiles);
  expect(stderr).toBe('');
  console.log('MCP stdio: ROP-CONTRACT-v1 strict gate, 27 source scenarios across 1/2/3 stages, decimal midpoint, FS0025/FS0026 blockers, gated board link');
}, 30_000);
