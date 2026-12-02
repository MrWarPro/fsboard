import { describe, expect, it } from 'vitest';
import { cleanDiagnosticHelp, parseSignatureContract } from '../src/components/diagnosticDisplay';

describe('cleanDiagnosticHelp', () => {
  it('strips trailing empty compiler internal error suffix while keeping actionable text', () => {
    const raw = 'Review.fs:5 · F# reports incomplete pattern matching. Original compiler message: internal error:';
    expect(cleanDiagnosticHelp(raw)).toBe('Review.fs:5 · F# reports incomplete pattern matching.');
  });

  it('retains compiler details when meaningful detail follows internal error', () => {
    const raw = 'Pattern rule issue. Original compiler message: internal error: case B unused';
    expect(cleanDiagnosticHelp(raw)).toBe(raw);
  });
});

describe('parseSignatureContract', () => {
  it('splits curried F# function signatures into explicit named Input Chips and an Output Badge', () => {
    const parsed = parseSignatureContract('val discount : tier: Tier -> amount: decimal -> decimal');
    expect(parsed).toEqual({
      kind: 'function',
      params: [
        { name: 'tier', type: 'Tier' },
        { name: 'amount', type: 'decimal' },
      ],
      returnType: 'decimal',
      raw: 'val discount : tier: Tier -> amount: decimal -> decimal',
    });
  });

  it('handles parenthesized point-free composed functions and generic Result types', () => {
    const composed = parseSignatureContract('val quoteOrder : (Domain.Order -> string)');
    expect(composed.kind).toBe('function');
    expect(composed.params).toEqual([{ type: 'Domain.Order' }]);
    expect(composed.returnType).toBe('string');

    const railway = parseSignatureContract('val checkProduct : order: Domain.Order -> Result<Domain.Order,Domain.OrderError>');
    expect(railway.kind).toBe('function');
    expect(railway.params).toEqual([{ name: 'order', type: 'Domain.Order' }]);
    expect(railway.returnType).toBe('Result<Domain.Order,Domain.OrderError>');
  });

  it('handles higher-order function arguments and active pattern declarations without breaking on inner arrows or pipes', () => {
    const hof = parseSignatureContract("val map : mapping: ('T -> 'U) -> value: 'T option -> 'U option");
    expect(hof.kind).toBe('function');
    expect(hof.params).toEqual([
      { name: 'mapping', type: "('T -> 'U)" },
      { name: 'value', type: "'T option" },
    ]);
    expect(hof.returnType).toBe("'U option");

    const ap = parseSignatureContract('val (|HighValue|Routine|) : amount: decimal -> Choice<unit,unit>');
    expect(ap.kind).toBe('function');
    expect(ap.params).toEqual([{ name: 'amount', type: 'decimal' }]);
    expect(ap.returnType).toBe('Choice<unit,unit>');
  });

  it('distinguishes value bindings and type declarations', () => {
    expect(parseSignatureContract('val rates : Domain.Rates')).toEqual({
      kind: 'value',
      params: [],
      returnType: 'Domain.Rates',
      raw: 'val rates : Domain.Rates',
    });
    expect(parseSignatureContract('type Tier = | Guest | Member').kind).toBe('type');
    for (const raw of [
      'val ``quote: amount -> price`` : decimal -> decimal',
      "val inline render : value: ^T -> string when ^T : (member Render : unit -> string)",
      'val broken : Result<int] -> string',
      'val broken : int -> -> string',
      'member Format : int -> string',
    ]) {
      expect(parseSignatureContract(raw)).toEqual({ kind: 'raw', params: [], raw });
    }
  });
});
