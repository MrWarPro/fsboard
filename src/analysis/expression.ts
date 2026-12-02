import type { ExpressionView } from './types';

/** A local binding precedes the expression that determines the function's result. */
export function terminalExpression(view: ExpressionView | undefined): ExpressionView | undefined {
  return view?.binding ? terminalExpression(view.binding.continuation) : view;
}
