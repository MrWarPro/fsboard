import type { Definition, Diagnostic } from '../analysis/types';

function escapeXml(text: string) {
  return text
    .replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '\uFFFD')
    .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
}
function wrap(text: string, columns = 85): string[] {
  return text.split('\n').flatMap(line => {
    const chunks: string[] = [];
    let rest = line;
    while (rest.length > columns) {
      const space = rest.lastIndexOf(' ', columns);
      let split = space > columns / 2 ? space : columns;
      if ((rest.codePointAt(split - 1) ?? 0) > 0xFFFF) split--;
      chunks.push(rest.slice(0, split));
      rest = rest.slice(split).trimStart();
    }
    return [...chunks, rest];
  });
}

/** A separate static reading layout, without scripts, external assets or canvas geometry. */
export function createBoardSvg(title: string, question: string, definitions: Definition[], diagnostics: Diagnostic[], notes = '') {
  const parts: string[] = []; let y = 40;
  const text = (value: string, x: number, color = '#cbd5e1', size = 12, mono = false) => {
    parts.push(`<text x="${x}" y="${y}" fill="${color}" font-size="${size}" font-family="${mono ? 'monospace' : 'sans-serif'}">${escapeXml(value)}</text>`);
  };
  for (const line of wrap(title, 55)) { text(line, 32, '#edf5fa', 23); y += 30; }
  for (const line of wrap(question)) { text(line, 32); y += 19; }
  y += 7;
  for (const line of [
    'Static reading layout · selected definitions · code is not executed',
    'File/line labels are static references. Canvas layout and graph links are omitted.',
    'Open the workspace snapshot for full source and relationships.',
  ]) { text(line, 32, '#93a4b8', 10); y += 18; }
  if (notes.trim()) {
    y += 8; text('Author notes', 32, '#74d9bc', 11); y += 20;
    for (const line of wrap(notes)) { text(line, 32); y += 19; }
  }
  y += 12;
  for (const d of definitions) {
    const unsupported = d.kind === 'unsupported' || d.body?.kind === 'unsupported';
    const lines: { text: string; color?: string }[] = [];
    if (d.signature) lines.push(...wrap(d.signature).map(text => ({ text, color: '#74d9bc' })));
    if (d.members) lines.push(...d.members.flatMap(m => wrap(`${m.name}${m.type ? ' : ' + m.type : ''}`).map(text => ({ text }))));
    if (d.body?.stages) lines.push(...d.body.stages.flatMap((s, i) => {
      const symbol = s.kind === 'result-map' ? 'Result.map' : s.kind === 'result-bind' ? 'Result.bind' : undefined;
      return wrap(`${i + 1}. ${s.label}${symbol ? `  [resolved ${symbol} symbol]` : ''}`).map(text => ({ text }));
    }));
    else if (d.body?.arms) lines.push(...d.body.arms.flatMap(a => wrap(`${a.pattern}${a.guard ? ' when ' + a.guard : ''} → ${a.body}`).map(text => ({ text }))));
    else if (d.body) lines.push(...wrap(d.body.text).map(text => ({ text })));
    const height = 75 + lines.length * 19;
    parts.push(`<rect x="24" y="${y - 16}" width="752" height="${height}" rx="8" fill="#141e2a" stroke="#304052"${unsupported ? ' stroke-dasharray="4 4"' : ''}/>`);
    text(`${d.name} · ${d.body?.kind ?? d.kind}`, 42, '#edf5fa', 15); y += 26;
    for (const line of lines) { text(line.text, 42, line.color, 12, true); y += 19; }
    text(`${d.range.fileName}:${d.range.startLine}${unsupported ? ' · Source preserved; not projected' : ''}`, 42, '#93a4b8', 10); y += 58;
  }
  text(`Workspace feedback: showing ${Math.min(20, diagnostics.length)} of ${diagnostics.length} item(s).`, 32, diagnostics.length ? '#eac27d' : '#93a4b8', 11); y += 22;
  for (const diagnostic of diagnostics.slice(0, 20)) {
    for (const line of wrap(`${diagnostic.code} · ${diagnostic.range.fileName}:${diagnostic.range.startLine} · ${diagnostic.message}`)) { text(line, 32, '#eac27d', 11); y += 18; }
  }
  if (diagnostics.length > 20) { text('Further feedback is omitted from this image. Open the workspace snapshot to read all items.', 32, '#eac27d', 11); y += 20; }
  y += 15; text('Visualized via FsBoard · fsboard.vinhtn.me', 32, '#74d9bc', 11); y += 25;
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="${y}" viewBox="0 0 800 ${y}"><rect width="800" height="${y}" fill="#0b1018"/>${parts.join('')}</svg>`, width: 800, height: y };
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function exportBoard(format: 'svg' | 'png', title: string, question: string, definitions: Definition[], diagnostics: Diagnostic[], notes = '') {
  const { svg, width, height } = createBoardSvg(title, question, definitions, diagnostics, notes);
  const name = title.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'domain';
  if (format === 'svg') { save(new Blob([svg], { type: 'image/svg+xml' }), `${name}.svg`); return; }
  if (width * height * 4 > 16_000_000) throw new Error('This view is too large for PNG. Choose a focused definition or export SVG.');
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const image = new Image(); image.src = url; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = width * 2; canvas.height = height * 2;
    const context = canvas.getContext('2d'); if (!context) throw new Error('Image export is unavailable in this browser.');
    context.scale(2, 2); context.drawImage(image, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('Could not create PNG. Try SVG instead.')), 'image/png'));
    save(blob, `${name}.png`);
  } finally { URL.revokeObjectURL(url); }
}
