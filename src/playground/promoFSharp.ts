import source from './Promo.fs?raw';

function thresholdLabel(bps: number): string {
  return `${bps / 100}%`;
}

const directRetail = /(\| \(Direct \| Retail\) when \(order\.DiscountPct \|> hasDiscountAbove )(0\.\d+|0|1)m(\) ->\s*\n\s*NeedsReview \(order\.DiscountPct, "Exceeds )([\d.]+)%( channel policy threshold"\))/;

export function readPromoThreshold(code: string) {
  const match = directRetail.exec(code);
  if (!match) return;
  const labelBps = Math.round(Number(match[4]) * 100);
  return Math.round(Number(match[2]) * 10_000) === labelBps ? labelBps / 100 : undefined;
}

export function changePromoThreshold(code: string, bps: number) {
  return code.replace(directRetail, (_, prefix, _threshold, outcome, _label, suffix) =>
    `${prefix}${bps / 10_000}m${outcome}${thresholdLabel(bps)}${suffix}`);
}

/** The checked preset and F# download both read the same source file. */
export function generatePromoFSharp(directBps?: number) {
  const code = directBps === undefined ? source : changePromoThreshold(source, directBps);
  const lines = code.split('\n');
  const line = (fragment: string) => lines.findIndex(text => text.includes(fragment)) + 1;
  const lineRanges = {
    'src-order': { startLine: line('type OrderInput'), endLine: line('type SalesChannel') },
    'fn-quote': { startLine: line('let settleNetTotal'), endLine: line('if net < 0m') },
    'gate-valid': { startLine: line('let validateOrder'), endLine: line('| Some ch -> Ok') },
    'match-promo': { startLine: line('let evaluatePromoPolicy'), endLine: line('AutoApproved (settleNetTotal') },
    'sink-rejected': { startLine: line('| _ when (order.DiscountPct'), endLine: line('Rejected "Negative') },
    'sink-review': { startLine: line('| (Direct | Retail) when'), endLine: line('| Partner when') + 1 },
    'sink-approved': { startLine: line('| Direct | Retail | Partner ->'), endLine: line('AutoApproved (settleNetTotal') },
  };
  return { code, lineRanges };
}
