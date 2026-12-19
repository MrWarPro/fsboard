import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  ArrowUpRight, ChevronDown, ChevronRight, Code2, Copy, Download, GripHorizontal,
  ImageDown, Lightbulb, LoaderCircle, Maximize2, Minus, Play, Plus, RotateCcw, ShieldCheck, TriangleAlert, X,
} from 'lucide-react';
import { terminalExpression } from '../analysis/expression';
import type { LiveRopArtifact, LiveRopPlan } from '../analysis/liveRop';
import { runRopInSandbox } from '../analysis/sandboxClient';
import type { Definition, Diagnostic, SandboxExecutionResult, SourceRange } from '../analysis/types';
import { LiveRopWires, railLabelWidth, type RailTone, type RopRail } from './LiveRopWires';
import { armParts, formatOutcomeDetail } from './ropDisplay';
import { RopMicroInspect } from './RopMicroInspect';

export interface RopSampleSelection {
  input: unknown;
  index?: number;
  label?: string;
  inputSchema?: string;
}

interface TrustAction {
  readOnly?: boolean;
  pending: boolean;
  failure?: string;
  onTrust(): void;
}

interface Props {
  /** A checked plan. Without `executable`, the board is a read-only projection and never touches the sandbox. */
  artifact: LiveRopPlan | LiveRopArtifact;
  executable: boolean;
  trust?: TrustAction;
  definitions: Definition[];
  diagnostics?: Diagnostic[];
  staleReason?: string;
  threshold?: number;
  replay?: RopSampleSelection | { label: string };
  guideOpen?: boolean;
  onTryChange?(): void;
  status: ReactNode;
  onSelectionChange?(selection: RopSampleSelection, outcome?: string): void;
  onThreshold(bps: number, lastRun?: RopSampleSelection): void;
  onSource(range: SourceRange): void;
  onCopy?(): void;
  onDownload(): void;
  onExport?(format: 'svg' | 'png'): void;
  onReset?(): void;
  onFallback(message: string): void;
}

function displayInput(value: unknown) {
  if (value && typeof value === 'object' && 'case' in value) return String(value.case);
  return value === '' ? '""' : String(value ?? '—');
}

function Why({ definition, onSource }: { definition?: Definition; onSource: Props['onSource'] }) {
  const note = definition?.annotation?.notes.find(note => note.kind === 'why');
  return note && <button type="button" className="board-annotation is-why" title={note.text} onClick={() => onSource(note.range)}>
    <span><strong>Why:</strong> {note.text}</span>
  </button>;
}

function toneForCase(name: string): RailTone {
  if (name === 'Frozen') return 'warn';
  // Color is only a visual cue. Outcomes and active tracks come from F#.
  if (/reject|denied|fail|invalid|blocked/i.test(name)) return 'error';
  if (/review|pending|hold|defer/i.test(name)) return 'warn';
  return 'ok';
}

function toneGroupLabel(tone: RailTone): string {
  if (tone === 'warn') return 'Review / Hold';
  if (tone === 'error') return 'Rejected / Blocked';
  return 'Approved / Ok';
}

export function LiveRopPanel({ artifact, executable, trust, definitions, diagnostics, staleReason, threshold, replay, guideOpen, onTryChange, status, onSelectionChange, onThreshold, onSource, onCopy, onDownload, onExport, onReset, onFallback }: Props) {
  const [samples, setSamples] = useState<NonNullable<SandboxExecutionResult['scenarios']>>();
  const [lastRun, setLastRun] = useState<RopSampleSelection>();
  const [result, setResult] = useState<SandboxExecutionResult>();
  const [previousCase, setPreviousCase] = useState<string>();
  const lastOutcome = useRef<{ input: string; name?: string } | undefined>(undefined);
  const [running, setRunning] = useState(false);
  const [copied, setCopied] = useState(false);
  const [inputJson, setInputJson] = useState('');
  const [limit, setLimit] = useState(String(threshold ?? ''));
  const [error, setError] = useState('');
  const [showMore, setShowMore] = useState(false);
  const [custom, setCustom] = useState(false);
  const [inspectedStageId, setInspectedStageId] = useState<string>();
  const [flightSeq, setFlightSeq] = useState(0);
  const [autoZoom, setAutoZoom] = useState(1);
  const [manualZoom, setZoom] = useState<number>();
  const zoom = manualZoom ?? autoZoom;
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const [nodeOffsets, setNodeOffsets] = useState<Record<string, { x: number; y: number }>>({});
  const [nodeWidths, setNodeWidths] = useState<Record<string, number>>({});
  const [draggingId, setDraggingId] = useState<string>();
  const [layoutTick, setLayoutTick] = useState(0);
  const [showAllFields, setShowAllFields] = useState(false);
  const [expandOutcomes, setExpandOutcomes] = useState(false);
  const [expandErrors, setExpandErrors] = useState(false);
  useEffect(() => {
    setLimit(String(threshold ?? ''));
  }, [threshold]);
  useEffect(() => {
    setZoom(undefined);
    setPan({ x: 0, y: 0 });
    setNodeOffsets({});
    setNodeWidths({});
    setShowAllFields(false);
    setExpandOutcomes(false);
    setExpandErrors(false);
    setLayoutTick(t => t + 1);
  }, [artifact.entryId]);
  const controllerRef = useRef<AbortController>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const morePanel = useRef<HTMLDivElement>(null);
  const selectionCallbackRef = useRef(onSelectionChange);
  selectionCallbackRef.current = onSelectionChange;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  // Fit modest desktop overflow without shrinking text to fit a phone or overriding manual zoom.
  useEffect(() => {
    const container = scrollRef.current;
    const grid = board.current;
    if (!container || !grid) return;
    const measure = () => {
      const ratio = (container.clientWidth - 20) / grid.offsetWidth;
      setAutoZoom(window.innerWidth <= 680 || !grid.offsetWidth ? 1
        : Math.min(1, Math.max(0.78, Math.floor(ratio * 100) / 100)));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(grid);
    measure();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.1 : 0.9;
      setZoom(prev => Math.min(1.5, Math.max(0.45, Number(((prev ?? zoomRef.current) * factor).toFixed(2)))));
      setLayoutTick(t => t + 1);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    if (!executable || !('emittedJs' in artifact)) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    void runRopInSandbox(artifact, { kind: 'samples' }, controller.signal).then(async reply => {
      if (controller.signal.aborted) return;
      const scenarios = reply.scenarios;
      if (!reply.ok || !scenarios?.length) {
        onFallback(reply.error ?? 'Add at least one annotated F# sample.');
        return;
      }
      setSamples(scenarios);
      // A sample may move or change during an edit. Read its fresh input by label.
      const label = replay?.label;
      const match = scenarios.findIndex(sample => sample.label === label);
      const index = match >= 0 ? match : artifact.featuredSamples?.find(i => !!scenarios[i]) ?? 0;
      const custom = replay && 'input' in replay && replay.index === undefined
        && replay.inputSchema === JSON.stringify(artifact.inputFields);
      const initial = custom ? replay : { ...scenarios[index], index };
      setPreviousCase(undefined);
      setLastRun(initial);
      selectionCallbackRef.current?.(initial);
      setRunning(true);
      setInputJson(JSON.stringify(initial.input, null, 2));
      const next = await runRopInSandbox(artifact, { kind: 'scenario', input: initial.input }, controller.signal);
      if (!controller.signal.aborted) {
        const prior = lastOutcome.current;
        const input = JSON.stringify(initial.input);
        if (replay && prior?.input === input && next.caseName && prior.name !== next.caseName) {
          setPreviousCase(prior.name);
        }
        lastOutcome.current = { input, name: next.caseName };
        selectionCallbackRef.current?.(initial, next.caseName);
        setResult(next);
        setFlightSeq(seq => seq + 1);
        setRunning(false);
      }
    });
    return () => controller.abort();
  }, [artifact, executable, replay, onFallback]);

  useEffect(() => {
    if (!showMore) return;
    morePanel.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const onOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!morePanel.current?.contains(target) && !moreButton.current?.contains(target)) setShowMore(false);
    };
    document.addEventListener('pointerdown', onOutsidePointer);
    return () => document.removeEventListener('pointerdown', onOutsidePointer);
  }, [showMore]);

  function closeMore() {
    setShowMore(false);
    moreButton.current?.focus();
  }

  async function run(input: unknown, index?: number) {
    if (running || !executable || !('emittedJs' in artifact)) return;
    const selection = index === undefined
      ? { input, inputSchema: JSON.stringify(artifact.inputFields) }
      : { input, index, label: samples?.[index]?.label };
    setPreviousCase(undefined);
    setLastRun(selection);
    selectionCallbackRef.current?.(selection);
    setRunning(true);
    setResult(undefined);
    setError('');
    setInputJson(JSON.stringify(input, null, 2));
    const signal = controllerRef.current?.signal;
    const reply = await runRopInSandbox(artifact, { kind: 'scenario', input }, signal);
    if (!signal?.aborted) {
      lastOutcome.current = { input: JSON.stringify(input), name: reply.caseName };
      selectionCallbackRef.current?.(selection, reply.caseName);
      setResult(reply);
      setFlightSeq(seq => seq + 1);
      setRunning(false);
    }
  }

  const input = definitions.find(d => d.id === artifact.inputId);
  const track = result?.trace?.track;
  const stages = artifact.stages.map((stage, index) => {
    const definition = definitions.find(d => d.id === stage.targetId);
    return { ...stage, definition, arms: terminalExpression(definition?.body)?.arms ?? [],
      run: result?.trace?.stages[index], index };
  });
  const isTerminalStage = (stage: typeof stages[number]) => !stage.routes?.length && stage.nextStageIndex === undefined;
  const terminalStages = stages.filter(isTerminalStage);
  const lastStage = terminalStages.at(-1) ?? stages.at(-1)!;
  const failedStage = stages.find(stage => stage.run?.status === 'error');
  const sourceCases = definitions.find(d => d.id === artifact.outcomeId && d.kind === 'union')?.members ?? [];
  const caseOrder = [...new Set(terminalStages.flatMap(stage => stage.armCases).filter(Boolean))];
  const successCases = [
    ...caseOrder.flatMap(name => sourceCases.filter(item => item.name === name)),
    ...sourceCases.filter(item => !caseOrder.includes(item.name)),
  ];
  const errorCases = definitions.find(d => d.id === artifact.errorId && d.kind === 'union')?.members ?? [];
  const makeOutcomes = (channel: 'Ok' | 'Error', cases: typeof successCases) =>
    (cases.length ? cases : [{ name: channel === 'Ok' && !artifact.errorType ? 'Decision' : channel, type: '' }])
      .map(({ name }, index) => ({
        name, id: `${channel}-${index}`, tone: channel === 'Error' && name !== 'Frozen' ? 'error' as const : toneForCase(name),
        active: (track === channel || (track === 'Decision' && channel === 'Ok'))
          && (!cases.length || name === result?.caseName),
      }));
  const outcomes = makeOutcomes('Ok', successCases);
  const errors = artifact.errorType ? makeOutcomes('Error', errorCases) : [];
  const denseInput = artifact.inputFields.length > 6 || artifact.inputFields.some(f => f.name.length > 13);
  const canGroupOutcomes = outcomes.length > 5;
  const canGroupErrors = errors.length > 4;
  const hasLongOutcomeNames = outcomes.some(o => o.name.length > 14) || errors.some(e => e.name.length > 14);

  const visibleOutcomes = !canGroupOutcomes || expandOutcomes
    ? outcomes
    : (() => {
        const active = outcomes.filter(o => o.active);
        const seed = outcomes.filter(o => !o.active).slice(0, Math.max(0, 4 - active.length));
        const kept = new Set([...active, ...seed].map(o => o.id));
        return outcomes.filter(o => kept.has(o.id));
      })();
  const hiddenOutcomes = outcomes.filter(o => !visibleOutcomes.some(v => v.id === o.id));
  const visibleOutcomeIds = new Set(visibleOutcomes.map(o => o.id));

  const errorGroups = (() => {
    const order: string[] = [];
    const grouped = new Map<string, typeof errors>();
    for (const err of errors) {
      const producer = stages.find(stage => {
        if (!stage.errorType) return false;
        if (stage.arms.some(arm => arm.body.includes(err.name))) return true;
        return (stage.definition?.references ?? []).some(refId => {
          const refDef = definitions.find(d => d.id === refId);
          return refDef?.body?.text.includes(err.name);
        });
      });
      const label = producer ? `Stage ${producer.index + 1} · ${producer.definition?.name ?? 'Gate'}` : 'Other rejections';
      if (!grouped.has(label)) {
        order.push(label);
        grouped.set(label, []);
      }
      grouped.get(label)!.push(err);
    }
    return order.map(label => ({ label, items: grouped.get(label)! }));
  })();

  const maxCol = Math.max(0, ...stages.map((s, i) => s.column ?? i));
  const stageColumns: (typeof stages)[] = Array.from({ length: maxCol + 1 }, () => []);
  for (const stage of stages) stageColumns[stage.column ?? stage.index].push(stage);
  const hasAnyRouter = stages.some(s => Boolean(s.routes?.length));
  const reachableDownstreamCount = (startIndex: number) => {
    const visited = new Set<number>();
    const stack = [startIndex];
    while (stack.length) {
      const idx = stack.pop()!;
      const st = stages[idx];
      if (!st) continue;
      if (st.nextStageIndex !== undefined && !visited.has(st.nextStageIndex)) {
        visited.add(st.nextStageIndex);
        stack.push(st.nextStageIndex);
      }
      for (const route of st.routes ?? []) {
        if (route.targetStageIndex !== undefined && !visited.has(route.targetStageIndex)) {
          visited.add(route.targetStageIndex);
          stack.push(route.targetStageIndex);
        }
      }
    }
    return visited.size;
  };

  // Reserve label space only when a check changes the type carried along the rail.
  const railType = (stage: typeof stages[number]) =>
    stage.inputType === stage.successType ? undefined : stage.successType;
  const rails: RopRail[] = [{ from: 'input', to: 'stage-0', tone: 'input', active: Boolean(lastRun), step: 0 }];
  for (const stage of stages) {
    const { index, run } = stage;
    const col = stage.column ?? index;
    const stageActive = run?.status === 'ok';
    const nextStep = col + 1;
    if (stage.routes?.length) {
      for (const route of stage.routes) {
        const routeActive = run?.routedCase === route.caseName;
        const tone = toneForCase(route.caseName);
        if (route.targetStageIndex !== undefined) {
          rails.push({
            from: `route-${index}-${route.caseName}`,
            to: `stage-${route.targetStageIndex}`,
            tone,
            active: routeActive,
            step: nextStep,
          });
        } else if (route.outcomeCase || route.outcomeChannel) {
          const channelOutcomes = route.outcomeChannel === 'Error' ? errors : outcomes;
          const target = channelOutcomes.find(outcome => routeActive ? outcome.active : outcome.name === route.outcomeCase);
          if (target && (target.id.startsWith('Error-') || visibleOutcomeIds.has(target.id))) {
            rails.push({
              from: `route-${index}-${route.caseName}`,
              to: target.id,
              tone: target.tone,
              active: routeActive,
              bypass: true,
              overpass: col < maxCol,
              step: nextStep,
              label: routeActive ? `${route.caseName} · direct` : undefined,
            });
          }
        }
      }
    } else if (stage.nextStageIndex !== undefined) {
      rails.push({
        from: `success-${index}`,
        to: `stage-${stage.nextStageIndex}`,
        tone: 'ok',
        active: stageActive,
        label: railType(stage),
        step: nextStep,
      });
    } else {
      const crossesColumns = col < maxCol && stageColumns.slice(col + 1).some(c => c.length > 0);
      const useBus = canGroupOutcomes && !crossesColumns;
      if (!stage.errorType) {
        stage.armCases.forEach((name, armIndex) => {
          const armActive = stageActive && run?.armIndex === armIndex;
          const target = outcomes.find(outcome => armActive ? outcome.active : outcome.name === name);
          if (target && visibleOutcomeIds.has(target.id)) {
            rails.push({
              from: `arm-${index}-${armIndex}`,
              to: target.id,
              tone: target.tone,
              active: armActive,
              bus: useBus,
              step: nextStep,
            });
          }
        });
      }
      if (!stage.arms.length || stage.errorType || (stageActive && run?.armIndex === undefined)) {
        for (const outcome of visibleOutcomes) {
          const matchOutcome = stageActive && outcome.active;
          if (!stage.arms.length || stage.errorType || matchOutcome) {
            rails.push({
              from: `success-${index}`,
              to: outcome.id,
              tone: outcome.tone,
              active: matchOutcome,
              bus: useBus,
              step: nextStep,
            });
          }
        }
      }
    }
    if (stage.errorType) {
      for (const error of errors) {
        const active = run?.status === 'error' && error.active;
        if (!active && errors.length > 1) continue;
        const bypassed = reachableDownstreamCount(index);
        const stop = error.tone === 'warn' ? error.name : 'Error';
        rails.push({
          from: `error-${index}`,
          to: error.id,
          tone: error.tone,
          active,
          bypass: true,
          step: nextStep,
          label: active ? bypassed ? `${stop} · bypasses ${bypassed} ${bypassed === 1 ? 'stage' : 'stages'}` : stop : undefined,
        });
      }
    }
  }
  if (hiddenOutcomes.length > 0 && !hasAnyRouter) {
    rails.push({ from: `success-${lastStage.index}`, to: 'Ok-more', tone: 'ok', active: false, bus: true, step: stageColumns.length });
  }

  const startNodeDrag = (nodeId: string, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button, input, textarea, select, a')) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget;
    target.setPointerCapture?.(event.pointerId);
    const startX = event.clientX;
    const startY = event.clientY;
    const base = nodeOffsets[nodeId] ?? { x: 0, y: 0 };
    const currentZoom = zoomRef.current || 1;
    setDraggingId(nodeId);
    const onMove = (move: PointerEvent) => {
      const dx = (move.clientX - startX) / currentZoom;
      const dy = (move.clientY - startY) / currentZoom;
      setNodeOffsets(prev => ({ ...prev, [nodeId]: { x: Math.round(base.x + dx), y: Math.round(base.y + dy) } }));
      setLayoutTick(t => t + 1);
    };
    const onEnd = () => {
      target.releasePointerCapture?.(event.pointerId);
      setDraggingId(undefined);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  const startNodeResize = (nodeId: string, minWidth: number, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const host = handle.parentElement;
    if (!host) return;
    handle.setPointerCapture?.(event.pointerId);
    const currentZoom = zoomRef.current || 1;
    const startX = event.clientX;
    const startWidth = nodeWidths[nodeId] ?? Math.round(host.getBoundingClientRect().width / currentZoom);
    const onMove = (move: PointerEvent) => {
      const width = Math.round(Math.min(480, Math.max(minWidth, startWidth + (move.clientX - startX) / currentZoom)));
      setNodeWidths(prev => ({ ...prev, [nodeId]: width }));
      setLayoutTick(t => t + 1);
    };
    const onEnd = () => {
      handle.releasePointerCapture?.(event.pointerId);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  const resetNodeWidth = (nodeId: string) => {
    setNodeWidths(prev => {
      if (!(nodeId in prev)) return prev;
      const next = { ...prev };
      delete next[nodeId];
      return next;
    });
    setLayoutTick(t => t + 1);
  };

  const nodeStyle = (nodeId: string, extra?: CSSProperties): CSSProperties | undefined => {
    const offset = nodeOffsets[nodeId];
    const width = nodeWidths[nodeId];
    if (!offset && !width && !extra) return undefined;
    return {
      ...extra,
      ...(offset ? { transform: `translate(${offset.x}px, ${offset.y}px)` } : {}),
      ...(width ? { width: `${width}px`, minWidth: `${width}px` } : {}),
    };
  };

  const onCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const middle = event.button === 1;
    const background = event.button === 0 && !target.closest('button, input, textarea, select, a, .rop-card, .rop-outcome, .rop-outcomes, .rop-errors, .rop-popover, .rop-canvas-controls, .rop-resize-handle');
    if (!middle && !background) return;
    event.preventDefault();
    const container = event.currentTarget;
    container.setPointerCapture?.(event.pointerId);
    const startX = event.clientX;
    const startY = event.clientY;
    const base = { ...pan };
    setPanning(true);
    const onMove = (move: PointerEvent) => {
      setPan({ x: Math.round(base.x + (move.clientX - startX)), y: Math.round(base.y + (move.clientY - startY)) });
    };
    const onEnd = () => {
      container.releasePointerCapture?.(event.pointerId);
      setPanning(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  const fitView = () => {
    const container = scrollRef.current;
    const grid = board.current;
    if (!container || !grid) return;
    const availW = Math.max(200, container.clientWidth - 24);
    const availH = Math.max(160, container.clientHeight - 28);
    const gridW = Math.max(1, grid.offsetWidth);
    const gridH = Math.max(1, grid.offsetHeight);
    const nextZoom = Math.min(1, Math.max(0.45, Number(Math.min(availW / gridW, availH / gridH).toFixed(2))));
    setZoom(nextZoom);
    setPan({ x: Math.max(0, Math.round((availW - gridW * nextZoom) / 2)), y: 0 });
    setLayoutTick(t => t + 1);
  };

  useEffect(() => {
    if (!guideOpen || window.innerWidth <= 680) return;
    const frame = requestAnimationFrame(fitView);
    return () => cancelAnimationFrame(frame);
  }, [guideOpen]);

  const resetLayout = () => {
    setZoom(undefined);
    setPan({ x: 0, y: 0 });
    setNodeOffsets({});
    setNodeWidths({});
    setLayoutTick(t => t + 1);
  };

  const hasLayoutOverrides = manualZoom !== undefined && zoom !== autoZoom || pan.x !== 0 || pan.y !== 0
    || Object.keys(nodeOffsets).length > 0 || Object.keys(nodeWidths).length > 0;

  const decoratedSamples = (samples ?? []).map((sample, index) => ({ ...sample, index }));
  const featured = (artifact.featuredSamples?.map(index => decoratedSamples[index]).filter(Boolean) ?? []);
  const primary = featured.length ? featured : decoratedSamples.slice(0, 6);
  const additional = decoratedSamples.filter(sample => !primary.includes(sample));
  const showingCustom = custom || !additional.length;
  const hasScenarios = executable || Boolean(samples?.length);
  const sampleButton = ({ label, input, index }: typeof decoratedSamples[number], overflow = false) =>
    <button key={index} type="button" className="rop-sample" aria-pressed={lastRun?.index === index} disabled={running || !executable}
      onClick={() => { if (overflow) closeMore(); void run(input, index); }}>
      <Play size={11} aria-hidden="true" />{label}
    </button>;

  const activeErrorTone = errors.find(outcome => outcome.active)?.tone;
  const activeTone = activeErrorTone ?? outcomes.find(outcome => outcome.active)?.tone ?? (track === 'Error' || result?.error ? 'error' : 'input');
  const record = lastRun?.input && typeof lastRun.input === 'object' ? lastRun.input as Record<string, unknown> : undefined;
  const rawOutcome = !executable && !result
    ? trust?.readOnly === false ? 'Not run · awaiting trust' : 'Not run · read-only'
    : running
      ? 'Running…'
      : result?.error ?? result?.displayText ?? 'Preparing scenarios…';
  const traceDetail = result?.caseName ? formatOutcomeDetail(result.displayText, result.caseName) : '';
  const limitDirty = threshold !== undefined && limit !== '' && Number(limit) !== threshold;
  const sourceButton = (definition: Definition | undefined, label: string) =>
    <button type="button" className="rop-source-link" disabled={!definition} onClick={() => definition && onSource(definition.range)}
      title={`Open ${label} in source`} aria-label={label}>
      <span>{label.split(/(?=[A-Z][a-z])/).map((part, i) => <span key={i}>{i > 0 && <wbr />}{part}</span>)}</span>
      <ArrowUpRight size={12} aria-hidden="true" />
    </button>;
  const renderOutcome = (outcome: typeof outcomes[number]) => {
    const detail = outcome.active ? formatOutcomeDetail(result?.displayText, outcome.name) : '';
    return <article key={outcome.id} className={`rop-outcome tone-${outcome.tone} ${outcome.active ? 'is-active' : ''}`}
      data-active={outcome.active} style={{ '--rop-step': stageColumns.length + 1 } as CSSProperties}>
      <i className="rop-port port-in" data-rop-port={outcome.id} aria-hidden="true" />
      <strong><i aria-hidden="true" />{outcome.name}</strong>
      {detail ? <span>{detail}</span> : null}
    </article>;
  };

  const inspectedStage = stages.find(stage => stage.stageId === inspectedStageId && stage.arms.length > 0);
  const activeScenarioLabel = lastRun
    ? lastRun.index === undefined ? 'Custom input' : samples?.[lastRun.index]?.label
    : undefined;

  return (
    <section className="live-rop" aria-label={trust && !executable
      ? trust.readOnly === false ? 'F# policy awaiting trust' : 'Read-only F# policy'
      : 'Run checked F# policy'}>
      <header className="pane-toolbar live-rop-header">
        {status}
        {threshold !== undefined && <form className="rop-limit-form" onSubmit={event => {
          event.preventDefault();
          const bps = Math.round(Number(limit) * 100);
          if (limit !== '' && bps >= 0 && bps <= 10_000) onThreshold(bps, lastRun);
        }}>
          <label title="Direct / Retail approval limit (%)">Limit
            <input type="number" aria-label="Direct / Retail limit (%)" min="0" max="100" step="0.01" required
              value={limit} onChange={event => setLimit(event.target.value)} />
            <span className="rop-limit-unit" aria-hidden="true">%</span>
          </label>
          {limitDirty && <button type="submit" className="chip-btn rop-apply" disabled={running || !samples}>Apply</button>}
        </form>}
        {onTryChange && <button type="button" className="chip-btn rop-try-change" disabled={!executable || running}
          onClick={onTryChange}><Lightbulb size={14} aria-hidden="true" />Try a change</button>}
        <div className="rop-header-tools">
          {onReset && <button type="button" className="chip-btn rop-reset" aria-label="Reset example" title="Reset to original example source" onClick={onReset}>
            <RotateCcw size={12} aria-hidden="true" />Reset
          </button>}
          {onCopy && <button type="button" className="icon-btn" aria-label="Copy .fs" title={copied ? 'Copied .fs' : 'Copy .fs'} onClick={() => {
            onCopy();
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}>
            <Copy size={14} aria-hidden="true" />
          </button>}
          <button type="button" className="icon-btn rop-download" aria-label="Download .fs" title="Download .fs" onClick={onDownload}>
            <Download size={14} aria-hidden="true" />
          </button>
          {onExport && <button type="button" className="icon-btn" aria-label="Export SVG" title="Export SVG reading summary" onClick={() => onExport('svg')}>
            <ImageDown size={14} aria-hidden="true" />
          </button>}
        </div>
      </header>
      {staleReason && <div className="rop-stale-banner" role="status">
        <TriangleAlert size={13} aria-hidden="true" />
        <span><strong>Prior board shown</strong> · {staleReason}</span>
      </div>}
      <div className="rop-stage-shell">
        <div className="rop-viewport-wrap">
          <div
            ref={scrollRef}
            className={`rop-scroll ${inspectedStage ? 'has-inspect' : ''} ${panning ? 'is-panning' : ''}`}
            tabIndex={0}
            role="region"
            aria-label="Live ROP switchboard"
            onPointerDown={onCanvasPointerDown}
          >
            <div
              className={`rop-grid ${denseInput ? 'has-dense-input' : ''} ${hasLongOutcomeNames ? 'has-long-outcomes' : ''}`}
              ref={board}
              data-flight-parity={flightSeq ? flightSeq % 2 : undefined}
              style={{
                '--rop-stage-count': stageColumns.length,
                ...(zoom !== 1 || pan.x !== 0 || pan.y !== 0
                  ? { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: '0 0' }
                  : {}),
              } as CSSProperties}
            >
              <LiveRopWires board={board} rails={rails} flightSeq={flightSeq} zoom={zoom} layoutTick={layoutTick} />
              <article
                className={`rop-card rop-input ${denseInput ? 'is-dense' : ''} ${draggingId === 'input' ? 'is-dragging' : ''}`}
                style={nodeStyle('input')}
              >
                <i className="rop-port port-out" data-rop-port="input" aria-hidden="true" />
                <div className="rop-card-head" onPointerDown={e => startNodeDrag('input', e)} title="Drag card to reposition">
                  <small>Input</small>
                  <GripHorizontal size={11} className="rop-drag-grip" aria-hidden="true" />
                </div>
                {sourceButton(input, artifact.inputType)}
                {hasScenarios && record && <>
                  <dl className={`live-rop-values ${denseInput ? 'is-list' : ''}`} aria-label="Input used for this run">
                    {(denseInput && !showAllFields && artifact.inputFields.length > 6
                      ? artifact.inputFields.slice(0, 6)
                      : artifact.inputFields
                    ).map(({ name }) => <div key={name}><dt title={name}>{name}</dt><dd title={displayInput(record[name])}>{displayInput(record[name])}</dd></div>)}
                  </dl>
                  {denseInput && artifact.inputFields.length > 6 && (
                    <button
                      type="button"
                      className="rop-inline-toggle"
                      onClick={() => { setShowAllFields(open => !open); setLayoutTick(t => t + 1); }}
                    >
                      {showAllFields ? 'Show fewer fields' : `+${artifact.inputFields.length - 6} more fields`}
                    </button>
                  )}
                </>}
                {hasScenarios ? <div className="rop-sample-list" aria-label="F# scenarios">
                  {samples ? primary.map(sample => sampleButton(sample)) : <p role="status">Reading F# scenarios…</p>}
                </div> : <div className="rop-trust">
                  <p>No scenarios have run.</p>
                  {trust && <button type="button" className="button primary rop-trust-action" disabled={trust.pending} onClick={trust.onTrust}>
                    {trust.pending ? <LoaderCircle className="spin" size={13} aria-hidden="true" /> : <ShieldCheck size={13} aria-hidden="true" />}
                    {trust.pending ? 'Preparing scenarios…' : 'Trust & run scenarios'}
                  </button>}
                  {trust?.failure && <p role="alert" className="rop-trust-failure">{trust.failure}</p>}
                  {trust && <small>Run source you trust. Scenarios execute in a worker on this device.</small>}
                </div>}
                {executable && samples && <button type="button" className="chip-btn rop-more" ref={moreButton} aria-expanded={showMore} aria-controls="rop-more-scenarios"
                  title={additional.length ? `${additional.length} more scenarios or custom input` : 'Run custom input'}
                  onClick={() => setShowMore(open => !open)}>
                  {additional.length ? `${additional.length} more…` : 'Custom input'} <ChevronDown size={12} aria-hidden="true" />
                </button>}
                <div
                  className="rop-resize-handle"
                  title="Drag to resize width · double-click to reset"
                  onPointerDown={e => startNodeResize('input', 148, e)}
                  onDoubleClick={() => resetNodeWidth('input')}
                />
              </article>

              {stageColumns.map((columnStages, colIndex) => {
                const renderStageCard = (stage: typeof stages[number]) => {
                  const { index, run, definition } = stage;
                  const nodeKey = `stage-${index}`;
                  const bypassed = run?.status === 'bypassed';
                  const isInspected = inspectedStage?.stageId === stage.stageId;
                  const previous = stages.find(s => s.nextStageIndex === index);
                  const incomingType = stage.routeCase ?? (previous && railType(previous));
                  const gutter = incomingType ? { '--rop-label-gutter': `${railLabelWidth(incomingType) + 16}px` } as CSSProperties : undefined;
                  const isTerminal = isTerminalStage(stage);
                  const showArmPorts = isTerminal && !stage.errorType;
                  const arms = stage.arms.map((arm, armIndex) => {
                    const active = run?.armIndex === armIndex;
                    const parts = armParts(arm);
                    return <li key={armIndex} className={`rop-stage-track tone-${toneForCase(arm.returnCase?.name ?? '')} ${active ? 'is-active' : ''}`}>
                      <button type="button" className="rop-arm-btn" onClick={() => onSource(arm.range)} title={[arm.pattern, arm.guard].filter(Boolean).join(' · ')}
                        aria-current={active ? 'step' : undefined}>
                        <span className="rop-arm-pattern">{parts.primary}</span>
                        {parts.guard && <span className="rop-arm-guard">{parts.guard}</span>}
                      </button>
                      {showArmPorts && <i className="rop-port port-out" data-rop-port={`arm-${index}-${armIndex}`} aria-hidden="true" />}
                    </li>;
                  });
                  const toggleInspect = () => setInspectedStageId(current => current === stage.stageId ? undefined : stage.stageId);
                  const stageDiags = definition && diagnostics?.length
                    ? diagnostics.filter(d =>
                        d.range.fileName === definition.range.fileName &&
                        d.range.startLine <= definition.range.endLine + 2 &&
                        d.range.endLine >= Math.max(1, definition.range.startLine - 1))
                    : [];
                  const okArmCount = stage.armCases.filter(c => c === 'Ok').length;
                  const okCodeText = run?.status === 'ok' && isTerminal && result?.caseName
                    ? result.caseName
                    : isTerminal
                      ? (okArmCount > 1 ? `${okArmCount} paths` : stage.successType)
                      : okArmCount > 1 ? `${okArmCount} paths` : '';
                  const held = run?.status === 'error' && activeErrorTone === 'warn';
                  const errCodeText = run?.status === 'error' && result?.caseName
                    ? result.caseName
                    : errorCases.length === 1 ? errorCases[0].name : undefined;
                  const stageStyle = nodeStyle(nodeKey, { ...(gutter ?? {}), '--rop-step': (stage.column ?? index) + 1 } as CSSProperties);
                  const stageRole = stage.routes?.length ? 'Route' : stage.errorType ? 'Check' : stage.routeCase ?? 'Decide';
                  return <article key={stage.stageId} className={`rop-card ${stage.errorType ? 'rop-gate' : 'rop-policy'} ${bypassed ? 'is-bypassed' : ''} ${isInspected ? 'is-inspected' : ''} ${stageDiags.length ? 'has-diagnostic' : ''} ${draggingId === nodeKey ? 'is-dragging' : ''}`}
                    aria-label={`Stage ${index + 1} · ${definition?.name ?? stage.kind}`} data-bypassed={bypassed} data-stage-status={run?.status} style={stageStyle}>
                    <i className="rop-port port-in" data-rop-port={`stage-${index}`} aria-hidden="true" />
                    {!stage.errorType && !stage.routes?.length && <i className="rop-port port-out" data-rop-port={`success-${index}`} aria-hidden="true" />}
                    <div className="rop-card-head" onPointerDown={e => startNodeDrag(nodeKey, e)} title="Drag card to reposition">
                      <small>{index + 1} · {bypassed ? 'Bypassed' : stageRole}</small>
                      <GripHorizontal size={11} className="rop-drag-grip" aria-hidden="true" />
                    </div>
                    {sourceButton(definition, definition?.name ?? 'Stage')}
                    <Why definition={definition} onSource={onSource} />
                    {stageDiags.map((diag, diagIndex) => (
                      <button
                        key={diagIndex}
                        type="button"
                        className={`rop-stage-diag is-${diag.severity}`}
                        onClick={() => onSource(diag.range)}
                        title={`${diag.code}: ${diag.message}`}
                      >
                        <TriangleAlert size={11} aria-hidden="true" />
                        <span><b>{diag.code}</b> {diag.code === 'FS0025' ? 'Incomplete match' : diag.message}</span>
                      </button>
                    ))}
                    {stage.routes?.length ? (
                      <ol className="rop-routes">
                        {stage.routes.map(route => {
                          const routeActive = run?.routedCase === route.caseName;
                          const routeTarget = route.targetStageIndex !== undefined
                            ? stages[route.targetStageIndex]?.definition?.name ?? 'Stage'
                            : route.outcomeCase ?? route.outcomeChannel ?? 'Outcome';
                          return (
                            <li key={route.caseName} className={`rop-stage-track tone-${toneForCase(route.caseName)} ${routeActive ? 'is-active' : ''}`}>
                              <b>{route.caseName}</b>
                              <code title={routeTarget}>{routeTarget}</code>
                              <i className="rop-port port-out" data-rop-port={`route-${index}-${route.caseName}`} aria-hidden="true" />
                            </li>
                          );
                        })}
                      </ol>
                    ) : (
                      <>
                        {stage.errorType && <div className={`rop-stage-track tone-ok ${run?.status === 'ok' ? 'is-active' : ''}`}>
                            <b>Ok</b>{okCodeText && <code>{okCodeText}</code>}
                            <i className="rop-port port-out" data-rop-port={`success-${index}`} aria-hidden="true" />
                          </div>}
                        {Boolean(arms.length) && !stage.errorType && !(hasAnyRouter && bypassed) && <ol className="rop-arms">{arms}</ol>}
                        {stage.errorType && <div className={`rop-stage-track tone-${held ? 'warn' : 'error'} ${run?.status === 'error' ? 'is-active' : ''}`}>
                            <b>{held ? 'Hold' : 'Error'}</b>{errCodeText && <code>{errCodeText}</code>}
                            <i className="rop-port port-out" data-rop-port={`error-${index}`} aria-hidden="true" />
                          </div>}
                      </>
                    )}
                    {Boolean(arms.length) && <button
                      type="button"
                      className={`rop-inspect-btn ${isInspected ? 'is-open' : ''}`}
                      aria-expanded={isInspected}
                      aria-label={`Inspect ${definition?.name ?? 'stage'} match cases`}
                      onClick={toggleInspect}
                    >
                      <Code2 size={11} aria-hidden="true" />
                      <span>{isInspected ? 'Close' : 'Look inside'}</span>
                    </button>}
                    <div
                      className="rop-resize-handle"
                      title="Drag to resize width · double-click to reset"
                      onPointerDown={e => startNodeResize(nodeKey, 145, e)}
                      onDoubleClick={() => resetNodeWidth(nodeKey)}
                    />
                  </article>;
                };
                if (columnStages.length === 1) return renderStageCard(columnStages[0]);
                return <div key={`col-${colIndex}`} className="rop-stage-lane">{columnStages.map(renderStageCard)}</div>;
              })}

              <section
                className={`rop-outcomes ${draggingId === 'outcomes' ? 'is-dragging' : ''}`}
                aria-label="Success outcomes"
                style={nodeStyle('outcomes')}
              >
                <div className="rop-section-head rop-card-head" onPointerDown={e => startNodeDrag('outcomes', e)} title="Drag column to reposition">
                  <small>Outcomes{canGroupOutcomes ? ` · ${outcomes.length}` : ''}</small>
                  <div className="rop-section-tools">
                    {canGroupOutcomes && (
                      <button
                        type="button"
                        className="rop-inline-toggle"
                        onClick={() => { setExpandOutcomes(open => !open); setLayoutTick(t => t + 1); }}
                      >
                        {expandOutcomes ? 'Compact' : `All ${outcomes.length}`}
                      </button>
                    )}
                    <GripHorizontal size={11} className="rop-drag-grip" aria-hidden="true" />
                  </div>
                </div>
                {canGroupOutcomes && expandOutcomes ? (
                  (['ok', 'warn', 'error'] as const).map(tone => {
                    const group = outcomes.filter(o => o.tone === tone);
                    if (!group.length) return null;
                    return <div key={tone} className="rop-outcome-group">
                      <span className="rop-group-label">{toneGroupLabel(tone)} ({group.length})</span>
                      {group.map(renderOutcome)}
                    </div>;
                  })
                ) : (
                  <>
                    {visibleOutcomes.map(renderOutcome)}
                    {hiddenOutcomes.length > 0 && (
                      <button
                        type="button"
                        className="rop-outcome-more"
                        onClick={() => { setExpandOutcomes(true); setLayoutTick(t => t + 1); }}
                      >
                        <i className="rop-port port-in" data-rop-port="Ok-more" aria-hidden="true" />
                        <span>+{hiddenOutcomes.length} more outcomes</span>
                        <ChevronRight size={12} aria-hidden="true" />
                      </button>
                    )}
                  </>
                )}
                <div
                  className="rop-resize-handle"
                  title="Drag to resize width · double-click to reset"
                  onPointerDown={e => startNodeResize('outcomes', 136, e)}
                  onDoubleClick={() => resetNodeWidth('outcomes')}
                />
              </section>

              {errors.length > 0 && (
                <section
                  className={`rop-errors ${draggingId === 'errors' ? 'is-dragging' : ''}`}
                  aria-label="Error outcomes"
                  style={nodeStyle('errors')}
                >
                  {canGroupErrors && (
                    <div className="rop-section-head rop-card-head" onPointerDown={e => startNodeDrag('errors', e)} title="Drag errors to reposition">
                      <small>Errors · {errors.length}</small>
                      <div className="rop-section-tools">
                        <button
                          type="button"
                          className="rop-inline-toggle"
                          onClick={() => { setExpandErrors(open => !open); setLayoutTick(t => t + 1); }}
                        >
                          {expandErrors ? 'Compact' : `All ${errors.length}`}
                        </button>
                        <GripHorizontal size={11} className="rop-drag-grip" aria-hidden="true" />
                      </div>
                    </div>
                  )}
                  {!canGroupErrors ? (
                    errors.map(renderOutcome)
                  ) : expandErrors ? (
                    errorGroups.map(group => (
                      <div key={group.label} className="rop-outcome-group">
                        <span className="rop-group-label">{group.label} ({group.items.length})</span>
                        {group.items.map(renderOutcome)}
                      </div>
                    ))
                  ) : (
                    <>
                      {errors.filter(e => e.active).map(renderOutcome)}
                      <div className="rop-error-chips">
                        {errorGroups.map(group => (
                          <button
                            key={group.label}
                            type="button"
                            className="rop-error-group-chip"
                            onClick={() => { setExpandErrors(true); setLayoutTick(t => t + 1); }}
                          >
                            <span>{group.label}</span>
                            <strong>{group.items.length}</strong>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  <div
                    className="rop-resize-handle"
                    title="Drag to resize width · double-click to reset"
                    onPointerDown={e => startNodeResize('errors', 136, e)}
                    onDoubleClick={() => resetNodeWidth('errors')}
                  />
                </section>
              )}
            </div>
          </div>
          <div className="rop-canvas-controls" role="toolbar" aria-label="Board zoom and layout controls">
            <button type="button" className="icon-btn" aria-label="Zoom out" title="Zoom out"
              onClick={() => { setZoom(Math.max(0.45, Number((zoom - 0.15).toFixed(2)))); setLayoutTick(t => t + 1); }}>
              <Minus size={13} aria-hidden="true" />
            </button>
            <button type="button" className="rop-zoom-readout" aria-label="Reset zoom" title="Reset zoom to 100%"
              onClick={() => { setZoom(1); setLayoutTick(t => t + 1); }}>
              {Math.round(zoom * 100)}%
            </button>
            <button type="button" className="icon-btn" aria-label="Zoom in" title="Zoom in"
              onClick={() => { setZoom(Math.min(1.5, Number((zoom + 0.15).toFixed(2)))); setLayoutTick(t => t + 1); }}>
              <Plus size={13} aria-hidden="true" />
            </button>
            <button type="button" className="icon-btn" aria-label="Fit view" title="Fit board to view" onClick={fitView}>
              <Maximize2 size={13} aria-hidden="true" />
            </button>
            {hasLayoutOverrides && (
              <button type="button" className="chip-btn rop-layout-reset" aria-label="Reset layout" title="Reset pan, zoom, and card positions" onClick={resetLayout}>
                <RotateCcw size={11} aria-hidden="true" /> Reset layout
              </button>
            )}
          </div>
        </div>
        {inspectedStage && (
          <div className="rop-micro-dock">
            <RopMicroInspect
              stage={inspectedStage}
              definitions={definitions}
              executable={executable}
              scenarioLabel={activeScenarioLabel}
              toneForCase={toneForCase}
              onSource={onSource}
              onClose={() => setInspectedStageId(undefined)}
            />
          </div>
        )}
      </div>
      {showMore && <div id="rop-more-scenarios" className="rop-popover" ref={morePanel} role="dialog" aria-label="Run another scenario"
        onKeyDown={event => { if (event.key === 'Escape') closeMore(); }}>
        <header>
          {additional.length > 0 && <button type="button" className="chip-btn" aria-pressed={!showingCustom} onClick={() => setCustom(false)}>F# scenarios</button>}
          <button type="button" className="chip-btn" aria-pressed={showingCustom} onClick={() => setCustom(true)}>Custom JSON</button>
          <button type="button" className="icon-btn" aria-label="Close scenarios" onClick={closeMore}><X size={14} /></button>
        </header>
        {showingCustom ? <form onSubmit={event => {
          event.preventDefault();
          try { const parsed: unknown = JSON.parse(inputJson); closeMore(); void run(parsed); }
          catch { setError('Enter a valid JSON record.'); }
        }}>
          <textarea aria-label="Sample input JSON" spellCheck={false} rows={6} value={inputJson}
            onChange={event => { setInputJson(event.target.value); setError(''); }} />
          {error && <p role="alert">{error}</p>}
          <button type="submit" className="chip-btn" disabled={running}>Run input</button>
        </form> : <div className="rop-extra-samples">{additional.map(sample => sampleButton(sample, true))}</div>}
      </div>}
      {!executable && !result ? <div className="live-rop-trace is-static" aria-label="Scenario trace">
        <output data-testid="rop-outcome" aria-live="polite">{rawOutcome}</output>
      </div> : <div className={`live-rop-trace tone-${activeTone}`} aria-label="Scenario trace">
        <div className="rop-trace-main">
          {lastRun && <span className="rop-trace-sample">{lastRun.index === undefined ? 'Custom input' : samples?.[lastRun.index]?.label}</span>}
          {lastRun && <span className="rop-trace-arrow" aria-hidden="true">→</span>}
          {failedStage && <><span className="rop-track-label">{activeErrorTone === 'warn' ? 'Stopped' : 'Error'} at Stage {failedStage.index + 1}</span><span className="rop-trace-arrow" aria-hidden="true">·</span></>}
          <span className="rop-trace-outcome" aria-hidden="true">
            {running || result?.error || !result ? rawOutcome : result.caseName ? <>
              <strong>{result.caseName}</strong>
              {traceDetail && <span className="rop-trace-detail"> · {traceDetail}</span>}
            </> : result.displayText}
          </span>
          {previousCase && <span className="rop-previous">Previously {previousCase}</span>}
          <output data-testid="rop-outcome" className="sr-only" aria-live="polite">{rawOutcome}</output>
        </div>
      </div>}
    </section>
  );
}
