import { startAsPromise } from '@fable-org/fable-standalone/dist/fable-library-js/Async.js';
import { protectedReturn } from '@fable-org/fable-standalone/dist/fable-library-js/AsyncBuilder.js';
import { formatRopViolationsSummary, liveRopSource, LIVE_ENTRY } from './liveRop';
import type { Analysis, BlockContractReport, ContractRuleResult, RopContractViolation, WorkspaceFile } from './types';
import {
  checkBlockContract, compilerDiagnostics, EXPECTED_COMPILER_VERSION,
  projectSourceTrees, type FcsManager,
} from './fcs-adapter';

const ANALYSIS_LIMITS = { files: 12, characters: 200_000 } as const;
const OPTIONS = ['--target:library'];

function validateFiles(files: WorkspaceFile[]): void {
  const totalBytes = files.reduce((n, f) => n + new TextEncoder().encode(f.content).length, 0);
  if (!files.length || files.length > ANALYSIS_LIMITS.files
    || files.reduce((n, f) => n + f.content.length, 0) > ANALYSIS_LIMITS.characters
    || totalBytes > ANALYSIS_LIMITS.characters) {
    throw new Error(`Select 1–${ANALYSIS_LIMITS.files} files totaling at most ${ANALYSIS_LIMITS.characters.toLocaleString()} characters.`);
  }
  if (new Set(files.map(f => f.name.toLowerCase())).size !== files.length
    || files.some(f => !/^[\w .-]+\.fsx?$/.test(f.name) || f.name.includes('..'))) {
    throw new Error('Use unique local .fs or .fsx filenames without paths. Files are checked in the displayed order.');
  }
}

/** No filesystem/network resolution is allowed: the reader is the fixed local metadata map. */
export function createAnalysisRuntime(manager: FcsManager, assemblies: Map<string, Uint8Array>) {
  if (manager.Version !== EXPECTED_COMPILER_VERSION) throw new Error('Unexpected compiler version. Analysis is unavailable until the adapter is revalidated.');
  const checker = manager.CreateChecker([...assemblies.keys()].map(name => name.replace(/\.dll$/, '')), path => {
    const name = path.split(/[\\/]/).at(-1) ?? '';
    const assembly = assemblies.get(name);
    if (!assembly) throw new Error(`Reference unavailable in the bundled compiler environment: ${name}`);
    return assembly;
  }, OPTIONS);
  let previousNames = ''; let analyses = 0;

  const analyze = (files: WorkspaceFile[], revision: number): Analysis => {
    validateFiles(files);
    const started = performance.now(); const names = files.map(f => f.name); const sources = files.map(f => f.content);
    const nameKey = names.join('\n');
    if (previousNames !== nameKey || ++analyses % 20 === 0) manager.ClearCache(checker);
    previousNames = nameKey;
    const checked = files.map(file => ({ file, result: manager.ParseAndCheckFileInProject(
      checker, file.name, 'fsboard.fsproj', names, sources, OPTIONS) }));
    const errors = checked.flatMap(({ result }) => compilerDiagnostics(manager, result));
    const deduplicated = [...new Map(errors.map(error => [JSON.stringify(error), error])).values()];
    const projected = projectSourceTrees(manager, checked);
    return { revision, definitions: projected.definitions, diagnostics: [...deduplicated, ...projected.diagnostics],
      elapsedMs: performance.now() - started, checker: 'fcs' };
  };

  const compileBlock = async (file: WorkspaceFile, entrypoint?: string): Promise<BlockContractReport> => {
    validateFiles([file]);
    if (previousNames !== file.name || ++analyses % 20 === 0) manager.ClearCache(checker);
    previousNames = file.name;
    const result = manager.ParseAndCheckFileInProject(
      checker, file.name, 'fsboard.fsproj', [file.name], [file.content], OPTIONS);
    const report = checkBlockContract(manager, file, result, entrypoint);
    if (!report.valid || !manager.CompileToTargetAst || !manager.PrintTargetAst || !startAsPromise || !protectedReturn) {
      return report;
    }
    const fableResult = manager.CompileToTargetAst('fable-library-js', result, file.name, false, 'JavaScript');
    if (fableResult.FableErrors?.length) {
      return {
        ...report,
        valid: false,
        rules: report.rules.map(rule => rule.id === 'RULE-02'
          ? { ...rule, status: 'fail', message: `Fable JS emit error: ${fableResult.FableErrors![0].Message}` }
          : rule),
      };
    }
    let emittedJs = '';
    const writer = {
      Write: (chunk: string) => { emittedJs += chunk; return protectedReturn!(); },
      AddSourceMapping: () => {},
      MakeImportPath: (path: string) => path,
      Dispose: () => {},
    };
    await startAsPromise(manager.PrintTargetAst(fableResult, writer));
    return { ...report, emittedJs };
  };

  const prepareLive = async (files: WorkspaceFile[], analysis: Analysis): Promise<Analysis> => {
    if (files.length !== 1) {
      const violations: RopContractViolation[] = [{
        rule: 'ROP-01',
        message: 'Live ROP Switchboard requires exactly 1 self-contained .fs file.',
        fixHint: 'Combine Layer 1 private mechanics and Layer 2 public policy into a single self-contained .fs file.',
      }];
      return { ...analysis, liveViolations: violations, liveReason: formatRopViolationsSummary(violations) };
    }
    const candidate = liveRopSource(files[0], analysis);
    if (!candidate.ok) {
      return { ...analysis, liveViolations: candidate.violations, liveReason: formatRopViolationsSummary(candidate.violations) };
    }
    let report: BlockContractReport;
    try {
      const traced = candidate.tracedFile ? await compileBlock(candidate.tracedFile, LIVE_ENTRY).catch(() => undefined) : undefined;
      report = traced?.valid && traced.emittedJs ? traced : await compileBlock(candidate.file, LIVE_ENTRY);
    } catch (error) {
      const violations: RopContractViolation[] = [{
        rule: 'ROP-05',
        message: error instanceof Error ? error.message : 'Fable could not emit this policy.',
        fixHint: 'Simplify unsupported F# runtime features so Fable can emit pure JavaScript.',
      }];
      return { ...analysis, liveViolations: violations, liveReason: formatRopViolationsSummary(violations) };
    }
    if (!report.valid || !report.emittedJs) {
      const mapRule = (rule: ContractRuleResult): RopContractViolation => ({
        rule: rule.id === 'RULE-01' ? 'ROP-02' : rule.id === 'RULE-04' ? 'ROP-05' : 'ROP-01',
        message: rule.message,
        range: rule.range,
        fixHint: rule.id === 'RULE-01'
          ? 'Declare an explicit `(input: InputRecord) : OutputType` signature on `decide`.'
          : rule.id === 'RULE-04'
            ? 'Ensure all public input and outcome types are Fable-serializable pure F# types.'
            : 'Remove impure/imperative constructs or Fable emit errors and keep pattern matches exhaustive.',
      });
      const failed = report.rules.filter(rule => rule.status === 'fail').map(mapRule);
      const violations: RopContractViolation[] = failed.length ? failed : [{
        rule: 'ROP-05',
        message: 'Fable could not emit JavaScript for this policy.',
        fixHint: 'Ensure the file uses only Fable-supported pure F# core constructs.',
      }];
      return { ...analysis, liveViolations: violations, liveReason: formatRopViolationsSummary(violations) };
    }
    return { ...analysis, live: { ...candidate.plan, emittedJs: report.emittedJs }, liveViolations: [] };
  };

  return { analyze, compileBlock, prepareLive };
}

export function createAnalysisEngine(manager: FcsManager, assemblies: Map<string, Uint8Array>) {
  return createAnalysisRuntime(manager, assemblies).analyze;
}
