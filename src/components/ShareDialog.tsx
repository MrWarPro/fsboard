import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, X } from 'lucide-react';
import { downloadWorkspace, encodeWorkspace, MAX_LINK_LENGTH, type Workspace } from '../workspace/model';
import type { Definition } from '../analysis/types';

export function ShareDialog({ workspace, definitions, onClose }: { workspace: Workspace; definitions: Definition[]; onClose(): void }) {
  const [included, setIncluded] = useState(workspace.files.map(f => f.name));
  const [entryPoint, setEntryPoint] = useState((definitions.find(d => d.id === workspace.entryPoint)
    ?? definitions.find(d => d.qualifiedName === workspace.entryPoint))?.id ?? '');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const items = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input, select, [tabindex="0"]') ?? []);
      const first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', trap); return () => { document.removeEventListener('keydown', trap); previous?.focus(); };
  }, []);
  const availableDefinitions = definitions.filter(d => included.includes(d.range.fileName));
  const missingFocus = !!entryPoint && !availableDefinitions.some(d => d.id === entryPoint);
  const snapshot = { ...workspace, entryPoint, files: workspace.files.filter(f => included.includes(f.name)) };
  const encoded = included.length ? encodeWorkspace(snapshot) : '';
  const url = `${location.origin}${location.pathname}#board=${encoded}`;
  const tooLarge = url.length > MAX_LINK_LENGTH;
  async function copy() {
    try { await navigator.clipboard.writeText(url); setCopied(true); setError(''); }
    catch { setError('Clipboard access is unavailable. Select and copy the link below.'); }
  }
  return <div className="modal-backdrop" onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
    <section ref={dialog} className="share-dialog" role="dialog" aria-modal="true" aria-labelledby="share-title">
      <header><div><span className="eyebrow">A snapshot, ready to read</span><h2 id="share-title">Share this domain</h2></div><button className="icon-btn" onClick={onClose} aria-label="Close sharing"><X size={20} /></button></header>
      <p>The link contains the selected source files and your context. Anyone with it can read the source and make a copy. Nothing is uploaded to a server.</p>
      <div className="share-files">{workspace.files.map(f => <label key={f.name}><input type="checkbox" checked={included.includes(f.name)} onChange={e => { setIncluded(e.target.checked ? [...included, f.name] : included.filter(n => n !== f.name)); setCopied(false); }} /><span>{f.name}</span><small>{f.content.split('\n').length} lines</small></label>)}</div>
      {included.length !== workspace.files.length && <p className="warning-text">Excluded definitions may leave references unresolved. The recipient will see diagnostics for the selected files.</p>}
      <label className="field-label">Start the reader at<select aria-label="Shared starting view" value={entryPoint} onChange={e => { setEntryPoint(e.target.value); setCopied(false); }}><option value="">Graph of included definitions</option>{missingFocus && <option value={entryPoint} disabled>{entryPoint} (file excluded)</option>}{availableDefinitions.map(d => <option key={d.id} value={d.id}>{d.qualifiedName} · {d.range.fileName}</option>)}</select></label>
      {missingFocus && <p className="warning-text">The selected starting definition is in an excluded file. Include that file or choose another starting view.</p>}
      <p className="small-muted">File order and explanations are included. The recipient opens a reader view; this is not access control. Compiler feedback is recalculated in their browser.</p>
      {!!included.length && !tooLarge && <label className="field-label">Snapshot link<input className="link-input" value={url} readOnly onFocus={e => e.target.select()} aria-label="Snapshot link" /></label>}
      {tooLarge && <p className="warning-text">This workspace is too large for a reliable link. Download it and share the workspace file instead.</p>}
      {error && <p role="alert" className="warning-text">{error}</p>}
      <footer><button className="button" disabled={!included.length || missingFocus} onClick={() => downloadWorkspace(snapshot)}><Download size={15} />Workspace file</button><button className="button primary" disabled={!included.length || tooLarge || missingFocus} onClick={copy}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? 'Copied' : 'Copy reader link'}</button></footer>
    </section>
  </div>;
}
