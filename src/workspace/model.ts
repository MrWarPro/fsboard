import type { WorkspaceFile } from '../analysis/types';

export interface Workspace {
  version: 1; title: string; question: string; notes: string;
  files: WorkspaceFile[]; entryPoint: string; entryPoints?: string[];
}
export const MAX_FILES = 12;
export const MAX_SOURCE_BYTES = 200_000;
export const MAX_LINK_LENGTH = 16_000;

export function validateWorkspace(value: unknown): Workspace {
  if (!value || typeof value !== 'object') throw new Error('This is not a board workspace.');
  const w = value as Record<string, unknown>;
  if (w.version !== 1) throw new Error('This workspace version is not supported.');
  for (const key of ['title', 'question', 'notes', 'entryPoint']) {
    if (typeof w[key] !== 'string' || (w[key] as string).length > 4000) throw new Error(`Invalid ${key}.`);
  }
  const entryPoints = w.entryPoints;
  if (entryPoints !== undefined && (!Array.isArray(entryPoints) || entryPoints.length > 12
    || entryPoints.some(x => typeof x !== 'string' || !x.trim() || x.length > 400)
    || new Set(entryPoints).size !== entryPoints.length)) throw new Error('Invalid ordered entry points.');
  if (!Array.isArray(w.files) || !w.files.length || w.files.length > MAX_FILES) throw new Error(`Choose 1–${MAX_FILES} source files.`);
  const names = new Set<string>();
  let bytes = 0;
  const sourceLimitMessage = 'This preview accepts up to 200 KB of source. Choose a smaller domain slice.';
  const files = Array.from(w.files, (file: unknown) => {
    if (!file || typeof file !== 'object') throw new Error('Invalid source file.');
    const f = file as Record<string, unknown>;
    if (typeof f.name !== 'string' || !/^[\w .-]+\.fsx?$/.test(f.name) || f.name.includes('..') || f.name.length > 120) {
      throw new Error('Use simple .fs or .fsx filenames, without folders.');
    }
    if (names.has(f.name.toLowerCase())) throw new Error(`Duplicate filename: ${f.name}`);
    if (typeof f.content !== 'string') throw new Error(`Missing source for ${f.name}.`);
    // CRLF normalization can at most halve the input length.
    if (f.content.length > 2 * (MAX_SOURCE_BYTES - bytes)) throw new Error(sourceLimitMessage);
    names.add(f.name.toLowerCase());
    const content = f.content.replace(/\r\n?/g, '\n');
    bytes += new TextEncoder().encode(content).length;
    if (bytes > MAX_SOURCE_BYTES) throw new Error(sourceLimitMessage);
    return { name: f.name, content };
  });
  return { version: 1, title: w.title as string, question: w.question as string, notes: w.notes as string, entryPoint: w.entryPoint as string, files,
    ...(entryPoints?.length ? { entryPoints: [...entryPoints] } : {}) };
}

export function encodeWorkspace(workspace: Workspace): string {
  const bytes = new TextEncoder().encode(JSON.stringify(validateWorkspace(workspace)));
  return btoa(Array.from(bytes, b => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeWorkspace(encoded: string): Workspace {
  if (encoded.length > 400_000) throw new Error('This link is too large. Import a workspace file instead.');
  const bytes = Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  return validateWorkspace(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
}

export function workspaceFromHash(hash: string): Workspace | null {
  if (hash.startsWith('#board=')) return decodeWorkspace(hash.slice(7));
  if (hash.startsWith('#code=')) {
    if (hash.length > 400_000) throw new Error('This legacy link is too large.');
    return validateWorkspace({ version: 1, title: 'Imported F# snapshot', question: 'Explore this selected domain.', notes: 'Imported from a legacy single-file link.', entryPoint: '', files: [{ name: 'Shared.fsx', content: decodeURIComponent(atob(hash.slice(6))) }] });
  }
  return null;
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadWorkspace(workspace: Workspace) {
  const filename = workspace.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'domain';
  downloadTextFile(`${filename}.fsboard.json`, JSON.stringify(validateWorkspace(workspace), null, 2), 'application/json');
}
