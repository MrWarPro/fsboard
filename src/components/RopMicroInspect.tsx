import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, X } from 'lucide-react';
import { terminalExpression } from '../analysis/expression';
import type { Definition, MatchArm, SandboxExecutionResult, SourceRange } from '../analysis/types';
import type { RailTone } from './LiveRopWires';

type StageRunTrace = NonNullable<SandboxExecutionResult['trace']>['stages'][number];

export interface MicroInspectStage {
  index: number;
  stageId: string;
  inputType: string;
  outputType: string;
  errorType?: string;
  definition?: Definition;
  arms: MatchArm[];
  run?: StageRunTrace;
}

interface Props {
  stage: MicroInspectStage;
  definitions: Definition[];
  executable: boolean;
  scenarioLabel?: string;
  toneForCase(name: string): RailTone;
  onSource(range: SourceRange): void;
  onClose(): void;
}

interface WirePath {
  key: string;
  sx: number;
  sy: number;
  cx1: number;
  cy: number;
  cx2: number;
  ox: number;
  oy: number;
  active: boolean;
  tone: RailTone;
}

function outcomeTitle(arm: MatchArm): { title: string; detail: string } {
  const caseName = arm.returnCase?.name ?? arm.bodyView?.outcome?.case.name;
  const raw = arm.body.trim();
  if (!caseName) return { title: raw, detail: '' };
  if (raw === caseName) return { title: caseName, detail: '' };
  let detail = raw.startsWith(`${caseName} `) ? raw.slice(caseName.length + 1).trim() : raw;
  if (detail.startsWith('(') && detail.endsWith(')')) {
    detail = detail.slice(1, -1).trim();
  }
  return { title: caseName, detail };
}

export function RopMicroInspect({ stage, definitions, executable, scenarioLabel, toneForCase, onSource, onClose }: Props) {
  const gridRef = useRef<HTMLDivElement>(null);
  const subjectRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [wires, setWires] = useState<WirePath[]>([]);

  const expr = terminalExpression(stage.definition?.body);
  const subject = expr?.subject;
  const whyNote = stage.definition?.annotation?.notes.find(n => n.kind === 'why');
  const activeArm = stage.run?.armIndex;
  const bypassed = stage.run?.status === 'bypassed';

  const helpers = (stage.definition?.references ?? [])
    .map(id => definitions.find(d => d.id === id))
    .filter((d): d is Definition => !!d && d.kind === 'function' && d.id !== stage.definition?.id);

  const wireSignature = `${stage.stageId}:${stage.arms.length}:${activeArm ?? 'none'}:${stage.run?.status ?? 'idle'}`;

  useEffect(() => {
    const root = gridRef.current;
    const subjEl = subjectRef.current;
    if (!root || !subjEl) return;
    const measure = () => {
      const wb = root.getBoundingClientRect();
      if (!wb.width) return;
      const sb = subjEl.getBoundingClientRect();
      const sx = sb.right - wb.left;
      const sy = sb.top + sb.height / 2 - wb.top;
      const next: WirePath[] = [];
      root.querySelectorAll<HTMLElement>('[data-micro-case]').forEach(caseEl => {
        const idx = caseEl.dataset.microCase!;
        const outEl = root.querySelector<HTMLElement>(`[data-micro-out="${idx}"]`);
        if (!outEl) return;
        const cb = caseEl.getBoundingClientRect();
        const ob = outEl.getBoundingClientRect();
        next.push({
          key: idx,
          sx,
          sy,
          cx1: cb.left - wb.left,
          cy: cb.top + cb.height / 2 - wb.top,
          cx2: cb.right - wb.left,
          ox: ob.left - wb.left,
          oy: ob.top + ob.height / 2 - wb.top,
          active: caseEl.dataset.microActive === 'true',
          tone: (caseEl.dataset.microTone as RailTone) || 'ok',
        });
      });
      setWires(next);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    measure();
    const raf = requestAnimationFrame(measure);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [wireSignature]);

  return (
    <section
      ref={panelRef}
      className="rop-micro"
      aria-label={`Inspect ${stage.definition?.name ?? 'stage'} match cases`}
      onKeyDown={e => { if (e.key === 'Escape') onClose(); }}
    >
      <header className="rop-micro-head">
        <div className="rop-micro-title-group">
          <button
            type="button"
            className="rop-source-link rop-micro-name"
            disabled={!stage.definition}
            onClick={() => stage.definition && onSource(stage.definition.range)}
            title={`Open ${stage.definition?.name ?? 'stage'} in source`}
          >
            {stage.definition?.name ?? 'Stage'}
            <ArrowUpRight size={12} aria-hidden="true" />
          </button>
          <span className="rop-micro-sig">
            <code>{stage.inputType}</code>
            <span aria-hidden="true">→</span>
            <code>{stage.outputType}</code>
          </span>
        </div>
        <div className="rop-micro-actions">
          {executable && scenarioLabel && (
            <span className={`rop-micro-scenario ${bypassed ? 'is-bypassed' : ''}`}>
              {bypassed ? `${scenarioLabel} · bypassed` : scenarioLabel}
            </span>
          )}
          <button type="button" className="chip-btn" aria-label="Close stage inspector" onClick={onClose}>
            <X size={12} aria-hidden="true" /> Close
          </button>
        </div>
      </header>

      {whyNote && (
        <div className="rop-micro-why">
          <button type="button" className="board-annotation is-why" onClick={() => onSource(whyNote.range)}>
            <span><strong>Why:</strong> {whyNote.text}</span>
          </button>
        </div>
      )}

      <div className="rop-micro-scroll">
        <div className="rop-micro-grid" ref={gridRef}>
          <svg className="rop-micro-wires" aria-hidden="true">
            {wires.map(w => {
              const mid1 = w.sx + (w.cx1 - w.sx) * 0.52;
              const mid2 = w.cx2 + (w.ox - w.cx2) * 0.5;
              return (
                <g key={w.key} className={`rop-micro-wire tone-${w.tone} ${w.active ? 'is-active' : ''}`}>
                  <path className="wire-in" d={`M ${w.sx} ${w.sy} C ${mid1} ${w.sy}, ${mid1} ${w.cy}, ${w.cx1} ${w.cy}`} />
                  <circle className="dot-in" cx={w.cx1} cy={w.cy} r={3.2} />
                  <path className="wire-out" d={`M ${w.cx2} ${w.cy} C ${mid2} ${w.cy}, ${mid2} ${w.oy}, ${w.ox} ${w.oy}`} />
                  <circle className="dot-out" cx={w.cx2} cy={w.cy} r={3.2} />
                  <polygon className="arrow-out" points={`${w.ox - 3},${w.oy} ${w.ox - 8.5},${w.oy - 3.2} ${w.ox - 8.5},${w.oy + 3.2}`} />
                </g>
              );
            })}
            {wires[0] && <circle className="dot-subj" cx={wires[0].sx} cy={wires[0].sy} r={3.8} />}
          </svg>

          <div className="rop-micro-col">
            <small className="rop-micro-eyebrow">Match subject</small>
            <div className="rop-micro-subject" ref={subjectRef}>
              <button
                type="button"
                className="rop-micro-subject-btn"
                disabled={!subject}
                onClick={() => subject && onSource(subject.range)}
                title="Open match subject in source"
              >
                <code>{subject?.text ?? stage.inputType}</code>
              </button>
              {executable && (
                <span className={`rop-micro-live ${bypassed ? 'is-bypassed' : ''}`}>
                  {bypassed
                    ? 'Bypassed at earlier stage'
                    : activeArm !== undefined
                      ? `Matched case 0${activeArm + 1}`
                      : stage.run?.status === 'ok'
                        ? 'Evaluated · Ok'
                        : stage.run?.status === 'error'
                          ? 'Evaluated · Error'
                          : 'Waiting for run'}
                </span>
              )}
            </div>
          </div>

          <div className="rop-micro-col">
            <small className="rop-micro-eyebrow">{stage.arms.length} F# match cases (top → bottom)</small>
            <ol className="rop-micro-stack">
              {stage.arms.map((arm, idx) => {
                const active = executable && !bypassed && activeArm === idx;
                const caseName = arm.returnCase?.name ?? arm.bodyView?.outcome?.case.name ?? '';
                const tone: RailTone = caseName === 'Error' ? 'error' : caseName === 'Ok' ? 'ok' : toneForCase(caseName);
                const status = !executable
                  ? ''
                  : bypassed
                    ? 'bypassed'
                    : active
                      ? 'matched'
                      : activeArm !== undefined
                        ? idx < activeArm ? 'false' : 'not reached'
                        : '';
                const dimmed = executable && (bypassed || (activeArm !== undefined && !active));
                return (
                  <li
                    key={idx}
                    className={`rop-micro-row tone-${tone} ${active ? 'is-active' : ''} ${dimmed ? 'is-dim' : ''}`}
                    data-micro-case={idx}
                    data-micro-active={active}
                    data-micro-tone={tone}
                  >
                    <button type="button" className="rop-micro-row-btn" onClick={() => onSource(arm.range)} aria-current={active ? 'step' : undefined}>
                      <div className="rop-micro-row-top">
                        <span>
                          <span className="rop-micro-num">{String(idx + 1).padStart(2, '0')}</span>
                          <code className="rop-micro-pat">{arm.pattern}</code>
                        </span>
                        {status && <span className="rop-micro-pill">{active ? `● ${status}` : status}</span>}
                      </div>
                      {arm.guard && <code className="rop-micro-guard">when {arm.guard}</code>}
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>

          <div className="rop-micro-col">
            <small className="rop-micro-eyebrow">Returned outcome</small>
            <ol className="rop-micro-stack">
              {stage.arms.map((arm, idx) => {
                const active = executable && !bypassed && activeArm === idx;
                const caseName = arm.returnCase?.name ?? arm.bodyView?.outcome?.case.name ?? '';
                const tone: RailTone = caseName === 'Error' ? 'error' : caseName === 'Ok' ? 'ok' : toneForCase(caseName);
                const dimmed = executable && (bypassed || (activeArm !== undefined && !active));
                const out = outcomeTitle(arm);
                return (
                  <li
                    key={idx}
                    className={`rop-micro-row tone-${tone} ${active ? 'is-active' : ''} ${dimmed ? 'is-dim' : ''}`}
                    data-micro-out={idx}
                  >
                    <button type="button" className="rop-micro-row-btn" onClick={() => onSource(arm.range)}>
                      <strong className="rop-micro-out-head">
                        <i aria-hidden="true" />
                        {out.title}
                      </strong>
                      {out.detail && <code className="rop-micro-out-detail">{out.detail}</code>}
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      </div>

      {helpers.length > 0 && (
        <footer className="rop-micro-foot">
          <span>Layer 1 helpers:</span>
          <div className="rop-micro-helpers">
            {helpers.map(helper => (
              <button
                key={helper.id}
                type="button"
                className="chip-btn rop-helper-pill"
                onClick={() => onSource(helper.range)}
                title={`Jump to ${helper.qualifiedName}`}
              >
                {helper.name} <ArrowUpRight size={11} aria-hidden="true" />
              </button>
            ))}
          </div>
        </footer>
      )}
    </section>
  );
}
