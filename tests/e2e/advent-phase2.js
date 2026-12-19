async seed => {
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const context = seed.context();
  const base = process.env.FSBOARD_URL || 'http://127.0.0.1:5222/';
  const artifacts = 'output/playwright/contextual-views/';
  const page = await context.newPage();
  const errors = [];
  const watch = target => {
    target.on('pageerror', error => errors.push(error.message));
    target.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  };
  watch(page);
  context.on('page', watch);
  const unexpectedRequests = [];
  context.on('request', request => {
    if (new URL(request.url()).origin !== new URL(base).origin) unexpectedRequests.push(request.url());
  });
  await page.addInitScript(() => {
    window.testModelTools = Object.create(null);
    Object.defineProperty(navigator, 'modelContext', {
      value: {
        registerTool(tool) { window.testModelTools[tool.name] = tool; },
        unregisterTool(name) { delete window.testModelTools[name]; },
      },
      configurable: true,
    });
  });
  // Vite serves the worker as TypeScript in dev and a hashed JS asset in preview.
  const isSandbox = worker => /\/sandbox-worker(?:\.ts|-[\w-]+\.js)$/.test(new URL(worker.url()).pathname);
  const sandboxWorkers = [];
  page.on('worker', worker => {
    if (isSandbox(worker)) sandboxWorkers.push(worker.url());
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  const live = page.getByRole('region', { name: 'Run checked F# policy' });
  const output = live.getByTestId('rop-outcome');
  await live.getByRole('button', { name: '11.99% discount', exact: true }).waitFor({ timeout: 120_000 });
  assert(await page.getByRole('group', { name: 'Workbench mode' }).count() === 0, 'Workspace header has no mode tabs');
  assert(await live.getByRole('button', { name: 'Inspect validateOrder match cases' }).count() === 1, 'Stage 1 exposes per-node Micro Inspect');
  assert(await live.getByRole('button', { name: 'Inspect evaluatePromoPolicy match cases' }).count() === 1, 'Stage 2 exposes per-node Micro Inspect');
  const primary = live.locator('.rop-sample-list');
  const dialog = live.getByRole('dialog', { name: 'Run another scenario' });
  const more = live.getByRole('button', { name: '11 more…' });
  await page.waitForFunction(() => document.querySelector('[data-testid=rop-outcome]')?.textContent === 'AutoApproved (220.03)');
  assert(await primary.getByRole('button').count() === 6, 'Six featured F# scenarios');
  assert(await page.locator('.rop-card .board-annotation.is-why').count() === 2, 'Two source-authored Why notes');
  assert(await page.getByRole('button', { name: 'Fit graph' }).count() === 0, 'Live workspace hides static controls');
  assert(await live.locator('.rop-outcome').count() === 4, 'Four outcomes projected from the F# union cases');
  await more.press('Enter');
  assert(await dialog.locator('.rop-sample').count() === 11, 'All remaining F# scenarios');
  await dialog.getByRole('button', { name: 'F# scenarios' }).press('Escape');
  assert(await more.getAttribute('aria-expanded') === 'false', 'Escape closes the scenario menu');
  const cases = [
    ['Normal Order (8%)', 'AutoApproved (230)'],
    ['Partner · 15% discount', 'AutoApproved (510)'],
    ['Invalid Qty (0)', 'InvalidOrder ("Order quantity must be deliverable (1–500)")'],
    ['11.99% discount', 'AutoApproved (220.03)'],
    ['12% discount', 'AutoApproved (220)'],
    ['12.01% discount', 'NeedsReview (0.1201, "Exceeds 12% channel policy threshold")'],
    ['14% discount', 'NeedsReview (0.14, "Exceeds 12% channel policy threshold")'],
    ['15.01% discount', 'NeedsReview (0.1501, "Exceeds 12% channel policy threshold")'],
    ['14% discount, Qty 0', 'InvalidOrder ("Order quantity must be deliverable (1–500)")'],
    ['Partner · 14% discount', 'AutoApproved (215)'],
    ['Partner · 15.01% discount', 'NeedsReview (0.1501, "Exceeds 15% channel policy threshold")'],
    ['Retail · $100 discount cap', 'AutoApproved (900)'],
    ['Web · Qty 500', 'AutoApproved (225)'],
    ['Direct · Qty 501', 'InvalidOrder ("Order quantity must be deliverable (1–500)")'],
    ['Unknown channel', 'InvalidOrder ("Unknown sales channel")'],
    ['Zero order total', 'InvalidOrder ("Order total must be positive")'],
    ['Negative discount', 'Rejected ("Negative discount")'],
  ];
  const rows = [];
  for (const [label, expected] of cases) {
    const primaryButton = primary.getByRole('button', { name: label, exact: true });
    if (await primaryButton.count()) await primaryButton.click();
    else {
      await more.click();
      await dialog.getByRole('button', { name: label, exact: true }).click();
    }
    await page.waitForFunction(value => document.querySelector('[data-testid=rop-outcome]')?.textContent === value, expected);
    const trace = await live.getByLabel('Scenario trace').innerText();
    assert(expected.startsWith('InvalidOrder') ? trace.includes('Error at Stage 1') : !trace.includes('Error at Stage 1'), `Wrong trace for ${label}`);
    assert((await live.getByLabel('Input used for this run').innerText()).includes('Qty'), 'Source input includes Qty');
    rows.push({ label, result: await output.innerText(), track: expected.startsWith('InvalidOrder') ? 'Error · bypassed' : 'Ok · evaluated' });
    const bypassed = expected.startsWith('InvalidOrder');
    assert(await live.locator('.rop-wire[data-bypass].is-active').count() === Number(bypassed), 'Error rail matches execution');
    assert(await live.locator('.rop-policy.is-bypassed').count() === Number(bypassed), 'Policy dims on bypass');
    assert(await live.locator('.rop-arms [aria-current=step]').count() === Number(!bypassed), 'Only the executed arm is highlighted');
    if (['12% discount', '12.01% discount', '14% discount', '14% discount, Qty 0'].includes(label)) {
      await page.screenshot({ path: artifacts + label.replace(/[^\w]+/g, '-') + '.png' });
    }
  }

  assert((await live.locator('.rop-outcomes strong').allTextContents()).join(',') === 'Rejected,NeedsReview,AutoApproved',
    'Outcome order follows first resolved arm to avoid crossed wires');
  assert(await live.locator('.rop-wire-label').getByText('ValidatedOrder', { exact: true }).count() === 1,
    'The success rail labels the intermediate type');

  const source = page.getByRole('textbox', { name: 'F# source Promo.fs' });
  await live.getByRole('button', { name: 'validateOrder', exact: true }).click();
  assert((await source.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))).includes('let validateOrder'), 'Stage opens source');
  await more.click();
  await dialog.getByRole('button', { name: 'Custom JSON' }).click();
  await dialog.getByRole('textbox', { name: 'Sample input JSON' }).fill('{ "Channel": "Direct", "DiscountPct": "0.14", "OrderTotal": "250", "Qty": 0 }');
  await dialog.getByRole('button', { name: 'Run input' }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid=rop-outcome]')?.textContent.startsWith('InvalidOrder'));
  await more.click();
  await dialog.getByRole('button', { name: 'F# scenarios' }).click();
  await page.screenshot({ path: artifacts + 'error-and-scenarios.png' });
  await dialog.getByRole('button', { name: 'Close scenarios' }).click();

  await live.getByRole('button', { name: '14% discount', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid=rop-outcome]')?.textContent.includes('NeedsReview'));
  await live.getByRole('spinbutton', { name: 'Direct / Retail limit (%)' }).fill('15');
  await live.getByRole('button', { name: 'Apply', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid=rop-outcome]')?.textContent === 'AutoApproved (215)');
  assert(await live.getByRole('button', { name: '14% discount', exact: true }).getAttribute('aria-pressed') === 'true', 'Threshold edit reruns the same input');
  const code = await source.inputValue();
  assert(code.includes('(Direct | Retail) when (order.DiscountPct |> hasDiscountAbove 0.15m)'), 'Editor and live run use updated F#');
  const download = page.waitForEvent('download');
  await live.getByRole('button', { name: 'Download .fs', exact: true }).click();
  await (await download).saveAs(artifacts + 'Promo15.fs');
  await page.getByRole('button', { name: 'Light theme' }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(250);
  const promo1280 = await page.evaluate(() => {
    const scroll = document.querySelector('.rop-scroll').getBoundingClientRect();
    const outcomes = document.querySelector('.rop-outcomes').getBoundingClientRect();
    const pill = document.querySelector('.rop-wire-label').getBoundingClientRect();
    const stage1 = document.querySelector('.rop-gate').getBoundingClientRect();
    const stage2 = document.querySelector('.rop-policy').getBoundingClientRect();
    return {
      outcomesFit: outcomes.right <= scroll.right + 1,
      pillLeftGap: Math.round(pill.left - stage1.right),
      pillRightGap: Math.round(stage2.left - pill.right),
      stage2Width: Math.round(stage2.width),
    };
  });
  assert(promo1280.outcomesFit && promo1280.pillLeftGap >= 7 && promo1280.pillRightGap >= 7 && promo1280.stage2Width >= 172,
    '1280px promo layout keeps Outcomes visible and pill spaced: ' + JSON.stringify(promo1280));
  await page.screenshot({ path: artifacts + 'promo-light-1280.png' });

  await primary.getByRole('button', { name: '14% discount, Qty 0', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid=rop-outcome]')?.textContent?.startsWith('InvalidOrder'));
  await live.getByRole('button', { name: 'Inspect validateOrder match cases' }).click();
  const microValidate = live.getByRole('region', { name: 'Inspect validateOrder match cases' });
  await microValidate.waitFor();
  assert(await microValidate.locator('[data-micro-case]').count() === 4, 'Micro Inspect shows all 4 F# cases of validateOrder');
  assert(await microValidate.locator('[data-micro-case="1"][data-micro-active="true"]').count() === 1, 'Micro Inspect highlights exact failing check case 02');
  assert(await microValidate.locator('.rop-micro-wires path').count() === 8, 'Micro Inspect draws Left -> Right wires for all 4 cases');
  await page.screenshot({ path: artifacts + 'micro-validate-qty0-light-1280.png' });
  await primary.getByRole('button', { name: '12% discount', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid=rop-outcome]')?.textContent === 'AutoApproved (220)');
  assert(await microValidate.locator('[data-micro-case="3"][data-micro-active="true"]').count() === 1, 'Micro Inspect updates live to case 04 on valid scenario');
  await live.getByRole('button', { name: 'Inspect evaluatePromoPolicy match cases' }).click();
  const microEval = live.getByRole('region', { name: 'Inspect evaluatePromoPolicy match cases' });
  await microEval.waitFor();
  assert(await microEval.locator('[data-micro-case]').count() === 4, 'Micro Inspect shows all 4 F# cases of evaluatePromoPolicy');
  await microEval.getByRole('button', { name: 'Close stage inspector' }).click();

  // Cherry-picked features: Copy .fs, Export SVG, inline FS0025 warning while keeping prior ROP Switchboard, and Reset
  assert(await live.getByRole('button', { name: 'Copy .fs' }).count() === 1, 'Copy .fs available on ROP toolbar');
  assert(await live.getByRole('button', { name: 'Export SVG' }).count() === 1, 'Export SVG available on ROP toolbar');
  const editedFs0025 = code.replace('| Direct | Retail | Partner ->', '| Direct | Retail ->');
  assert(editedFs0025 !== code, 'Should locate catch-all Partner branch to test FS0025');
  await source.fill(editedFs0025);
  await live.getByText('Prior board shown', { exact: true }).waitFor({ timeout: 60_000 });
  assert(await live.count() === 1, 'Syntax/compiler warning keeps the prior ROP Switchboard visible');
  const stageDiag = live.locator('.rop-stage-diag', { hasText: 'FS0025' });
  await stageDiag.waitFor();
  assert(await stageDiag.count() === 1, 'Inline FS0025 diagnostic badge renders directly on the affected stage card');
  assert(await live.getByRole('button', { name: 'Reset example' }).count() === 1, 'Reset button appears when dirty');
  await source.fill(code);
  await page.waitForFunction(() => !document.querySelector('.rop-stale-banner') && document.querySelector('[data-testid=rop-outcome]')?.textContent?.includes('AutoApproved'));

  await live.getByRole('button', { name: '12% discount', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid=rop-outcome]')?.textContent === 'AutoApproved (220)');

  const toolResults = await page.evaluate(async () => {
    const tools = window.testModelTools;
    const spec = await tools.get_contract_spec.execute();
    const projection = await tools.get_projection.execute();
    const scenario = await tools.run_scenario.execute({ input: { Channel: 'Direct', DiscountPct: '0.14', OrderTotal: '250', Qty: 3 } });
    const dirty = await tools.load_files.execute({ files: [{ name: 'Anything.fs', content: 'module Anything' }] });
    return { names: Object.keys(tools).sort(), spec: spec.content[0].text,
      projection: JSON.parse(projection.content[0].text), scenario: JSON.parse(scenario.content[0].text), dirty: dirty.isError };
  });
  assert(toolResults.names.join(',') === 'get_contract_spec,get_projection,load_files,run_scenario', 'All four feature-detected WebMCP tools registered');
  assert(toolResults.spec.includes('ROP-CONTRACT-v1') && toolResults.spec.includes('/// @board samples') && !JSON.stringify(toolResults.projection).includes('emittedJs'), 'Spec and safe projection');
  assert(toolResults.projection.contract === 'ROP-CONTRACT-v1' && toolResults.projection.valid === true && toolResults.projection.violations.length === 0, 'WebMCP projection enforces ROP-CONTRACT-v1');
  assert(toolResults.scenario.displayText === 'AutoApproved (215)' && toolResults.dirty, 'WebMCP used updated artifact and protected dirty edits');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('tab', { name: /^Board/ }).click();
  const thresholdBounds = await live.getByRole('spinbutton', { name: 'Direct / Retail limit (%)' }).boundingBox();
  assert(thresholdBounds.x >= 0 && thresholdBounds.x + thresholdBounds.width <= 390, 'Threshold reachable on mobile');
  assert(await page.evaluate(() => {
    const scroll = document.querySelector('.rop-scroll');
    return document.documentElement.scrollWidth <= innerWidth && scroll.scrollWidth > scroll.clientWidth && scroll.clientHeight >= 300;
  }), 'Board scrolls inside its pane on mobile');
  const mobileTraceFits = await live.evaluate(el => {
    const values = el.querySelector('.live-rop-values');
    const trace = el.querySelector('.live-rop-trace');
    if (!values || !trace) return false;
    const fields = Array.from(values.querySelectorAll('dd'));
    return fields.length === 4 && values.scrollWidth <= values.clientWidth + 1
      && trace.scrollWidth <= trace.clientWidth + 1
      && fields.every(field => field.getBoundingClientRect().right <= values.getBoundingClientRect().right + 1);
  });
  assert(mobileTraceFits, 'Mobile trace exposes all input fields without clipping');
  await page.screenshot({ path: artifacts + 'mobile-390.png' });

  await page.getByRole('button', { name: 'Share domain' }).click();
  const url = await page.getByRole('textbox', { name: 'Snapshot link' }).inputValue();
  const shared = await context.newPage();
  const readerSandbox = [];
  shared.on('worker', worker => {
    if (isSandbox(worker)) readerSandbox.push(worker.url());
  });
  await shared.goto(url);
  await shared.getByRole('button', { name: 'Trust & run scenarios' }).waitFor({ timeout: 120_000 });
  assert(await shared.getByRole('region', { name: 'Read-only F# policy' }).count() === 1, 'ROP snapshot opens as a read-only switchboard');
  assert(await shared.getByRole('region', { name: 'Run checked F# policy' }).count() === 0, 'Source-only snapshot is static');
  assert(await shared.getByRole('button', { name: 'Run scenarios', exact: true }).count() === 0, 'Reader has no untrusted Run scenarios action');
  assert(await shared.locator('#source-panel').count() === 0, 'Reader hides the source by default');
  assert(await shared.locator('[data-testid=rop-outcome]').textContent() === 'Not run · read-only', 'Reader shows that nothing ran');
  await shared.screenshot({ path: artifacts + 'reader.png' });
  await shared.getByRole('button', { name: 'Make a local copy' }).click();
  await shared.getByRole('region', { name: 'F# policy awaiting trust' }).waitFor({ timeout: 60_000 });
  assert(await shared.locator('#source-panel').count() === 1, 'Local copy opens the F# source alongside the ROP switchboard');
  assert(readerSandbox.length === 0, 'Making a local copy preserves the execution trust gate');
  await shared.close();

  const trusted = await context.newPage();
  const trustedSandbox = [];
  trusted.on('worker', worker => {
    if (isSandbox(worker)) trustedSandbox.push(worker.url());
  });
  await trusted.goto(url);
  await trusted.getByRole('button', { name: 'Trust & run scenarios' }).click({ timeout: 120_000 });
  await trusted.getByRole('region', { name: 'Run checked F# policy' }).waitFor({ timeout: 120_000 });
  await trusted.waitForFunction(() => /^(AutoApproved|NeedsReview|Rejected)/.test(document.querySelector('[data-testid=rop-outcome]')?.textContent ?? ''),
    null, { timeout: 60_000 });
  assert(trustedSandbox.length > 0, 'Trusting a shared link starts the local sandbox');
  assert(await trusted.locator('#source-panel').count() === 0, 'Trusted reader keeps the source hidden');
  assert(await trusted.getByRole('spinbutton').count() === 0, 'Trusted reader cannot edit the threshold');
  await trusted.screenshot({ path: artifacts + 'reader-trusted.png' });
  // Same-tab #board= replacement must reset trust to read-only before running the new snapshot
  const altHash = '#board=' + Buffer.from(JSON.stringify({
    version: 1, title: 'Replacement snapshot', question: 'Q?', notes: 'N', entryPoint: '',
    files: [{ name: 'Alt.fs', content: 'module Alt\ntype Input = { X: int }\ntype Decision = OkCase | AltCase\nlet decide (i: Input) : Decision =\n    match i.X with\n    | 1 -> OkCase\n    | _ -> AltCase\n/// @board samples\nlet samples : (string * Input) list = [ "A", { X = 1 } ]' }],
  })).toString('base64url');
  await trusted.evaluate(nextHash => { window.location.hash = nextHash; }, altHash);
  await trusted.getByRole('button', { name: 'Trust & run scenarios' }).waitFor({ timeout: 60_000 });
  assert(await trusted.getByRole('region', { name: 'Read-only F# policy' }).count() === 1, 'Same-tab snapshot replacement resets reader trust');
  await trusted.close();

  const loadedPage = await context.newPage();
  await loadedPage.setViewportSize({ width: 390, height: 844 });
  await loadedPage.addInitScript(() => {
    window.testModelTools = Object.create(null);
    Object.defineProperty(navigator, 'modelContext', { value: {
      registerTool(tool) { window.testModelTools[tool.name] = tool; },
      unregisterTool(name) { delete window.testModelTools[name]; },
    }, configurable: true });
  });
  await loadedPage.goto(base, { waitUntil: 'domcontentloaded' });
  await loadedPage.waitForFunction(() => !!window.testModelTools?.load_files);
  const loaded = await loadedPage.evaluate(async () => window.testModelTools.load_files.execute({ files: [
    { name: 'One.fs', content: 'module One\nlet value = 1' },
    { name: 'Two.fs', content: 'module Two\nlet another = One.value + 1' },
  ] }));
  assert(!loaded.isError, 'WebMCP loads explicitly provided files');
  await loadedPage.getByText('Static Read View', { exact: true }).waitFor({ timeout: 60_000 });
  const multiProjection = await loadedPage.evaluate(async () => JSON.parse((await window.testModelTools.get_projection.execute()).content[0].text));
  assert(multiProjection.valid === false && multiProjection.violations.some(v => v.rule === 'ROP-01'), 'WebMCP reports ROP-01 violation on multi-file workspace');
  assert(await loadedPage.getByRole('tab', { name: /Source · 2/ }).count() === 1, 'Agent-loaded files use the same shell');
  await loadedPage.close();
  assert(errors.length === 0, errors.join('\n'));
  assert(unexpectedRequests.length === 0, 'Unexpected network requests: ' + unexpectedRequests.join(','));
  await page.close();
  return { status: 'passed', cases: rows, threshold: '14% NeedsReview → AutoApproved (215)', webMcp: toolResults.names, promo1280, mobileTraceFits, externalRequests: unexpectedRequests.length, errors };
}
