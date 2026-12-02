import type { MatchArm } from '../analysis/types';

export interface ArmDisplay {
  primary: string;
  guard?: string;
}

/** Splits an F# match arm into its pattern and optional guard while keeping exact F# expressions. */
export function armParts(arm: MatchArm): ArmDisplay {
  const rawPattern = arm.pattern.replace(/^\((.*)\)$/, '$1').trim();
  const guardPipe = arm.guardPipe;
  const guardText = guardPipe
    ? [guardPipe.negated ? 'not' : '', guardPipe.predicate.callee.text,
      ...guardPipe.predicate.arguments.map(argument => argument.text)].filter(Boolean).join(' ')
    : arm.guard?.trim() ?? '';

  if (rawPattern === '_') {
    return guardText ? { primary: guardText } : { primary: 'Otherwise' };
  }
  return guardText ? { primary: rawPattern, guard: guardText } : { primary: rawPattern };
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\' && i + 1 < text.length) { i++; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"');
  }
  return trimmed;
}

/**
 * Formats an F# union case display string for calmer visual presentation (strips outer tuple
 * parentheses and string quotes, joins fields with ` · `). Raw `displayText` stays intact in
 * `[data-testid="rop-outcome"]` for tests, screen readers, and MCP parity.
 */
export function formatOutcomeDetail(displayText: string | undefined, caseName: string): string {
  if (!displayText || displayText === caseName) return '';
  let rest = displayText.startsWith(`${caseName} (`) && displayText.endsWith(')')
    ? displayText.slice(caseName.length + 2, -1)
    : displayText.startsWith(`${caseName} `)
      ? displayText.slice(caseName.length + 1)
      : displayText;
  rest = rest.trim();
  if (!rest) return '';
  return splitTopLevelCommas(rest).map(stripOuterQuotes).filter(Boolean).join(' · ');
}
