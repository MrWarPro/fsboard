import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, Blocks, BookOpen, Check, ChevronDown,
  ChevronRight, FolderInput, Github, Info, Link2, LoaderCircle, Monitor, Moon,
  PanelLeftClose, PanelLeftOpen, RotateCcw, Sun, Trash2, TriangleAlert, WrapText, X,
} from 'lucide-react';
import type { Analysis, AnalysisClient, AnalysisPhase, Definition, Diagnostic, SourceRange } from './analysis/types';
import { runRopInSandbox } from './analysis/sandboxClient';
import { filesWorkspace, projectForAgent } from './mcp/contract';
import { registerWebMcp, type WebMcpActions } from './mcp/webAdapter';
import { createAnalysisClient } from './analysis/client';
import { EditHint } from './components/EditHint';
import { GuidePopover } from './components/GuidePopover';
import { LiveRopPanel, type RopSampleSelection } from './components/LiveRopPanel';
import { liveRopSource, type LiveRopArtifact, type LiveRopPlan } from './analysis/liveRop';
import liftSpec from 'virtual:lift-spec';
import { changePromoThreshold, readPromoThreshold } from './playground/promoFSharp';
import { ShareDialog } from './components/ShareDialog';
import { cleanDiagnosticHelp, diagnosticLabel } from './components/diagnosticDisplay';
import { createBlankPolicyWorkspace, EXAMPLES, freshExample } from './workspace/examples';
import { downloadTextFile, validateWorkspace, workspaceFromHash, type Workspace } from './workspace/model';
import { exportBoard } from './workspace/export';
import { useNavigationGuard } from './workspace/useNavigationGuard';
import {
  applyDocumentTheme, readStoredTheme, readSystemTheme, resolveTheme,
  subscribeSystemTheme, writeStoredTheme, type ResolvedTheme, type ThemePreference,
} from './theme';

const emptyAnalysis: Analysis = { revision: -1, definitions: [], diagnostics: [], elapsedMs: 0, checker: 'unavailable' };

function usePopoverDismiss(
  open: boolean,
  setOpen: (next: boolean) => void,
  triggerRef: React.RefObject<HTMLButtonElement | null>,
  dialogRef: React.RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    if (!open) return;
    dialogRef.current?.querySelector<HTMLElement>('button, input, textarea')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as globalThis.Node | null;
      if (!dialogRef.current?.contains(target) && !triggerRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, setOpen, triggerRef, dialogRef]);
}

function initialState() {
  const params = new URLSearchParams(location.search);
  const example = EXAMPLES.find(ex => ex.id === params.get('example')) ?? EXAMPLES[0];
  const exampleId = example.id;
  try {
    const shared = workspaceFromHash(location.hash);
    if (shared) {
      return {
        workspace: shared,
        reader: true,
        error: '',
        exampleId: '',
      };
    }
    return {
      workspace: freshExample(exampleId),
      reader: false,
      error: '',
      exampleId,
    };
  } catch (error) {
    return {
      workspace: freshExample(exampleId),
      reader: false,
      error: `Could not open this snapshot: ${String(error)}`,
      exampleId,
    };
  }
}

export function App() {
  const [initial] = useState(initialState);
  const [liveFallback, setLiveFallback] = useState<{ revision: number; message: string }>();
  const [replay, setReplay] = useState<{ revision: number; selection: RopSampleSelection | { label: string } }>();
  const [showEditHint, setShowEditHint] = useState(false);
  const [guideResult, setGuideResult] = useState<{ label?: string; outcome?: string }>();
  const [workspace, setWorkspace] = useState<Workspace>(initial.workspace);
  const [exampleId, setExampleId] = useState(initial.exampleId);
  const [reader, setReader] = useState(initial.reader);
  const [requiresTrust, setRequiresTrust] = useState(initial.reader);
  const [trusted, setTrusted] = useState(false);
  const executionAllowed = !requiresTrust || trusted;
  const [showSource, setShowSource] = useState(!initial.reader);
  const [mobilePane, setMobilePane] = useState<'board' | 'source'>('board');
  const [activeFile, setActiveFile] = useState(initial.workspace.files.at(-1)!.name);
  const [analysis, setAnalysis] = useState<Analysis>(emptyAnalysis);
  const [compilerPhase, setCompilerPhase] = useState<AnalysisPhase>('loading');
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState(initial.error);
  const [revision, setRevision] = useState(0);
  const [retry, setRetry] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [showContext, setShowContext] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [themePreference, setThemePreference] = useState<ThemePreference>(readStoredTheme);
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(readSystemTheme);
  const resolvedTheme = resolveTheme(themePreference, systemTheme);
  const [pendingRange, setPendingRange] = useState<SourceRange | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [sourceWidth, setSourceWidth] = useState<number>();
  const [resizingSplit, setResizingSplit] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);

  const client = useRef<AnalysisClient | null>(null);
  const workspaceRef = useRef<HTMLElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const contextBtnRef = useRef<HTMLButtonElement>(null);
  const contextDialogRef = useRef<HTMLElement>(null);
  const diagBtnRef = useRef<HTMLButtonElement>(null);
  const diagDialogRef = useRef<HTMLElement>(null);
  const boardTabRef = useRef<HTMLButtonElement>(null);
  const sourceTabRef = useRef<HTMLButtonElement>(null);
  const lastRopSelection = useRef<RopSampleSelection | undefined>(undefined);
  const lastValidRop = useRef<{ artifact: LiveRopPlan | LiveRopArtifact; definitions: Definition[] } | undefined>(undefined);
  const latestRevision = useRef(revision);

  const current = analysis.revision === revision && !failure;
  const file = workspace.files.find(f => f.name === activeFile) ?? workspace.files[0];
  const sourceDiagnostics = useMemo(() => {
    const byLine = new Map<number, Diagnostic[]>();
    if (current) for (const issue of analysis.diagnostics) {
      if (issue.source !== 'compiler' || issue.severity === 'info' || issue.range.fileName !== file.name) continue;
      const line = issue.range.startLine;
      const issues = byLine.get(line) ?? [];
      issues.push(issue);
      byLine.set(line, issues);
    }
    return byLine;
  }, [analysis.diagnostics, current, file.name]);
  const example = EXAMPLES.find(e => e.id === exampleId);

  const ensureClient = useCallback(() => {
    if (client.current) return client.current;
    setFailure('');
    setCompilerPhase('loading');
    const instance = createAnalysisClient(
      result => {
        if (result.revision === latestRevision.current) {
          setAnalysis(result);
          setFailure('');
        }
      },
      message => setFailure(message),
      (_, phase) => setCompilerPhase(phase),
    );
    client.current = instance;
    return instance;
  }, []);

  useEffect(() => {
    return () => {
      client.current?.dispose();
      client.current = null;
    };
  }, [retry]);

  useEffect(() => {
    const activeClient = ensureClient();
    const timer = setTimeout(() => activeClient.analyze(workspace.files, revision, executionAllowed), 350);
    return () => clearTimeout(timer);
  }, [workspace.files, revision, retry, ensureClient, executionAllowed]);

  const replaceWorkspace = useCallback((next: Workspace, asReader: boolean, preset = '') => {
    lastValidRop.current = undefined;
    setRequiresTrust(asReader);
    setTrusted(false);
    setLiveFallback(undefined);
    setReplay(undefined);
    lastRopSelection.current = undefined;
    setGuideResult(undefined);
    setShowEditHint(false);
    setWorkspace(next);
    setRevision(++latestRevision.current);
    setAnalysis(emptyAnalysis);
    setFailure('');
    setReader(asReader);
    setShowSource(!asReader);
    setMobilePane('board');
    setActiveFile(next.files.at(-1)!.name);
    setExampleId(preset);
    setDirty(false);
    setShowContext(false);
    setShowDiagnostics(false);
    setNotice('');
    setPendingRange(null);
    setShowShare(false);
  }, []);

  const openHash = useCallback((hash: string) => {
    try {
      const w = workspaceFromHash(hash);
      if (w) replaceWorkspace(w, true);
    } catch (e) {
      setNotice(`Could not open snapshot: ${String(e)}`);
    }
  }, [replaceWorkspace]);

  useNavigationGuard(dirty, openHash);
  usePopoverDismiss(showContext, setShowContext, contextBtnRef, contextDialogRef);
  usePopoverDismiss(showDiagnostics, setShowDiagnostics, diagBtnRef, diagDialogRef);

  useEffect(() => {
    if (!pendingRange || !editor.current || file.name !== pendingRange.fileName) return;
    const lines = editor.current.value.split('\n');
    const offset = (line: number, col: number) =>
      lines.slice(0, Math.max(0, line - 1)).reduce((n, s) => n + s.length + 1, 0) + col;
    const start = offset(pendingRange.startLine, pendingRange.startColumn);
    const end = Math.max(start + 1, offset(pendingRange.endLine, pendingRange.endColumn));
    editor.current.focus();
    editor.current.setSelectionRange(start, end);
    const area = editor.current;
    area.scrollLeft = 0;
    if (wordWrap) {
      // Measure the wrapped lines above the selection at the editor's actual width.
      const probe = area.cloneNode(false) as HTMLTextAreaElement;
      probe.style.cssText = `position:absolute;visibility:hidden;height:0;width:${area.clientWidth}px;padding-block:0;overflow:hidden`;
      probe.value = area.value.slice(0, start) + ' ';
      area.after(probe);
      area.scrollTop = Math.max(0, probe.scrollHeight - 4 * 22);
      probe.remove();
    } else {
      area.scrollTop = Math.max(0, (pendingRange.startLine - 4) * 22);
    }
    setScrollTop(area.scrollTop);
    setPendingRange(null);
  }, [file, pendingRange, showSource, mobilePane, wordWrap]);

  function editFiles(files: Workspace['files'], selection: RopSampleSelection | { label: string } | undefined = lastRopSelection.current) {
    try {
      const validated = validateWorkspace({ ...workspace, files });
      setWorkspace(w => ({ ...w, files: validated.files }));
      setGuideResult(undefined);
      const nextRevision = ++latestRevision.current;
      setReplay(selection ? { revision: nextRevision, selection } : undefined);
      setRevision(nextRevision);
      setDirty(true);
      setNotice('');
    } catch (e) {
      setNotice(String(e));
    }
  }

  function resetExample(id: string) {
    if (!EXAMPLES.some(ex => ex.id === id)) return;
    replaceWorkspace(freshExample(id), false, id);
  }

  function selectExample(id: string) {
    if (dirty && !window.confirm('Replace your edits with this example? Download your workspace first to keep them.')) return;
    const next = EXAMPLES.find(ex => ex.id === id);
    if (!next) return;
    replaceWorkspace(freshExample(id), false, id);
    const url = new URL(location.href);
    url.searchParams.set('example', id);
    url.searchParams.delete('mode');
    url.hash = '';
    window.history.replaceState(null, '', url);
  }

  function goSource(range: SourceRange) {
    if (!current) {
      setNotice('The board is updating. Source links are available when this version has been checked.');
      return;
    }
    if (!workspace.files.some(f => f.name === range.fileName)) {
      setNotice('This definition is outside the selected source files.');
      return;
    }
    setActiveFile(range.fileName);
    setShowSource(true);
    setMobilePane('source');
    setShowDiagnostics(false);
    setPendingRange(range);
  }

  async function importFiles(list: FileList | null) {
    if (!list?.length) return;
    try {
      const selected = Array.from(list);
      if (selected.some(f => f.size > 400_000) || selected.reduce((n, f) => n + f.size, 0) > 400_000) {
        throw new Error('Choose a smaller domain slice (up to 200 KB of source).');
      }
      if (selected.length === 1 && selected[0].name.endsWith('.json')) {
        const w = validateWorkspace(JSON.parse(await selected[0].text()));
        if (dirty && !window.confirm('Replace your current edits with this workspace?')) return;
        replaceWorkspace(w, true);
        window.history.replaceState(null, '', location.pathname + location.search);
        return;
      }
      const files = await Promise.all(selected.map(async f => ({ name: f.name, content: await f.text() })));
      const next = validateWorkspace({
        ...workspace,
        title: files.length === 1 ? files[0].name.replace(/\.fsx?$/i, '') : 'Custom Policy',
        question: 'Choose the function or decision you want to inspect.',
        notes: 'Imported local F# source.',
        entryPoint: '',
        files,
      });
      replaceWorkspace(next, false);
      setDirty(true);
      window.history.replaceState(null, '', location.pathname + location.search);
      setActiveFile(files[0].name);
      setShowSource(true);
      setNotice('File loaded locally.');
    } catch (e) {
      setNotice(`Import failed: ${String(e)}`);
    } finally {
      if (filePicker.current) filePicker.current.value = '';
    }
  }

  function triggerImport() {
    if (dirty && !window.confirm('Replace the current source files? Download your policy first to keep edits.')) return;
    filePicker.current?.click();
  }

  function newBlankPolicy() {
    if (dirty && !window.confirm('Replace your current edits with a blank policy template?')) return;
    replaceWorkspace(createBlankPolicyWorkspace(), false);
    const url = new URL(location.href);
    url.searchParams.delete('example');
    url.searchParams.delete('mode');
    url.hash = '';
    window.history.replaceState(null, '', url);
    requestAnimationFrame(() => editor.current?.focus());
  }

  function moveFile(delta: number) {
    const i = workspace.files.findIndex(f => f.name === file.name);
    const j = i + delta;
    if (j < 0 || j >= workspace.files.length) return;
    const files = [...workspace.files];
    [files[i], files[j]] = [files[j], files[i]];
    editFiles(files);
  }

  function highlightEdit(content?: string, snippet?: string) {
    if (!example) return;
    const { file: fileName } = example.tryIt;
    const find = snippet ?? example.tryIt.find;
    const target = workspace.files.find(f => f.name === fileName);
    if (!target) return;
    setShowSource(true);
    setMobilePane('source');
    setShowDiagnostics(false);
    setActiveFile(fileName);
    const source = content ?? target.content;
    const start = source.indexOf(find);
    if (start < 0 || start !== source.lastIndexOf(find)) return;
    const before = source.slice(0, start).split('\n');
    const lines = find.split('\n');
    const startColumn = before.at(-1)!.length;
    setPendingRange({
      fileName, startLine: before.length, startColumn,
      endLine: before.length + lines.length - 1,
      endColumn: (lines.length === 1 ? startColumn : 0) + lines.at(-1)!.length,
    });
  }

  function tryChange() {
    if (!example || reader) return;
    setShowEditHint(true);
    if (!example.tryIt.experiment) highlightEdit();
  }

  function runGuideScenario() {
    const scenario = example?.tryIt.experiment?.scenario;
    if (!scenario) return;
    setMobilePane('board');
    setGuideResult(undefined);
    setReplay({ revision, selection: { label: scenario } });
  }

  const guide = example?.tryIt;
  const presetSource = example?.workspace.files.find(f => f.name === guide?.file)?.content;
  const guideOrder = file.content === presetSource ? 'original'
    : guide?.experiment && file.content === presetSource?.replace(guide.find, guide.experiment.replacement)
      ? 'reversed' : 'custom';

  function swapChecks(reverse: boolean) {
    if (!guide?.experiment || reader || guideOrder !== (reverse ? 'reversed' : 'original')) return;
    const { scenario, replacement } = guide.experiment;
    const from = reverse ? replacement : guide.find;
    const to = reverse ? guide.find : replacement;
    const content = file.content.replace(from, to);
    editFiles(workspace.files.map(f => f.name === file.name ? { ...f, content } : f), { label: scenario });
    if (reverse && example && workspace.files.length === 1) {
      const original = example.workspace;
      setDirty(workspace.notes !== original.notes || workspace.question !== original.question || workspace.title !== original.title);
    }
    highlightEdit(content, to);
  }

  function closeGuide() {
    setShowEditHint(false);
    setMobilePane('board');
    requestAnimationFrame(() => workspaceRef.current?.querySelector<HTMLButtonElement>('.rop-try-change')?.focus());
  }

  useEffect(() => {
    if (!showEditHint || showShare || showContext || showDiagnostics) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) closeGuide();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [showEditHint, showShare, showContext, showDiagnostics]);

  const errorCount = current ? analysis.diagnostics.filter(d => d.source === 'compiler' && d.severity === 'error').length : 0;
  const warnings = current ? analysis.diagnostics.filter(d => d.source === 'compiler' && d.severity === 'warning').length : 0;
  const projectionCount = current ? analysis.diagnostics.filter(d => d.source === 'subset').length : 0;
  const issueCount = current ? analysis.diagnostics.length : 0;
  useEffect(() => {
    if (current) setFeedbackOpen(issueCount > 0);
  }, [current, issueCount]);
  const unsupportedCount = analysis.definitions.filter(d => d.kind === 'unsupported' || d.body?.kind === 'unsupported').length;
  const loadingChecker = compilerPhase === 'loading';
  const busyTitle = loadingChecker ? 'Loading the F# checker' : 'Checking F# source';
  const busyDescription = loadingChecker
    ? 'Loading the compiler and reference files into this browser. The first load can take longer.'
    : 'Checking the selected files locally before drawing the board.';
  const pendingStatus = failure ? 'Checker failed' : loadingChecker ? 'Loading checker…' : 'Checking F#…';

  function renderDiagnosticList() {
    if (failure) {
      return (
        <div className="feedback-empty warning-text">
          {failure}
          <button className="text-btn" onClick={() => setRetry(r => r + 1)}>Retry checker</button>
        </div>
      );
    }
    if (!current) {
      return (
        <div className="feedback-empty">
          <LoaderCircle size={13} className="spin" />
          <span>{busyTitle}…</span>
        </div>
      );
    }
    const contractViolations = (analysis.liveViolations ?? []).filter(
      v => v.rule !== 'ROP-01' || analysis.diagnostics.length === 0,
    );
    if (!analysis.diagnostics.length && !contractViolations.length) {
      return (
        <div className="feedback-empty">
          <Check size={14} />
          <span>No compiler or projection diagnostics in the selected files.</span>
        </div>
      );
    }
    return (
      <div className="diagnostic-list">
        {analysis.diagnostics.map((d, i) => {
          const cleanHelp = cleanDiagnosticHelp(d.help);
          return (
            <button className={`diagnostic ${d.severity}`} key={`diag-${i}`} onClick={() => goSource(d.range)}>
              <span className="diagnostic-source">{d.source === 'compiler' ? 'F#' : 'BOARD'}</span>
              <span>
                <b>{d.code}</b> {d.message}
                <small>{d.range.fileName}:{d.range.startLine}{cleanHelp && ` · ${cleanHelp}`}</small>
              </span>
            </button>
          );
        })}
        {contractViolations.map((v, i) => (
          <button
            className="diagnostic warning"
            key={`contract-${i}`}
            disabled={!v.range}
            onClick={() => v.range && goSource(v.range)}
          >
            <span className="diagnostic-source">CONTRACT</span>
            <span>
              <b>{v.rule}</b> {v.message}
              <small>{v.range ? `${v.range.fileName}:${v.range.startLine} · ` : ''}{v.fixHint}</small>
            </span>
          </button>
        ))}
      </div>
    );
  }

  const sampleFailure = liveFallback?.revision === revision ? liveFallback.message : undefined;
  const runnable = current && executionAllowed && !sampleFailure ? analysis.live : undefined;
  const ropPlan = useMemo(() => {
    if (!current || analysis.live || workspace.files.length !== 1) return undefined;
    const candidate = liveRopSource(workspace.files[0], analysis);
    return candidate.ok ? candidate.plan : undefined;
  }, [current, analysis, workspace.files]);

  if (current && (runnable ?? ropPlan)) {
    lastValidRop.current = { artifact: (runnable ?? ropPlan)!, definitions: analysis.definitions };
  }

  const activeArtifact = runnable ?? (requiresTrust ? ropPlan : undefined) ?? lastValidRop.current?.artifact;
  const activeDefinitions = useMemo(() => {
    const base = lastValidRop.current?.definitions ?? [];
    if (!analysis.definitions.length) return base;
    if (!base.length) return analysis.definitions;
    const freshById = new Map(analysis.definitions.map(d => [d.id, d]));
    const merged = base.map(d => freshById.get(d.id) ?? d);
    for (const d of analysis.definitions) if (!merged.some(m => m.id === d.id)) merged.push(d);
    return merged;
  }, [analysis.definitions, current]);

  const staleReason = !reader && executionAllowed && current && !runnable
    ? (sampleFailure ?? analysis.liveReason ?? (errorCount || warnings ? 'Fix compiler or contract issues in Feedback to run scenarios.' : undefined))
    : undefined;

  const trustPending = trusted && current && !analysis.live && !analysis.liveReason && !sampleFailure;
  const trustFailure = trusted && current ? sampleFailure ?? analysis.liveReason : undefined;
  const onLiveFallback = useCallback((message: string) => setLiveFallback({ revision, message }), [revision]);

  function startSplitResize(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !workspaceRef.current) return;
    event.preventDefault();
    const divider = event.currentTarget;
    divider.setPointerCapture?.(event.pointerId);
    const bounds = workspaceRef.current.getBoundingClientRect();
    setResizingSplit(true);
    const onMove = (move: PointerEvent) => {
      const next = Math.round(Math.min(bounds.width * 0.65, Math.max(240, move.clientX - bounds.left)));
      setSourceWidth(next);
    };
    const onEnd = () => {
      divider.releasePointerCapture?.(event.pointerId);
      setResizingSplit(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  }

  const agentActions: WebMcpActions = {
    getSpec: () => liftSpec,
    loadFiles: files => {
      if (dirty) throw new Error('Save or discard local edits before loading files.');
      const next = filesWorkspace(files);
      replaceWorkspace(next, false);
      window.history.replaceState(null, '', location.pathname + location.search);
      return { status: 'checking', files: next.files.map(f => f.name) };
    },
    runScenario: async (input, signal) => {
      if (revision !== latestRevision.current || !runnable) {
        throw new Error(analysis.liveReason
          ? `Policy does not satisfy ROP-CONTRACT-v1: ${analysis.liveReason}`
          : 'Open checked F# source in Live Executable ROP Mode first.');
      }
      const reply = await runRopInSandbox(runnable, { kind: 'scenario', input }, signal);
      if (revision !== latestRevision.current) throw new Error('The source changed during the scenario run.');
      return reply;
    },
    getProjection: () => {
      if (revision !== latestRevision.current || !current) return { status: failure ? 'unavailable' : 'checking', message: failure || undefined };
      if (sampleFailure) return projectForAgent({ ...analysis, live: undefined, liveReason: sampleFailure,
        liveViolations: [{ rule: 'ROP-06', message: sampleFailure, fixHint: 'Provide a runnable @board samples value.' }] });
      return projectForAgent(analysis);
    },
  };
  const actionsRef = useRef(agentActions);
  actionsRef.current = agentActions;
  useEffect(() => registerWebMcp({
    getSpec: () => actionsRef.current.getSpec(),
    loadFiles: files => actionsRef.current.loadFiles(files),
    runScenario: (input, signal) => actionsRef.current.runScenario(input, signal),
    getProjection: () => actionsRef.current.getProjection(),
  }), []);

  const checkerStatus = (
    <div className="diag-anchor">
      <span className="sr-only" role="status">
        {current
          ? `F# checked. ${errorCount} errors, ${warnings} warnings, ${projectionCount} projection limits.`
          : `${failure ? 'Checker failed' : busyTitle}.${activeArtifact ? ' Previous board is shown.' : ''}`}
      </span>
      <button
        ref={diagBtnRef}
        type="button"
        className={`analysis-status ${errorCount || warnings || projectionCount || failure ? 'has-issues' : ''}`}
        aria-expanded={showDiagnostics}
        aria-haspopup="dialog"
        onClick={() => setShowDiagnostics(s => !s)}
        title={current
          ? `F# checked in ${Math.round(analysis.elapsedMs)}ms · Open compiler & projection diagnostics`
          : 'Open compiler & projection diagnostics'}
      >
        {!current ? (
          <>
            {failure ? <TriangleAlert size={12} aria-hidden="true" /> : <LoaderCircle className="spin" size={12} aria-hidden="true" />}
            <span>{activeArtifact ? failure ? 'Checker failed · prior view' : 'Checking · prior view' : pendingStatus}</span>
          </>
        ) : (
          <>
            <span className="status-dot" />
            <span>
              F# checked
              {issueCount > 0 && ` · ${errorCount} err · ${warnings} warn${projectionCount ? ` · ${projectionCount} limit` : ''}`}
            </span>
          </>
        )}
      </button>
      {showDiagnostics && (
        <section
          ref={diagDialogRef}
          className="diag-popover"
          role="dialog"
          aria-label="Workspace diagnostics"
        >
          <header className="popover-head">
            <span>
              {current
                ? `Diagnostics · ${errorCount} errors · ${warnings} warnings · ${projectionCount} projection limits`
                : 'Checker status'}
            </span>
            <button
              type="button"
              className="icon-btn"
              aria-label="Close diagnostics"
              onClick={() => { setShowDiagnostics(false); diagBtnRef.current?.focus(); }}
            >
              <X size={14} />
            </button>
          </header>
          <div className="diag-popover-body">
            {current && unsupportedCount > 0 && <p className="warning-text">{unsupportedCount} unsupported</p>}
            {renderDiagnosticList()}
          </div>
        </section>
      )}
    </div>
  );

  const visibleCount = activeDefinitions.filter(d => !d.private && !d.annotation?.samples).length;

  useEffect(() => subscribeSystemTheme(setSystemTheme), []);
  useEffect(() => {
    writeStoredTheme(themePreference);
    applyDocumentTheme(resolvedTheme);
  }, [themePreference, resolvedTheme]);

  return (
    <div className={`board-app theme-${resolvedTheme}`} data-theme-preference={themePreference}>
      <header className="app-header">
        <div className="header-main">
          <a className="brand" href={location.pathname} onClick={e => e.preventDefault()}>
            <Blocks size={18} />
            <span><strong>FsBoard</strong></span>
            {reader && <small className="is-reader">READER</small>}
          </a>
          <span className="header-sep" aria-hidden="true" />
          {(reader || !exampleId) && (
            <h1 className="domain-title" title={`${workspace.title} — ${workspace.question}`}>{workspace.title}</h1>
          )}
          <div className="header-controls">
            <select
              className="example-select"
              aria-label="Choose example"
              value={exampleId}
              onChange={e => selectExample(e.target.value)}
            >
              <option value="" disabled>Custom policy</option>
              {EXAMPLES.map(ex => <option value={ex.id} key={ex.id}>{ex.label}</option>)}
            </select>
            <div className="context-wrap">
              <button
                ref={contextBtnRef}
                type="button"
                className="chip-btn"
                aria-expanded={showContext}
                aria-haspopup="dialog"
                onClick={() => setShowContext(s => !s)}
              >
                {reader ? <Info size={13} /> : <BookOpen size={13} />}
                <span>{reader ? 'About' : 'Get started'}</span>
              </button>
              {showContext && (
                <GuidePopover
                  reader={reader}
                  workspace={workspace}
                  example={example}
                  dialogRef={contextDialogRef}
                  onClose={() => { setShowContext(false); contextBtnRef.current?.focus(); }}
                  onNewBlank={newBlankPolicy}
                  onImport={triggerImport}
                  onTryExample={example ? tryChange : undefined}
                />
              )}
            </div>
          </div>
        </div>

        <div className="header-actions">
          <div className="theme-switcher" role="group" aria-label="Theme">
            {([
              { value: 'system', label: 'System theme', title: `System theme (currently ${systemTheme})`, Icon: Monitor },
              { value: 'light', label: 'Light theme', title: 'Light theme', Icon: Sun },
              { value: 'dark', label: 'Dark theme', title: 'Dark theme', Icon: Moon },
            ] as const).map(({ value, label, title, Icon }) => (
              <button
                key={value}
                type="button"
                className="theme-btn"
                title={title}
                aria-label={label}
                aria-pressed={themePreference === value}
                onClick={() => setThemePreference(value)}
              >
                <Icon size={14} />
              </button>
            ))}
          </div>
          <a className="button github-link" href="https://github.com/mrwarpro/fsboard" target="_blank" rel="noreferrer"
            aria-label="GitHub" title="View FsBoard on GitHub">
            <Github size={15} aria-hidden="true" />
            <span>GitHub</span>
          </a>
          {reader && (
            <button
              className="button"
              onClick={() => {
                setReader(false);
                setShowSource(true);
                window.history.replaceState(null, '', location.pathname + location.search);
                setNotice('You are editing a local copy. The original shared link is unchanged.');
              }}
            >
              Make a local copy
            </button>
          )}
          <button className="button primary" onClick={() => setShowShare(true)}>
            <Link2 size={14} />
            <span>Share domain</span>
          </button>
        </div>
      </header>

      <div className="mobile-view-tabs" role="tablist" aria-label="Workspace view">
        <button
          ref={boardTabRef}
          type="button"
          role="tab"
          aria-selected={mobilePane === 'board'}
          aria-controls="board-panel"
          tabIndex={mobilePane === 'board' ? 0 : -1}
          onClick={() => setMobilePane('board')}
          onKeyDown={e => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              e.preventDefault();
              setShowSource(true);
              setMobilePane('source');
              sourceTabRef.current?.focus();
            }
          }}
        >
          Board · {visibleCount}
        </button>
        <button
          ref={sourceTabRef}
          type="button"
          role="tab"
          aria-selected={mobilePane === 'source'}
          aria-controls="source-panel"
          tabIndex={mobilePane === 'source' ? 0 : -1}
          onClick={() => { setShowSource(true); setMobilePane('source'); }}
          onKeyDown={e => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              e.preventDefault();
              setMobilePane('board');
              boardTabRef.current?.focus();
            }
          }}
        >
          Source · {workspace.files.length}{issueCount > 0 ? ` (${issueCount})` : ''}
        </button>
      </div>

      {notice && (
        <div className="notice" role="status">
          <TriangleAlert size={13} />
          <span>{notice}</span>
          <button className="text-btn" onClick={() => setNotice('')}>Dismiss</button>
        </div>
      )}

      <main
        ref={workspaceRef}
        className={`workspace ${showSource ? '' : 'source-hidden'} ${resizingSplit ? 'is-resizing-split' : ''} mobile-show-${mobilePane}`}
        style={showSource && sourceWidth ? { gridTemplateColumns: `${sourceWidth}px 1fr` } : undefined}
      >
        {showSource && (
          <section id="source-panel" className="source-pane" aria-label="Source workspace">
            <div className="pane-toolbar">
              <span className="eyebrow">{workspace.files.length === 1 ? file.name : `Source · ${workspace.files.length} files`}</span>
              <div className="toolbar-actions">
                {!reader && (
                  <button
                    type="button"
                    className="chip-btn"
                    title="Import local .fs policy or .json workspace"
                    aria-label="Import .fs"
                    onClick={triggerImport}
                  >
                    <FolderInput size={13} aria-hidden="true" />
                    <span>Import .fs</span>
                  </button>
                )}
                <button
                  type="button"
                  className={`icon-btn ${wordWrap ? 'is-active' : ''}`}
                  aria-label="Toggle word wrap"
                  aria-pressed={wordWrap}
                  title={wordWrap ? 'Disable word wrap (Alt+Z)' : 'Enable word wrap (Alt+Z)'}
                  onClick={() => setWordWrap(w => !w)}
                >
                  <WrapText size={14} aria-hidden="true" />
                </button>
                <button
                  className="icon-btn desktop-only-btn"
                  title="Hide source"
                  aria-label="Hide source"
                  onClick={() => setShowSource(false)}
                >
                  <PanelLeftClose size={14} />
                </button>
              </div>
            </div>

            {workspace.files.length > 1 && <div className="file-tabs" role="tablist" aria-label="Source files">
              {workspace.files.map((f, i) => (
                <button
                  role="tab"
                  aria-selected={file.name === f.name}
                  className={file.name === f.name ? 'active' : ''}
                  key={f.name}
                  onClick={() => setActiveFile(f.name)}
                >
                  <span>{i + 1}</span>
                  {f.name}
                </button>
              ))}
            </div>}

            {(workspace.files.length > 1 || reader) && <div className="file-meta">
              <span>{reader ? 'Read-only · make a local copy to edit' : 'Session-only · ordered top-to-bottom'}</span>
              {!reader && (
                <div className="toolbar-actions">
                  <button
                    className="icon-btn"
                    disabled={workspace.files[0].name === file.name}
                    aria-label="Move file earlier"
                    title="Move file earlier"
                    onClick={() => moveFile(-1)}
                  >
                    <ArrowUp size={12} />
                  </button>
                  <button
                    className="icon-btn"
                    disabled={workspace.files.at(-1)?.name === file.name}
                    aria-label="Move file later"
                    title="Move file later"
                    onClick={() => moveFile(1)}
                  >
                    <ArrowDown size={12} />
                  </button>
                  <button
                    className="icon-btn"
                    disabled={workspace.files.length === 1}
                    aria-label="Remove selected file"
                    title="Remove selected file"
                    onClick={() => {
                      if (!window.confirm(`Remove ${file.name} from this workspace? Download your workspace first to keep a copy.`)) return;
                      const files = workspace.files.filter(f => f.name !== file.name);
                      editFiles(files);
                      setActiveFile(files[0].name);
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              )}
            </div>}

            <div className={`code-editor ${wordWrap ? 'is-wrapped' : ''}`}>
              <div className="line-numbers" role="group" aria-label="Compiler issues by source line">
                <div style={{ transform: `translateY(-${scrollTop}px)` }}>
                  {file.content.split('\n').map((_, i) => {
                    const line = i + 1;
                    const issues = sourceDiagnostics.get(line);
                    if (!issues) return <div key={line} aria-hidden="true">{line}</div>;
                    const issue = issues.find(item => item.severity === 'error') ?? issues[0];
                    const labels = issues.map(diagnosticLabel).join(', ');
                    return <div key={line} className={`source-issue-line ${issue.severity}`}>
                      <button type="button" aria-label={`Line ${line} · ${labels}`} title={labels} onClick={() => goSource(issue.range)}>
                        <TriangleAlert size={11} aria-hidden="true" /> {line}
                      </button>
                    </div>;
                  })}
                </div>
              </div>
              <textarea
                ref={editor}
                aria-label={`F# source ${file.name}`}
                aria-invalid={Array.from(sourceDiagnostics.values()).some(issues => issues.some(issue => issue.severity === 'error')) || undefined}
                className="source-input"
                wrap={wordWrap ? 'soft' : 'off'}
                value={file.content}
                readOnly={reader}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                onScroll={e => setScrollTop(e.currentTarget.scrollTop)}
                onChange={e => editFiles(workspace.files.map(f => (f.name === file.name ? { ...f, content: e.target.value } : f)))}
                onKeyDown={e => {
                  if (e.altKey && (e.key === 'z' || e.key === 'Z')) {
                    e.preventDefault();
                    setWordWrap(w => !w);
                    return;
                  }
                  if (e.key === 'Tab' && !reader) {
                    e.preventDefault();
                    const start = e.currentTarget.selectionStart;
                    const end = e.currentTarget.selectionEnd;
                    const content = file.content.slice(0, start) + '    ' + file.content.slice(end);
                    editFiles(workspace.files.map(f => (f.name === file.name ? { ...f, content } : f)));
                    requestAnimationFrame(() => editor.current?.setSelectionRange(start + 4, start + 4));
                  }
                }}
              />
            </div>

            <section className={`feedback ${feedbackOpen ? '' : 'is-collapsed'}`} aria-label="Diagnostics">
              <button
                type="button"
                className="feedback-heading"
                aria-expanded={feedbackOpen}
                onClick={() => setFeedbackOpen(o => !o)}
              >
                <span>Feedback {current && `· ${issueCount}`}</span>
                <span className="feedback-meta">
                  {current ? (issueCount ? 'Click item to inspect' : 'Clean') : pendingStatus}
                  {feedbackOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </span>
              </button>
              {feedbackOpen && renderDiagnosticList()}
            </section>
            <div
              className="workspace-splitter"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize source and board panes"
              title="Drag to resize source pane · double-click to reset"
              onPointerDown={startSplitResize}
              onDoubleClick={() => setSourceWidth(undefined)}
            />
          </section>
        )}

        <section id="board-panel" className="board-pane" aria-label="Domain board">
          {activeArtifact ? <LiveRopPanel
            key={`${exampleId || 'workspace'}:${reader ? 'reader' : 'live'}`}
            artifact={activeArtifact}
            definitions={activeDefinitions}
            diagnostics={current ? analysis.diagnostics : []}
            staleReason={staleReason}
            executable={Boolean(runnable)}
            trust={requiresTrust ? { readOnly: reader, pending: trustPending, failure: trustFailure,
              onTrust: () => { setLiveFallback(undefined); setTrusted(true); } } : undefined}
            status={<>
              {!showSource && <button type="button" className="icon-btn desktop-only-btn" title="Show source" aria-label="Show source"
                onClick={() => setShowSource(true)}><PanelLeftOpen size={15} /></button>}
              {checkerStatus}
            </>}
            threshold={runnable && !reader && runnable.stages.some(stage =>
              stage.targetId === `${file.name}::Promo.OrderPromoPolicy.evaluatePromoPolicy`)
              ? readPromoThreshold(file.content) : undefined}
            replay={replay?.revision === revision ? replay.selection : undefined}
            onSelectionChange={(selection, outcome) => {
              lastRopSelection.current = selection;
              if (showEditHint) setGuideResult(outcome ? { label: selection.label, outcome } : undefined);
            }}
            onThreshold={bps => {
              const content = changePromoThreshold(file.content, bps);
              editFiles(workspace.files.map(source => source.name === file.name ? { ...source, content } : source));
              const lines = content.split('\n');
              const priorLines = file.content.split('\n');
              const line = lines.findIndex((text, index) => text !== priorLines[index]);
              const literal = `${bps / 10_000}m`;
              const column = lines[line]?.indexOf(literal) ?? -1;
              if (showSource && line >= 0 && column >= 0) {
                setPendingRange({ fileName: file.name, startLine: line + 1, endLine: line + 1,
                  startColumn: column, endColumn: column + literal.length });
              }
            }}
            onCopy={!reader ? () => {
              void navigator.clipboard?.writeText(file.content);
              setNotice(`Copied ${file.name} to clipboard.`);
            } : undefined}
            onDownload={() => downloadTextFile(file.name, file.content)}
            onExport={format => {
              void exportBoard(
                format,
                workspace.title,
                workspace.question,
                activeDefinitions.filter(d => !d.private && !d.annotation?.samples),
                analysis.diagnostics,
                workspace.notes,
              ).catch(err => setNotice(String(err)));
            }}
            guideOpen={showEditHint && showSource && !!example?.tryIt.experiment}
            onTryChange={example?.tryIt.experiment && !reader ? tryChange : undefined}
            onReset={dirty && example && !reader ? () => resetExample(example.id) : undefined}
            onSource={goSource}
            onFallback={onLiveFallback}
          /> : (
            <>
              <div className="pane-toolbar board-toolbar">
                <div className="toolbar-actions board-nav-group">
                  {!showSource && (
                    <button
                      className="icon-btn desktop-only-btn"
                      title="Show source"
                      aria-label="Show source"
                      onClick={() => setShowSource(true)}
                    >
                      <PanelLeftOpen size={15} />
                    </button>
                  )}
                </div>
                <div className="toolbar-actions graph-tools">{checkerStatus}</div>
              </div>
              {current && !reader && (sampleFailure || analysis.liveReason) && (
                <div className="layer-toolbar">
                  <span><strong>Static Read View</strong> · {sampleFailure ?? analysis.liveReason}</span>
                  {sampleFailure && <button type="button" className="chip-btn" onClick={() => setLiveFallback(undefined)}>Retry scenarios</button>}
                </div>
              )}
              <div className="canvas" aria-busy={!current && !failure}>
                {!current && !failure ? (
                  <div className="board-empty">
                    <div className="board-loading">
                      <LoaderCircle className="spin" size={27} aria-hidden="true" />
                      <h2>{busyTitle}</h2>
                      <p>{busyDescription}</p>
                    </div>
                  </div>
                ) : (
                  <div className="board-empty">
                    <Blocks size={34} />
                    <h2>{failure ? (loadingChecker ? 'The checker could not start' : 'The F# check could not finish') : 'Static F# workspace'}</h2>
                    <p>{failure || (sampleFailure ?? analysis.liveReason ?? 'Open Feedback or Source to inspect compiler and contract diagnostics.')}</p>
                    {!failure && current && analysis.liveViolations && analysis.liveViolations.length > 0 && (
                      <ul className="contract-violations" aria-label="ROP-CONTRACT-v1 violations">
                        {analysis.liveViolations.map((v, idx) => (
                          <li key={idx}>
                            <button
                              type="button"
                              disabled={!v.range}
                              onClick={() => v.range && goSource(v.range)}
                            >
                              <span className="contract-rule-badge">{v.rule}</span>
                              <span className="contract-violation-copy">
                                <strong>{v.message}</strong>
                                <small>{v.fixHint}</small>
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {failure && (
                      <button className="button" onClick={() => setRetry(r => r + 1)}>
                        <RotateCcw size={14} />
                        <span>Retry</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
        {showEditHint && example && !reader && file.name === example.tryIt.file && (
          <EditHint guide={example.tryIt} order={guideOrder} result={guideResult}
            onRun={runGuideScenario} onHighlight={highlightEdit} onSwap={swapChecks} onClose={closeGuide} />
        )}
      </main>

      <input ref={filePicker} type="file" multiple accept=".fs,.fsx,.json" hidden onChange={e => void importFiles(e.target.files)} />
      {showShare && (
        <ShareDialog
          workspace={workspace}
          definitions={current ? analysis.definitions : []}
          reader={reader}
          onUpdateMeta={patch => {
            setWorkspace(w => ({ ...w, ...patch }));
            setDirty(true);
          }}
          onClose={() => setShowShare(false)}
        />
      )}
    </div>
  );
}
