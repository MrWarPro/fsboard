import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LiveRopPlan } from '../src/analysis/liveRop';
import type { Definition, MatchArm } from '../src/analysis/types';
import { LiveRopPanel } from '../src/components/LiveRopPanel';
import { armParts, formatOutcomeDetail } from '../src/components/ropDisplay';

const runRopInSandbox = vi.fn();
vi.mock('../src/analysis/sandboxClient', () => ({
  runRopInSandbox: (...args: unknown[]) => runRopInSandbox(...args),
}));

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const range = { fileName: 'Promo.fs', startLine: 1, endLine: 1, startColumn: 0, endColumn: 10 };

const plan: LiveRopPlan = {
  entryId: 'Promo.fs::Promo.decide',
  inputId: 'Promo.fs::Promo.OrderInput',
  inputType: 'OrderInput',
  inputFields: [{ name: 'DiscountPct', type: 'decimal' }],
  outcomeType: 'PromoDecision',
  outcomeId: 'Promo.fs::Promo.PromoDecision',
  errorType: 'ValidationError',
  errorId: 'Promo.fs::Promo.ValidationError',
  stages: [
    {
      stageId: '0:Promo.fs::Promo.validateOrder',
      targetId: 'Promo.fs::Promo.validateOrder',
      kind: 'call',
      inputType: 'OrderInput',
      outputType: 'Result<ValidatedOrder, ValidationError>',
      successType: 'ValidatedOrder',
      errorType: 'ValidationError',
      armCases: ['Error', 'Error', 'Error', 'Ok'],
    },
    {
      stageId: '1:Promo.fs::Promo.evaluatePromoPolicy',
      targetId: 'Promo.fs::Promo.evaluatePromoPolicy',
      kind: 'result-map',
      inputType: 'ValidatedOrder',
      outputType: 'PromoDecision',
      successType: 'PromoDecision',
      armCases: ['NeedsReview', 'AutoApproved'],
    },
  ],
};

const definitions: Definition[] = [
  { id: plan.inputId, name: 'OrderInput', qualifiedName: 'Promo.OrderInput', kind: 'record', signature: 'type OrderInput', references: [], range },
  {
    id: plan.outcomeId!,
    name: 'PromoDecision',
    qualifiedName: 'Promo.PromoDecision',
    kind: 'union',
    signature: 'type PromoDecision',
    members: [
      { name: 'NeedsReview', type: 'decimal * string' },
      { name: 'AutoApproved', type: 'decimal' },
    ],
    references: [],
    range,
  },
  {
    id: plan.errorId!,
    name: 'ValidationError',
    qualifiedName: 'Promo.ValidationError',
    kind: 'union',
    signature: 'type ValidationError',
    members: [{ name: 'InvalidOrder', type: 'string' }],
    references: [],
    range,
  },
  {
    id: 'Promo.fs::Promo.validateOrder',
    name: 'validateOrder',
    qualifiedName: 'Promo.validateOrder',
    kind: 'function',
    signature: 'val validateOrder',
    references: ['Promo.fs::Promo.parseChannel'],
    body: {
      kind: 'match',
      text: 'match input.Channel |> parseChannel with ...',
      subject: { text: 'input.Channel |> parseChannel', range },
      arms: [
        { pattern: 'None', body: 'Error (InvalidOrder "Unknown sales channel")', returnCase: { typeId: 'Result', name: 'Error', range }, range },
        { pattern: 'Some _', guard: 'not (input |> hasDeliverableUnits)', body: 'Error (InvalidOrder "Qty")', returnCase: { typeId: 'Result', name: 'Error', range }, range },
        { pattern: 'Some _', guard: 'not (input |> hasPositiveTotal)', body: 'Error (InvalidOrder "Total")', returnCase: { typeId: 'Result', name: 'Error', range }, range },
        { pattern: 'Some ch', body: 'Ok (ValidatedOrder (ch, input))', returnCase: { typeId: 'Result', name: 'Ok', range }, range },
      ],
      range,
    },
    range,
  },
  { id: 'Promo.fs::Promo.parseChannel', name: 'parseChannel', qualifiedName: 'Promo.parseChannel', kind: 'function', private: true, signature: 'val parseChannel', references: [], range },
  { id: 'Promo.fs::Promo.evaluatePromoPolicy', name: 'evaluatePromoPolicy', qualifiedName: 'Promo.evaluatePromoPolicy', kind: 'function', signature: 'val evaluatePromoPolicy', references: [], range: { ...range, startLine: 10, endLine: 15 } },
];

afterEach(() => {
  cleanup();
  runRopInSandbox.mockReset();
});

describe('LiveRopPanel read-only reader mode', () => {
  it('renders the railway plan without touching the sandbox until trusted and supports per-node Micro Inspect', () => {
    const onTrust = vi.fn();
    const onSource = vi.fn();
    render(
      <LiveRopPanel
        artifact={plan}
        executable={false}
        trust={{ pending: false, onTrust }}
        definitions={definitions}
        status={<span>Checked</span>}
        onThreshold={() => {}}
        onSource={onSource}
        onDownload={() => {}}
        onFallback={() => {}}
      />,
    );

    expect(screen.getByRole('region', { name: 'Read-only F# policy' })).toBeTruthy();
    expect(screen.getByTestId('rop-outcome').textContent).toBe('Not run · read-only');
    expect(runRopInSandbox).not.toHaveBeenCalled();

    // Result Gate uses the unified "Look inside" toggle at Macro level, and reveals all 4 F# cases in Left -> Right Micro Inspect
    const inspectBtn = screen.getByRole('button', { name: 'Inspect validateOrder match cases' });
    expect(inspectBtn.textContent).toContain('Look inside');
    fireEvent.click(inspectBtn);
    const inspector = screen.getByRole('region', { name: 'Inspect validateOrder match cases' });
    expect(inspector.textContent).toContain('input.Channel |> parseChannel');
    expect(inspector.textContent).toContain('4 F# match cases');
    fireEvent.click(screen.getByRole('button', { name: 'parseChannel' }));
    expect(onSource).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close stage inspector' }));
    expect(screen.queryByRole('region', { name: 'Inspect validateOrder match cases' })).toBeNull();

    const button = screen.getByRole('button', { name: 'Trust & run scenarios' });
    fireEvent.click(button);
    expect(onTrust).toHaveBeenCalledTimes(1);
    expect(runRopInSandbox).not.toHaveBeenCalled();
  });

  it('disables the trust button while scenarios are preparing and shows trust failure', () => {
    render(
      <LiveRopPanel
        artifact={plan}
        executable={false}
        trust={{ pending: true, failure: 'Sample could not emit.', onTrust: () => {} }}
        definitions={definitions}
        status={<span>Checked</span>}
        onThreshold={() => {}}
        onSource={() => {}}
        onDownload={() => {}}
        onFallback={() => {}}
      />,
    );

    const button = screen.getByRole('button', { name: 'Preparing scenarios…' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe('Sample could not emit.');
    expect(runRopInSandbox).not.toHaveBeenCalled();
  });

  it('shows stale banner, inline stage FS0025 diagnostic badge, and Copy/Export/Reset actions', () => {
    const onSource = vi.fn();
    const onCopy = vi.fn();
    const onExport = vi.fn();
    const onReset = vi.fn();
    render(
      <LiveRopPanel
        artifact={plan}
        executable={false}
        staleReason="Fix compiler issues in Feedback."
        diagnostics={[
          {
            source: 'compiler',
            severity: 'warning',
            code: 'FS0025',
            message: 'Incomplete pattern matches on this expression.',
            range: { ...range, startLine: 11, endLine: 11 },
          },
        ]}
        definitions={definitions}
        status={<span>Checking</span>}
        onThreshold={() => {}}
        onSource={onSource}
        onCopy={onCopy}
        onDownload={() => {}}
        onExport={onExport}
        onReset={onReset}
        onFallback={() => {}}
      />,
    );

    expect(screen.getByText(/Prior board shown/)).toBeTruthy();
    expect(screen.getByText(/Fix compiler issues in Feedback\./)).toBeTruthy();
    const diagBtn = screen.getByRole('button', { name: /FS0025/ });
    expect(diagBtn.textContent).toContain('Incomplete match');
    fireEvent.click(diagBtn);
    expect(onSource).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Copy .fs' }));
    expect(onCopy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Export SVG' }));
    expect(onExport).toHaveBeenCalledWith('svg');
    fireEvent.click(screen.getByRole('button', { name: 'Reset example' }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('groups dense outcomes/errors, renders non-truncated list inputs, and exposes spatial zoom controls', async () => {
    const densePlan: LiveRopPlan = {
      entryId: 'Dense.fs::Dense.decide',
      inputId: 'Dense.fs::Dense.Input',
      inputType: 'Input',
      inputFields: [
        { name: 'Action', type: 'string' },
        { name: 'FileNames', type: 'string' },
        { name: 'SourceBytes', type: 'int' },
        { name: 'SourceChars', type: 'int' },
        { name: 'Dirty', type: 'bool' },
        { name: 'DiscardEdits', type: 'bool' },
        { name: 'ExportUrlAllowed', type: 'bool' },
        { name: 'ExportUrlLength', type: 'int' },
      ],
      outcomeType: 'Outcome',
      outcomeId: 'Dense.fs::Dense.Outcome',
      errorType: 'Rejection',
      errorId: 'Dense.fs::Dense.Rejection',
      stages: [
        {
          stageId: '0:Dense.fs::Dense.admitWorkspace',
          targetId: 'Dense.fs::Dense.admitWorkspace',
          kind: 'call',
          inputType: 'Input',
          outputType: 'Result<Admitted, Rejection>',
          successType: 'Admitted',
          errorType: 'Rejection',
          armCases: ['Error', 'Ok'],
        },
      ],
    };
    const denseDefs: Definition[] = [
      { id: densePlan.inputId, name: 'Input', qualifiedName: 'Dense.Input', kind: 'record', signature: 'type Input', references: [], range },
      {
        id: densePlan.outcomeId!,
        name: 'Outcome',
        qualifiedName: 'Dense.Outcome',
        kind: 'union',
        signature: 'type Outcome',
        members: Array.from({ length: 8 }, (_, i) => ({ name: `OutcomeCase${i + 1}`, type: '' })),
        references: [],
        range,
      },
      {
        id: densePlan.errorId!,
        name: 'Rejection',
        qualifiedName: 'Dense.Rejection',
        kind: 'union',
        signature: 'type Rejection',
        members: Array.from({ length: 6 }, (_, i) => ({ name: `RejectCase${i + 1}`, type: '' })),
        references: [],
        range,
      },
      {
        id: 'Dense.fs::Dense.admitWorkspace',
        name: 'admitWorkspace',
        qualifiedName: 'Dense.admitWorkspace',
        kind: 'function',
        signature: 'val admitWorkspace',
        references: [],
        body: {
          kind: 'match',
          text: 'match input.Action with ...',
          arms: [
            { pattern: '_', body: 'Error RejectCase1', returnCase: { typeId: 'Result', name: 'Error', range }, range },
            { pattern: '_', body: 'Ok input', returnCase: { typeId: 'Result', name: 'Ok', range }, range },
          ],
          range,
        },
        range,
      },
    ];
    runRopInSandbox
      .mockResolvedValueOnce({
        ok: true,
        elapsedMs: 1,
        displayText: '1 scenarios',
        scenarios: [{ label: 'Default', input: {
          Action: 'Check', FileNames: 'A.fs', SourceBytes: 100, SourceChars: 100,
          Dirty: false, DiscardEdits: false, ExportUrlAllowed: true, ExportUrlLength: 1400,
        } }],
      })
      .mockResolvedValueOnce({
        ok: true,
        elapsedMs: 1,
        caseName: 'OutcomeCase1',
        displayText: 'OutcomeCase1',
        trace: { track: 'Ok', stages: [{ stageId: densePlan.stages[0].stageId, status: 'ok', armIndex: 1 }] },
      });

    render(
      <LiveRopPanel
        artifact={{ ...densePlan, emittedJs: '' }}
        executable={true}
        definitions={denseDefs}
        status={<span>Checked</span>}
        onThreshold={() => {}}
        onSource={() => {}}
        onDownload={() => {}}
        onFallback={() => {}}
      />,
    );

    const moreOutcomesBtn = await screen.findByRole('button', { name: /\+4 more outcomes/i });
    expect(moreOutcomesBtn).toBeTruthy();
    expect(screen.getByRole('button', { name: /\+2 more fields/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All 6' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /\+2 more fields/i }));
    expect(screen.getByText('ExportUrlAllowed')).toBeTruthy();
    expect(screen.getByText('ExportUrlLength')).toBeTruthy();

    fireEvent.click(moreOutcomesBtn);
    expect(screen.getByText('OutcomeCase8')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(screen.getByRole('button', { name: 'Reset zoom' }).textContent).toBe('85%');
    fireEvent.click(screen.getByRole('button', { name: 'Reset layout' }));
    expect(screen.getByRole('button', { name: 'Reset zoom' }).textContent).toBe('100%');
  });

  it('renders Mức 1 active error detail on Result cards and Mức 2 Multi-Way DU router lanes', async () => {
    const routerPlan: LiveRopPlan = {
      entryId: 'Triage.fs::Triage.decide',
      inputId: 'Triage.fs::Triage.Input',
      inputType: 'Input',
      inputFields: [{ name: 'Amount', type: 'decimal' }],
      outcomeType: 'FinalDecision',
      outcomeId: 'Triage.fs::Triage.FinalDecision',
      stages: [
        {
          stageId: '0:Triage.fs::Triage.triageOrder',
          targetId: 'Triage.fs::Triage.triageOrder',
          kind: 'call',
          column: 0,
          inputType: 'Input',
          outputType: 'Route',
          successType: 'Route',
          armCases: ['Invalid', 'FastTrack', 'ManualEscalation'],
          routes: [
            { caseName: 'FastTrack', targetStageIndex: 1 },
            { caseName: 'ManualEscalation', targetStageIndex: 2 },
            { caseName: 'Invalid', outcomeCase: 'Rejected' },
          ],
        },
        {
          stageId: '1:Triage.fs::Triage.priceFastTrack',
          targetId: 'Triage.fs::Triage.priceFastTrack',
          kind: 'du-branch',
          column: 1,
          routeCase: 'FastTrack',
          inputType: 'Input',
          outputType: 'FinalDecision',
          successType: 'FinalDecision',
          armCases: ['AutoApproved'],
        },
        {
          stageId: '2:Triage.fs::Triage.routeEscalation',
          targetId: 'Triage.fs::Triage.routeEscalation',
          kind: 'du-branch',
          column: 1,
          routeCase: 'ManualEscalation',
          inputType: 'Input',
          outputType: 'FinalDecision',
          successType: 'FinalDecision',
          armCases: ['FinanceReview'],
        },
      ],
    };
    const routerDefs: Definition[] = [
      { id: routerPlan.inputId, name: 'Input', qualifiedName: 'Triage.Input', kind: 'record', signature: 'type Input', references: [], range },
      {
        id: routerPlan.outcomeId!,
        name: 'FinalDecision',
        qualifiedName: 'Triage.FinalDecision',
        kind: 'union',
        signature: 'type FinalDecision',
        members: [
          { name: 'AutoApproved', type: '' },
          { name: 'FinanceReview', type: '' },
          { name: 'Rejected', type: 'string' },
        ],
        references: [],
        range,
      },
      { id: 'Triage.fs::Triage.triageOrder', name: 'triageOrder', qualifiedName: 'Triage.triageOrder', kind: 'function', signature: 'val triageOrder', references: [], range },
      { id: 'Triage.fs::Triage.priceFastTrack', name: 'priceFastTrack', qualifiedName: 'Triage.priceFastTrack', kind: 'function', signature: 'val priceFastTrack', references: [], range },
      { id: 'Triage.fs::Triage.routeEscalation', name: 'routeEscalation', qualifiedName: 'Triage.routeEscalation', kind: 'function', signature: 'val routeEscalation', references: [], range },
    ];
    runRopInSandbox
      .mockResolvedValueOnce({
        ok: true,
        elapsedMs: 1,
        displayText: '1 scenarios',
        scenarios: [{ label: 'Escalate', input: { Amount: '750' } }],
      })
      .mockResolvedValueOnce({
        ok: true,
        elapsedMs: 1,
        caseName: 'FinanceReview',
        displayText: 'FinanceReview',
        trace: {
          track: 'Decision',
          stages: [
            { stageId: routerPlan.stages[0].stageId, status: 'ok', armIndex: 2, routedCase: 'ManualEscalation' },
            { stageId: routerPlan.stages[1].stageId, status: 'bypassed' },
            { stageId: routerPlan.stages[2].stageId, status: 'ok', armIndex: 0 },
          ],
        },
      });

    const { container } = render(
      <LiveRopPanel
        artifact={{ ...routerPlan, emittedJs: '' }}
        executable={true}
        definitions={routerDefs}
        status={<span>Checked</span>}
        onThreshold={() => {}}
        onSource={() => {}}
        onDownload={() => {}}
        onFallback={() => {}}
      />,
    );

    expect(await screen.findByText('1 · Route')).toBeTruthy();
    expect(container.querySelectorAll('.rop-routes li')).toHaveLength(3);
    expect(container.querySelectorAll('.rop-stage-lane .rop-card')).toHaveLength(2);
    expect(screen.getByText('FastTrack')).toBeTruthy();
    expect(screen.getByText('ManualEscalation')).toBeTruthy();
  });

  it('renders a 4-column board with unequal depth, distinguishes identical Ok/Error names on direct wires, computes reachable bypass counts, and inspects Look inside across columns', async () => {
    runRopInSandbox.mockReset();
    const matchRange = { fileName: 'Dag.fs', startLine: 1, endLine: 1, startColumn: 0, endColumn: 10 };
    const dagPlan: LiveRopPlan = {
      entryId: 'Dag.fs::Dag.decide',
      inputId: 'Dag.fs::Dag.Input',
      inputType: 'Input',
      inputFields: [{ name: 'N', type: 'int' }],
      outcomeType: 'Decision',
      outcomeId: 'Dag.fs::Dag.Decision',
      errorType: 'GateError',
      errorId: 'Dag.fs::Dag.GateError',
      stages: [
        {
          stageId: '0:Dag.fs::Dag.validate',
          targetId: 'Dag.fs::Dag.validate',
          kind: 'call',
          column: 0,
          nextStageIndex: 1,
          resultReturn: true,
          inputType: 'Input',
          outputType: 'Result<Input, GateError>',
          successType: 'Input',
          errorType: 'GateError',
          armCases: ['Error', 'Ok'],
        },
        {
          stageId: '1:Dag.fs::Dag.route',
          targetId: 'Dag.fs::Dag.route',
          kind: 'call',
          column: 1,
          routes: [
            { caseName: 'Fast', targetStageIndex: 2 },
            { caseName: 'Deep', targetStageIndex: 3 },
            { caseName: 'FastOk', outcomeCase: 'Denied', outcomeChannel: 'Ok' },
            { caseName: 'HardDeny', outcomeChannel: 'Error' },
          ],
          inputType: 'Input',
          outputType: 'Route',
          successType: 'Route',
          armCases: ['Fast', 'Deep', 'FastOk', 'HardDeny'],
        },
        {
          stageId: '2:Dag.fs::Dag.fastCheck',
          targetId: 'Dag.fs::Dag.fastCheck',
          kind: 'du-branch',
          column: 2,
          routeCase: 'Fast',
          inputType: 'Input',
          outputType: 'Result<Decision, GateError>',
          successType: 'Decision',
          errorType: 'GateError',
          armCases: ['Error', 'Ok'],
        },
        {
          stageId: '3:Dag.fs::Dag.deepPrep',
          targetId: 'Dag.fs::Dag.deepPrep',
          kind: 'du-branch',
          column: 2,
          nextStageIndex: 4,
          routeCase: 'Deep',
          inputType: 'Input',
          outputType: 'Input',
          successType: 'Input',
          armCases: ['_'],
        },
        {
          stageId: '4:Dag.fs::Dag.deepFinish',
          targetId: 'Dag.fs::Dag.deepFinish',
          kind: 'call',
          column: 3,
          inputType: 'Input',
          outputType: 'Decision',
          successType: 'Decision',
          armCases: ['Approved'],
        },
      ],
    };
    const arm = (pattern: string, body: string) => ({ pattern, body, range: matchRange });
    const dagDefs: Definition[] = [
      { id: dagPlan.inputId, name: 'Input', qualifiedName: 'Dag.Input', kind: 'record', signature: 'type Input', references: [], range: matchRange },
      {
        id: dagPlan.outcomeId!,
        name: 'Decision',
        qualifiedName: 'Dag.Decision',
        kind: 'union',
        signature: 'type Decision',
        members: [{ name: 'Approved', type: '' }, { name: 'Denied', type: '' }],
        references: [],
        range: matchRange,
      },
      {
        id: dagPlan.errorId!,
        name: 'GateError',
        qualifiedName: 'Dag.GateError',
        kind: 'union',
        signature: 'type GateError',
        members: [{ name: 'Denied', type: '' }],
        references: [],
        range: matchRange,
      },
      {
        id: 'Dag.fs::Dag.validate', name: 'validate', qualifiedName: 'Dag.validate', kind: 'function',
        signature: 'val validate', references: [], range: matchRange,
        body: { kind: 'match', text: 'match i', range: matchRange, arms: [arm('n when n < 0', 'Error Denied'), arm('_', 'Ok i')] },
      },
      {
        id: 'Dag.fs::Dag.route', name: 'route', qualifiedName: 'Dag.route', kind: 'function',
        signature: 'val route', references: [], range: matchRange,
        body: { kind: 'match', text: 'match i', range: matchRange, arms: [arm('0', 'HardDeny'), arm('_', 'Fast i')] },
      },
      {
        id: 'Dag.fs::Dag.fastCheck', name: 'fastCheck', qualifiedName: 'Dag.fastCheck', kind: 'function',
        signature: 'val fastCheck', references: [], range: matchRange,
        body: { kind: 'match', text: 'match i', range: matchRange, arms: [arm('1', 'Error Denied'), arm('_', 'Ok Approved')] },
      },
      {
        id: 'Dag.fs::Dag.deepPrep', name: 'deepPrep', qualifiedName: 'Dag.deepPrep', kind: 'function',
        signature: 'val deepPrep', references: [], range: matchRange,
        body: { kind: 'match', text: 'match i', range: matchRange, arms: [arm('_', 'i')] },
      },
      {
        id: 'Dag.fs::Dag.deepFinish', name: 'deepFinish', qualifiedName: 'Dag.deepFinish', kind: 'function',
        signature: 'val deepFinish', references: [], range: matchRange,
        body: { kind: 'match', text: 'match i', range: matchRange, arms: [arm('_', 'Approved')] },
      },
    ];
    runRopInSandbox
      .mockResolvedValueOnce({
        ok: true,
        elapsedMs: 1,
        displayText: '2 scenarios',
        scenarios: [{ label: 'HardDeny', input: { N: 0 } }, { label: 'BranchErr', input: { N: 1 } }],
      })
      .mockResolvedValueOnce({
        ok: true,
        elapsedMs: 1,
        caseName: 'Denied',
        displayText: 'Error Denied',
        trace: {
          track: 'Error',
          stages: [
            { stageId: dagPlan.stages[0].stageId, status: 'ok', armIndex: 1 },
            { stageId: dagPlan.stages[1].stageId, status: 'ok', armIndex: 0, routedCase: 'HardDeny' },
            { stageId: dagPlan.stages[2].stageId, status: 'bypassed' },
            { stageId: dagPlan.stages[3].stageId, status: 'bypassed' },
            { stageId: dagPlan.stages[4].stageId, status: 'bypassed' },
          ],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        elapsedMs: 1,
        caseName: 'Denied',
        displayText: 'Error Denied',
        trace: {
          track: 'Error',
          stages: [
            { stageId: dagPlan.stages[0].stageId, status: 'ok', armIndex: 1 },
            { stageId: dagPlan.stages[1].stageId, status: 'ok', armIndex: 1, routedCase: 'Fast' },
            { stageId: dagPlan.stages[2].stageId, status: 'error', armIndex: 0 },
            { stageId: dagPlan.stages[3].stageId, status: 'bypassed' },
            { stageId: dagPlan.stages[4].stageId, status: 'bypassed' },
          ],
        },
      });

    const { container } = render(
      <LiveRopPanel
        artifact={{ ...dagPlan, emittedJs: '' }}
        executable={true}
        definitions={dagDefs}
        status={<span>Checked</span>}
        onThreshold={() => {}}
        onSource={() => {}}
        onDownload={() => {}}
        onFallback={() => {}}
      />,
    );

    expect(await screen.findByText('HardDeny · direct')).toBeTruthy();
    // The direct Error channel has no statically known case. The completed trace supplies Denied.
    expect(container.querySelector('.rop-outcomes [data-rop-port="Ok-1"]')).toBeTruthy();
    expect(container.querySelector('.rop-errors [data-rop-port="Error-0"]')).toBeTruthy();
    expect(container.querySelector('.rop-errors .rop-outcome.is-active')).toBeTruthy();
    expect(container.querySelector('.rop-outcomes .rop-outcome.is-active')).toBeNull();
    expect(container.querySelectorAll('.rop-wire[data-bypass].is-active')).toHaveLength(1);
    expect(container.querySelector('.rop-wire[data-bypass].is-active')?.getAttribute('data-wire-to')).toBe('Error-0');

    // Clicking BranchErr runs branch-local stage 2 (col 2, maxCol 3) and must NOT say "bypasses 1 stage"
    fireEvent.click(screen.getByRole('button', { name: 'BranchErr' }));
    await screen.findAllByText('Error Denied');
    expect(container.querySelector('.rop-wire[data-bypass].is-active .rop-wire-label')?.textContent).toBe('Error');
    expect(screen.queryByText(/Error · bypasses/)).toBeNull();

    // Look inside opens across columns 0..3
    for (const fnName of ['validate', 'route', 'fastCheck', 'deepPrep', 'deepFinish']) {
      fireEvent.click(screen.getByRole('button', { name: `Inspect ${fnName} match cases` }));
      expect(await screen.findByRole('region', { name: `Inspect ${fnName} match cases` })).toBeTruthy();
    }
  });
});

describe('ropDisplay formatting helpers', () => {
  it('splits F# match arms into pattern + exact guard and renders bare wildcard as Otherwise', () => {
    const guarded: MatchArm = {
      pattern: '(Direct | Retail)',
      guard: 'order.DiscountPct |> hasDiscountAbove 0.12m',
      guardPipe: {
        input: { text: 'order.DiscountPct', range },
        negated: false,
        predicate: {
          callee: { text: 'hasDiscountAbove', range },
          arguments: [{ text: '0.12m', range }],
        },
      },
      body: 'NeedsReview',
      range,
    };
    expect(armParts(guarded)).toEqual({ primary: 'Direct | Retail', guard: 'hasDiscountAbove 0.12m' });

    const wildcardGuarded: MatchArm = {
      pattern: '_',
      guardPipe: {
        input: { text: 'order.DiscountPct', range },
        negated: false,
        predicate: { callee: { text: 'hasNegativeDiscount', range }, arguments: [] },
      },
      body: 'Rejected',
      range,
    };
    expect(armParts(wildcardGuarded)).toEqual({ primary: 'hasNegativeDiscount' });

    const fallback: MatchArm = { pattern: '_', body: 'Ready', range };
    expect(armParts(fallback)).toEqual({ primary: 'Otherwise' });
  });

  it('formats union payloads without quotes/outer parens while keeping commas inside strings intact', () => {
    expect(formatOutcomeDetail('AutoApproved (220.03)', 'AutoApproved')).toBe('220.03');
    expect(formatOutcomeDetail('NeedsReview (0.14, "Exceeds 12% channel policy threshold")', 'NeedsReview'))
      .toBe('0.14 · Exceeds 12% channel policy threshold');
    expect(formatOutcomeDetail('InvalidOrder ("Qty must be 1, 2, or more")', 'InvalidOrder'))
      .toBe('Qty must be 1, 2, or more');
    expect(formatOutcomeDetail('Ready', 'Ready')).toBe('');
  });
});
