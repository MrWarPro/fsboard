import type { Diagnostic, ExpressionView, FlowStage, MatchArm, SourceRange } from '../analysis/types';

/** Clean raw empty compiler fallback suffixes for UI display without altering analysis data. */
export function cleanDiagnosticHelp(help?: string): string {
  if (!help) return '';
  return help
    .replace(/\s*Original compiler message:\s*internal error:\s*$/i, '')
    .trim();
}

export function diagnosticLabel(diagnostic: Diagnostic): string {
  switch (diagnostic.code) {
    case 'FS0001': return 'Type mismatch';
    case 'FS0025': return 'Incomplete match';
    case 'FS0026': return 'Unreachable pattern';
    case 'FS0039': return 'Name not defined';
    default: return diagnostic.severity === 'error' ? 'Compiler error' : 'Compiler warning';
  }
}

function containsRange(outer: SourceRange | undefined, inner: SourceRange): boolean {
  return !!outer && outer.fileName === inner.fileName
    && (inner.startLine > outer.startLine || inner.startLine === outer.startLine && inner.startColumn >= outer.startColumn)
    && (inner.startLine < outer.endLine || inner.startLine === outer.endLine && inner.startColumn < outer.endColumn)
    && (inner.endLine < outer.endLine || inner.endLine === outer.endLine && inner.endColumn <= outer.endColumn);
}

function canShowInline(diagnostic: Diagnostic): boolean {
  return diagnostic.source === 'compiler' && diagnostic.severity !== 'info' && diagnostic.code !== 'FS0025';
}

export function matchArmDiagnosticPart(arm: MatchArm, diagnostic: Diagnostic): 'pattern' | 'guard' | 'outcome' | 'branch' | undefined {
  if (!canShowInline(diagnostic)) return;
  const range = diagnostic.range;
  if (!containsRange(arm.range, range)) return;
  if (containsRange(arm.patternRange, range)) return 'pattern';
  if (containsRange(arm.guardRange, range)) return 'guard';
  if (containsRange(arm.bodyView?.range, range)) return 'outcome';
  return 'branch';
}

export function stageHasDiagnostic(stage: FlowStage, diagnostic: Diagnostic): boolean {
  return canShowInline(diagnostic) && containsRange(stage.range, diagnostic.range);
}

export function hasInlineDiagnostic(view: ExpressionView | undefined, diagnostic: Diagnostic): boolean {
  if (view?.binding) {
    return hasInlineDiagnostic(view.binding.value, diagnostic) || hasInlineDiagnostic(view.binding.continuation, diagnostic);
  }
  if (view?.kind === 'match') {
    return !!view.arms?.some(arm => matchArmDiagnosticPart(arm, diagnostic)) || hasInlineDiagnostic(view.subject?.pipeline, diagnostic);
  }
  return !!view?.stages?.some(stage => stageHasDiagnostic(stage, diagnostic));
}

export interface SignatureParam {
  name?: string;
  type: string;
}

export interface ParsedSignatureContract {
  kind: 'function' | 'value' | 'type' | 'raw';
  params: SignatureParam[];
  returnType?: string;
  raw: string;
}

function unwrapOuterParens(expr: string): string {
  const s = expr.trim();
  if (!s.startsWith('(') || !s.endsWith(')')) return s;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0 && i < s.length - 1) return s;
    }
  }
  return depth === 0 ? s.slice(1, -1).trim() : s;
}

const closingDelimiter: Record<string, string> = { '(': ')', '<': '>', '[': ']', '{': '}' };

function splitTopLevelArrows(expr: string): string[] {
  const segments: string[] = [];
  const stack: string[] = [];
  let start = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '-' && expr[i + 1] === '>') {
      if (stack.length === 0) {
        segments.push(expr.slice(start, i).trim());
        start = i + 2;
      }
      i++;
    } else if (Object.hasOwn(closingDelimiter, ch)) {
      stack.push(closingDelimiter[ch]);
    } else if (')>]}'.includes(ch) && stack.pop() !== ch) {
      return [];
    }
  }
  segments.push(expr.slice(start).trim());
  return stack.length === 0 && segments.every(Boolean) ? segments : [];
}

function parseParamSegment(seg: string): SignatureParam {
  const named = /^(\??[\p{L}_][\p{L}\p{N}_']*)\s*:\s*(.+)$/u.exec(seg);
  return named ? { name: named[1], type: named[2] } : { type: seg };
}

/**
 * Parses a raw F# compiler signature string (e.g. `val discount : tier: Tier -> amount: decimal -> decimal`)
 * into explicit Input Chips and an Output Badge so readers do not pay the cognitive tax of parsing raw FSI output.
 */
export function parseSignatureContract(signature?: string): ParsedSignatureContract {
  const raw = (signature ?? '').trim();
  if (!raw) return { kind: 'raw', params: [], raw };
  if (raw.startsWith('type ') || raw.startsWith('[<Measure>]')) {
    return { kind: 'type', params: [], raw };
  }

  // Only split a recognized tooltip header. Keep quoted identifiers and
  // constraints verbatim where a display-only splitter cannot interpret them.
  const val = /^val\s+(?:[\p{L}_][\p{L}\p{N}_']*|\([^()]+\))\s*:\s*(.+)$/u.exec(raw);
  if (!val || raw.includes('``') || /\swhen\s/.test(raw)) return { kind: 'raw', params: [], raw };
  const segments = splitTopLevelArrows(unwrapOuterParens(val[1]));

  if (segments.length >= 2) {
    const returnType = segments[segments.length - 1];
    const params = segments.slice(0, -1).map(parseParamSegment);
    return { kind: 'function', params, returnType, raw };
  }

  if (segments.length === 1) {
    return { kind: 'value', params: [], returnType: segments[0], raw };
  }

  return { kind: 'raw', params: [], raw };
}
