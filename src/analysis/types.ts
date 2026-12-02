export interface WorkspaceFile { name: string; content: string }
/** Lines are 1-based; columns are 0-based, end exclusive. */
export interface SourceRange { fileName: string; startLine: number; startColumn: number; endLine: number; endColumn: number }
export interface Diagnostic {
  source: 'compiler' | 'subset'; severity: 'error' | 'warning' | 'info';
  code: string; message: string; range: SourceRange; help?: string;
}
export interface SourceArgument { text: string; range: SourceRange; targetId?: string; isFunction?: boolean; inputParameter?: boolean }
export interface SourceApplication { callee: SourceArgument; arguments: SourceArgument[]; collection?: 'map' | 'choose' | 'groupBy' | 'fold' | 'exists' }
export interface UnionCaseSite { typeId: string; name: string; range: SourceRange }
export interface BranchOutcome {
  case: UnionCaseSite; tone?: 'applied' | 'ignored' | 'rejected';
  detail?: SourceArgument;
  stateCase?: UnionCaseSite;
  events?: UnionCaseSite[];
}
export interface BoardAnnotation { title?: string; samples?: boolean; featuredSamples?: number[]; notes: { kind: 'note' | 'effect' | 'code' | 'why'; text: string; range: SourceRange }[] }
export interface FlowStage {
  application?: SourceApplication;
  inputParameter?: boolean;
  isOkWrapper?: boolean;
  label: string; range: SourceRange; targetId?: string;
  kind: 'application' | 'result-map' | 'result-bind';
}
export interface ActivePatternCase { id: string; name: string; index: number; range: SourceRange }
export interface ActivePatternUse { caseId: string; definitionId: string; range: SourceRange }
export interface MatchArm {
  pattern: string; guard?: string; body: string; range: SourceRange;
  activePatternUses?: ActivePatternUse[]; returnCase?: UnionCaseSite;
  innerReturnCase?: UnionCaseSite;
  bodyView?: ExpressionView; patternRange?: SourceRange; guardRange?: SourceRange;
  guardPipe?: { input: SourceArgument; predicate: SourceApplication; negated?: boolean };
}
export interface ExpressionView {
  kind: 'composition' | 'pipeline' | 'match' | 'expression' | 'unsupported';
  application?: SourceApplication; subject?: { text: string; range: SourceRange; pipeline?: ExpressionView; application?: SourceApplication };
  wrappedOk?: ExpressionView;
  returnCase?: UnionCaseSite;
  outcome?: BranchOutcome;
  binding?: { name: string; value: ExpressionView; continuation: ExpressionView };
  text: string; range: SourceRange; stages?: FlowStage[]; arms?: MatchArm[];
}
export interface Definition {
  id: string; name: string; qualifiedName: string;
  kind: 'record' | 'union' | 'measure' | 'function' | 'value' | 'active-pattern' | 'unsupported';
  range: SourceRange; signature?: string; members?: { name: string; type: string; tuplePayload?: boolean }[];
  body?: ExpressionView; references: string[];
  annotation?: BoardAnnotation;
  private?: boolean;
  privateRepresentation?: boolean;
  explicitSignature?: { input: string; output: string; parameter?: string };
  contract?: 'message' | 'outcome';
  acceptsCases?: UnionCaseSite[];
  returnsCases?: UnionCaseSite[];
  activePattern?: { partial: boolean; cases: ActivePatternCase[] };
  activePatternUses?: ActivePatternUse[];
}
export type ContractRuleId = 'RULE-01' | 'RULE-02' | 'RULE-03' | 'RULE-04';
export interface ContractRuleResult {
  id: ContractRuleId;
  label: string;
  status: 'pass' | 'fail' | 'info';
  message: string;
  range?: SourceRange;
}
export interface SocketProjection {
  inputTypeName: string;
  inputKind: 'record' | 'union' | 'primitive';
  inputFields?: { name: string; type: string }[];
  outputTypeName: string;
  outputKind: 'union' | 'result' | 'option' | 'record' | 'primitive';
  outputCases?: { name: string; payloadType?: string }[];
}
export interface BlockContractReport {
  valid: boolean;
  moduleName: string;
  entrypointName: string;
  signatureText: string;
  rules: ContractRuleResult[];
  sockets?: SocketProjection;
  diagnostics: Diagnostic[];
  emittedJs?: string;
}
export interface SandboxExecutionResult {
  ok: boolean;
  elapsedMs: number;
  caseName?: string;
  valueJson?: unknown;
  displayText: string;
  error?: string;
  timedOut?: boolean;
  scenarios?: { label: string; input: Record<string, unknown> }[];
  trace?: {
    track: 'Decision' | 'Ok' | 'Error';
    stages: { stageId: string; status: 'ok' | 'error' | 'bypassed'; armIndex?: number; routedCase?: string }[];
  };
}
export const ROP_CONTRACT_VERSION = 'ROP-CONTRACT-v1' as const;
export type RopContractRuleId =
  | 'ROP-01'
  | 'ROP-02'
  | 'ROP-03'
  | 'ROP-04'
  | 'ROP-05'
  | 'ROP-06';

export interface RopContractViolation {
  rule: RopContractRuleId;
  message: string;
  range?: SourceRange;
  fixHint: string;
}

export interface Analysis {
  revision: number; definitions: Definition[]; diagnostics: Diagnostic[];
  elapsedMs: number; checker: 'fcs' | 'unavailable';
  live?: import('./liveRop').LiveRopArtifact;
  liveReason?: string;
  liveViolations?: RopContractViolation[];
}
export type AnalysisPhase = 'loading' | 'checking';
export type AnalysisWorkerReply =
  | { type: 'status'; revision: number; phase: AnalysisPhase; message: string }
  | { type: 'result'; analysis: Analysis }
  | { type: 'block-compiled'; revision: number; report: BlockContractReport }
  | { type: 'error'; revision: number; message: string };
export interface AnalysisClient {
  analyze(files: WorkspaceFile[], revision: number, live?: boolean): void;
  compileBlock?(file: WorkspaceFile, revision: number): void;
  dispose(): void;
}
