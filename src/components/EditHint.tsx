import { useEffect, useRef, useState } from 'react';
import { ArrowDownUp, ChevronDown, ChevronUp, Code2, Lightbulb, Play, Undo2, X } from 'lucide-react';
import type { EditGuide } from '../workspace/examples';

interface Props {
  guide: EditGuide;
  order: 'original' | 'reversed' | 'custom';
  result?: { label?: string; outcome?: string };
  onRun(): void;
  onHighlight(): void;
  onSwap(reverse: boolean): void;
  onClose(): void;
}

export function EditHint({ guide, order, result, onRun, onHighlight, onSwap, onClose }: Props) {
  const { experiment } = guide;
  const [step, setStep] = useState(1);
  const [collapsed, setCollapsed] = useState(false);
  const [before, setBefore] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  const outcome = experiment && result?.label === experiment.scenario ? result.outcome : undefined;
  const ready = order === (step === 4 ? 'reversed' : 'original');

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  function runExample() {
    onRun();
    setStep(2);
  }

  function showChecks() {
    onHighlight();
    setStep(3);
  }

  function swap() {
    setBefore(outcome);
    onSwap(false);
    setStep(4);
  }

  function undo() {
    onSwap(true);
    setStep(3);
  }

  return <section role="dialog" aria-label="Try a change" className="edit-hint">
    <div className="edit-hint-heading">
      <Lightbulb size={15} aria-hidden="true" />
      <h2 ref={heading} tabIndex={-1}>Try a change</h2>
      {experiment && <span>Step {step} of 4</span>}
      <button type="button" className="icon-btn" aria-expanded={!collapsed}
        aria-label={collapsed ? 'Expand guide' : 'Collapse guide'} onClick={() => setCollapsed(!collapsed)}>
        {collapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
      </button>
      <button type="button" className="icon-btn" aria-label="Close edit guide" onClick={onClose}><X size={14} /></button>
    </div>
    {!collapsed && <div className="edit-hint-body">
      {experiment && <div className="edit-progress" aria-hidden="true">
        {[1, 2, 3, 4].map(n => <span key={n} className={n <= step ? 'filled' : ''} />)}
      </div>}
      {!experiment ? <p>{guide.instruction}</p>
        : !ready ? <>
          <h3>{order === 'reversed' ? 'Dispute already comes first' : 'Custom source detected'}</h3>
          <p>{order === 'reversed' ? 'Restore the original order to try again.'
            : 'The guide only edits the original preset. Save your changes before using Reset to start over.'}</p>
          <div className="edit-actions">
            {order === 'reversed' && <button className="button" onClick={undo}>Restore limit first</button>}
            <button className="button primary" onClick={onClose}>Close</button>
          </div>
        </> : step === 1 ? <>
          <h3>Which check wins?</h3>
          <p>{guide.instruction}</p>
          <div className="edit-actions">
            <button className="button primary" onClick={runExample}><Play size={13} />Run {experiment.scenario}</button>
          </div>
        </> : !outcome ? <>
          <p role="status">{result ? 'Select the guided scenario to continue.' : 'Checking the policy and running the scenario…'}</p>
          {result && <div className="edit-actions"><button className="button primary" onClick={onRun}>Run {experiment.scenario}</button></div>}
        </> : step === 2 ? <>
          <h3>{outcome} · {experiment.scenario}</h3>
          <p>The request is $5 over the balance. The limit check stops the refund before the dispute check runs.</p>
          <div className="edit-actions">
            <button className="text-btn" onClick={() => setStep(1)}>Back</button>
            <button className="button primary" onClick={showChecks}><Code2 size={14} />Show checks in F#</button>
          </div>
        </> : step === 3 ? <>
          <h3>{experiment.question}</h3>
          <p>F# runs the highlighted checks from top to bottom. Swap the two lines and replay the same request.</p>
          <div className="edit-order">Now <span>Refund limit</span> → <span>Dispute</span></div>
          <div className="edit-actions">
            <button className="text-btn" onClick={runExample}>Back</button>
            <button className="button primary" onClick={swap}><ArrowDownUp size={14} />Swap &amp; replay</button>
          </div>
        </> : <>
          <h3>Same request, different order</h3>
          <div className="edit-comparison" role="status">
            <div>Limit first<strong>{before}</strong></div>
            <div>Dispute first<strong>{outcome}</strong></div>
          </div>
          <p>The pending chargeback puts the refund on hold. The limit check is bypassed.</p>
          <div className="edit-actions">
            <button className="text-btn" onClick={undo}><Undo2 size={13} />Undo swap</button>
            <button className="button primary" onClick={onClose}>Done</button>
          </div>
        </>}
    </div>}
  </section>;
}
