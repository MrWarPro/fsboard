import { describe, expect, it } from 'vitest';
import { createBoardSvg } from '../src/workspace/export';
import type { Definition, Diagnostic } from '../src/analysis/types';

describe('portable board images', () => {
  it('escapes source and context as text, never executable SVG markup', () => {
    const d: Definition = { id: '1', name: '<script>alert(1)</script>', qualifiedName: 'Test', kind: 'function', range: { fileName: 'Test.fs', startLine: 1, startColumn: 0, endLine: 1, endColumn: 3 }, references: [], signature: 'decimal<usd> -> string' };
    const notes = 'Adapted <script>alert("notes")</script> & reviewed.\nPayments remain outside this model.';
    const output = createBoardSvg('A & B', '<image href="https://example.com"/>', [d], [], notes).svg;
    expect(output).not.toContain('<script>'); expect(output).not.toContain('<image ');
    const parsed = new DOMParser().parseFromString(output, 'image/svg+xml');
    expect(parsed.querySelector('parsererror')).toBeNull();
    expect(parsed.querySelector('script')).toBeNull();
    expect(parsed.documentElement.textContent).toContain(d.name);
    expect(parsed.documentElement.textContent).toContain('decimal<usd>');
    expect(parsed.documentElement.textContent).toContain('Author notes');
    expect(parsed.documentElement.textContent).toContain('Visualized via FsBoard · fsboard.vinhtn.me');
    for (const line of notes.split('\n')) expect(parsed.documentElement.textContent).toContain(line);
  });
  it('includes diagnostic limitations in every exported view', () => {
    const svg = createBoardSvg('Domain', 'A question', [], [{ source: 'compiler', severity: 'warning', code: 'FS0025', message: 'Incomplete match', range: { fileName: 'Rules.fs', startLine: 2, startColumn: 0, endLine: 2, endColumn: 5 } }]).svg;
    expect(svg).toContain('FS0025'); expect(svg).toContain('Rules.fs:2'); expect(svg).toContain('code is not executed');
  });
  it('keeps wrapped Unicode text valid XML', () => {
    const title = 'a'.repeat(54) + '🧩\u0000\uD800';
    const { svg } = createBoardSvg(title, '', [], []);
    const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
    expect(parsed.querySelector('parsererror')).toBeNull();
    expect(parsed.documentElement.textContent).toContain('🧩\uFFFD\uFFFD');
  });
  it('identifies the separate reading layout and reports feedback omitted by the image limit', () => {
    const diagnostics: Diagnostic[] = Array.from({ length: 21 }, (_, i): Diagnostic => ({ source: 'subset', severity: 'info',
      code: 'FSBOARD_UNSUPPORTED', message: i === 20 ? 'Only in the workspace' : `Visible feedback ${i + 1}`,
      range: { fileName: 'Rules.fs', startLine: i + 1, startColumn: 0, endLine: i + 1, endColumn: 1 } }));
    const svg = createBoardSvg('Selected domain', 'A question', [], diagnostics).svg;
    expect(svg).toContain('Static reading layout');
    expect(svg).toContain('File/line labels are static references');
    expect(svg).toContain('Canvas layout and graph links are omitted');
    expect(svg).toContain('full source and relationships');
    expect(svg).toContain('showing 20 of 21 item(s)');
    expect(svg).toContain('Visible feedback 20');
    expect(svg).not.toContain('Only in the workspace');
    expect(svg).toContain('Further feedback is omitted from this image');
    expect(svg).not.toContain('Author notes');
  });
  it('labels resolved Result symbols without claiming that the whole flow preserves errors', () => {
    const range = { fileName: 'Rules.fs', startLine: 2, startColumn: 0, endLine: 2, endColumn: 80 };
    const d: Definition = { id: 'recover', name: 'recover', qualifiedName: 'Rules.recover', kind: 'function', range, references: [],
      body: { kind: 'pipeline', range, text: 'result |> Result.bind accept |> Result.defaultValue 0', stages: [
        { label: 'result', kind: 'application', range },
        { label: 'Result.bind accept', kind: 'result-bind', range },
        { label: 'Result.defaultValue 0', kind: 'application', range },
      ] } };
    const svg = createBoardSvg('Recovery', 'How is a default chosen?', [d], []).svg;
    expect(svg).toContain('[resolved Result.bind symbol]');
    expect(svg).toContain('Result.defaultValue 0');
    expect(svg).not.toMatch(/error bypass|errors? preserved|verified/i);
  });
});
