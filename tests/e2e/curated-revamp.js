async seed => {
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const context = seed.context();
  const base = process.env.FSBOARD_URL || 'http://127.0.0.1:5222/';
  const artifacts = 'output/playwright/contextual-views/';
  const errors = [];
  const watch = target => {
    target.on('pageerror', error => errors.push(error.message));
    target.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  };
  context.on('page', watch);
  const unexpectedRequests = [];
  context.on('request', request => {
    if (new URL(request.url()).origin !== new URL(base).origin) unexpectedRequests.push(request.url());
  });
  const curated = await context.newPage();
  await curated.setViewportSize({ width: 1440, height: 900 });
  await curated.addInitScript(() => {
    window.testModelTools = Object.create(null);
    Object.defineProperty(navigator, 'modelContext', { value: {
      registerTool(tool) { window.testModelTools[tool.name] = tool; },
      unregisterTool(name) { delete window.testModelTools[name]; },
    }, configurable: true });
  });
  await curated.goto(base + '?example=review');
  const choose = curated.getByLabel('Choose example');
  assert(await choose.locator('option:not([disabled])').count() === 5, 'Five curated ROP examples in the menu');
  const curatedLive = curated.getByRole('region', { name: 'Run checked F# policy' });
  await curatedLive.waitFor({ timeout: 120_000 });
  const expectOutcome = (value, timeout = 30_000) => curated.waitForFunction(
    expected => document.querySelector('[data-testid=rop-outcome]')?.textContent === expected, value, { timeout });
  const checkScenario = async (label, outcome, stages) => {
    const button = curatedLive.getByRole('button', { name: label, exact: true });
    await button.click();
    await expectOutcome(outcome);
    await curated.waitForFunction(expected => [...document.querySelectorAll('.rop-card[data-stage-status]')]
      .map(card => card.dataset.stageStatus).join(',') === expected, stages);
    assert(await button.getAttribute('aria-pressed') === 'true', label + ' is selected');
  };
  await expectOutcome('Ready', 120_000);
  assert(await curatedLive.getByRole('spinbutton').count() === 0, 'Review has no Promo threshold control');
  await checkScenario('Clear · 12.01%', 'FinanceReview', 'ok');
  assert(await curatedLive.locator('.rop-arms [aria-current=step]').innerText() === 'Clear\nexceedsDiscountLimit 0.12m',
    'Review highlights the exact source branch');
  await curated.getByRole('button', { name: 'Dark theme' }).click();
  await curated.screenshot({ path: artifacts + 'review-dark-1440.png' });
  await checkScenario('Blocked · 12.01%', 'Hold', 'ok');
  const request = async input => curated.evaluate(async raw => {
    const projection = await window.testModelTools.get_projection.execute();
    const reply = await window.testModelTools.run_scenario.execute({ input: raw });
    return { stages: JSON.parse(projection.content[0].text).live.stages.length, result: JSON.parse(reply.content[0].text) };
  }, input);
  const reviewMcp = await request({ Credit: 'Clear', Discount: '0.1201' });
  assert(reviewMcp.stages === 1 && reviewMcp.result.trace.stages[0].armIndex === 1, 'WebMCP runs the single-stage DU policy');

  // Remove the final Clear branch in Review.fs -> keeps ROP Switchboard visible & shows FS0025 inline badge
  const source = curated.getByRole('textbox', { name: 'F# source Review.fs' });
  const originalReview = await source.inputValue();
  await source.fill(originalReview.replace('        | Clear -> Ready\n', ''));
  await curatedLive.locator('.rop-stage-diag', { hasText: 'FS0025' }).waitFor({ timeout: 60_000 });
  assert(await curatedLive.locator('.rop-stale-banner').count() === 1, 'Stale banner preserves ROP Switchboard on FS0025');
  await curatedLive.getByRole('button', { name: 'Reset example' }).click();
  await expectOutcome('Ready', 60_000);

  await choose.selectOption('validation');
  await expectOutcome('Accepted ("Paper", 2)');
  assert(await curatedLive.getByRole('spinbutton').count() === 0, 'Railway has no Promo threshold control');
  await checkScenario('Missing product and quantity', 'MissingProduct', 'error,bypassed,bypassed');
  assert(await curatedLive.locator('.rop-wire[data-bypass].is-active').count() === 1, 'Only Stage 1 exit lights on first error');
  await curated.getByRole('button', { name: 'Hide source' }).click();
  await curated.screenshot({ path: artifacts + 'validation-stage-1-dark-1440.png' });
  await checkScenario('Quantity · 0', 'InvalidQuantity', 'ok,error,bypassed');
  const mcpValidation = await request({ Product: 'Paper', Quantity: 0 });
  assert(mcpValidation.stages === 3 && mcpValidation.result.trace.stages.map(stage => stage.status).join(',') === 'ok,error,bypassed',
    'WebMCP runs the same three-stage railway');
  await curated.getByRole('button', { name: 'Light theme' }).click();
  await curated.waitForTimeout(220);
  await curated.screenshot({ path: artifacts + 'validation-stage-2-light-1440.png' });
  await checkScenario('Quantity · 500', 'Accepted ("Paper", 500)', 'ok,ok,ok');
  await curated.setViewportSize({ width: 1280, height: 800 });
  await curated.screenshot({ path: artifacts + 'validation-accepted-light-1280.png' });

  await curated.setViewportSize({ width: 1440, height: 900 });
  await curated.getByRole('button', { name: 'Dark theme' }).click();
  await choose.selectOption('saas-plan-change');
  await expectOutcome('ImmediateUpgradeCharged (75)', 60_000);
  await checkScenario('Upgrade at the $75 card limit', 'ImmediateUpgradeCharged (75)', 'ok,ok,bypassed,bypassed');
  await checkScenario('Schedule downgrade at the Starter seat cap', 'DowngradeScheduled (25)', 'ok,bypassed,ok,bypassed');
  await checkScenario('Annual cancellation with one day remaining', 'AnnualEarlyTerminationFee (0.82)', 'ok,bypassed,bypassed,ok');
  await checkScenario('Invalid seat count takes precedence', 'RejectedChange ("Active seats must be between 1 and 500")', 'ok,bypassed,bypassed,bypassed');
  assert(await curatedLive.locator('.rop-wire[data-bypass].is-active').count() === 1, 'Invalid route activates direct overpass wire');

  await choose.selectOption('pr-release-gate');
  await expectOutcome('AutoSquashMerge', 60_000);
  await checkScenario('Hotfix migration with ticket and DBA sign-off merges during freeze', 'FastTrackMerge', 'ok,ok,bypassed,bypassed');
  await checkScenario('401-line migration qualifies for staged merge with two approvals and DBA sign-off', 'StagedMigrationMerge', 'ok,bypassed,ok,bypassed');
  await checkScenario('Freeze blocks a non-hotfix migration before review', 'BlockedByFreeze ("Release freeze active: only hotfixes may merge")', 'ok,bypassed,bypassed,bypassed');
  assert(await curatedLive.locator('.rop-wire[data-bypass].is-active').count() === 1, 'Frozen route activates direct overpass wire');
  await checkScenario('Failing CI blocks a hotfix during freeze', 'RejectedPr ("CI checks must pass before merge triage")', 'ok,bypassed,bypassed,bypassed');
  assert(await curatedLive.locator('.rop-wire[data-bypass].is-active').count() === 1, 'Invalid route activates direct overpass wire');

  await curated.close();
  assert(errors.length === 0, errors.join('\n'));
  assert(unexpectedRequests.length === 0, 'Unexpected network requests: ' + unexpectedRequests.join(','));
  return { status: 'passed', review: reviewMcp, validation: mcpValidation,
    externalRequests: unexpectedRequests.length, errors };
}
