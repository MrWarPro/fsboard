import * as ArrayMod from '@fable-org/fable-standalone/dist/fable-library-js/Array.js';
import * as BigIntMod from '@fable-org/fable-standalone/dist/fable-library-js/BigInt.js';
import * as BooleanMod from '@fable-org/fable-standalone/dist/fable-library-js/Boolean.js';
import * as CharMod from '@fable-org/fable-standalone/dist/fable-library-js/Char.js';
import * as ChoiceMod from '@fable-org/fable-standalone/dist/fable-library-js/Choice.js';
import * as CollectionUtilMod from '@fable-org/fable-standalone/dist/fable-library-js/CollectionUtil.js';
import * as DecimalMod from '@fable-org/fable-standalone/dist/fable-library-js/Decimal.js';
import * as DoubleMod from '@fable-org/fable-standalone/dist/fable-library-js/Double.js';
import * as FSharpCollectionsMod from '@fable-org/fable-standalone/dist/fable-library-js/FSharp.Collections.js';
import * as FSharpCoreMod from '@fable-org/fable-standalone/dist/fable-library-js/FSharp.Core.js';
import * as Int32Mod from '@fable-org/fable-standalone/dist/fable-library-js/Int32.js';
import * as ListMod from '@fable-org/fable-standalone/dist/fable-library-js/List.js';
import * as LongMod from '@fable-org/fable-standalone/dist/fable-library-js/Long.js';
import * as MapMod from '@fable-org/fable-standalone/dist/fable-library-js/Map.js';
import * as MapUtilMod from '@fable-org/fable-standalone/dist/fable-library-js/MapUtil.js';
import * as NumericMod from '@fable-org/fable-standalone/dist/fable-library-js/Numeric.js';
import * as OptionMod from '@fable-org/fable-standalone/dist/fable-library-js/Option.js';
import * as RangeMod from '@fable-org/fable-standalone/dist/fable-library-js/Range.js';
import * as ReflectionMod from '@fable-org/fable-standalone/dist/fable-library-js/Reflection.js';
import * as ResultMod from '@fable-org/fable-standalone/dist/fable-library-js/Result.js';
import * as Seq2Mod from '@fable-org/fable-standalone/dist/fable-library-js/Seq2.js';
import * as SeqMod from '@fable-org/fable-standalone/dist/fable-library-js/Seq.js';
import * as SetMod from '@fable-org/fable-standalone/dist/fable-library-js/Set.js';
import * as StringMod from '@fable-org/fable-standalone/dist/fable-library-js/String.js';
import * as SystemMod from '@fable-org/fable-standalone/dist/fable-library-js/System.js';
import * as TypesMod from '@fable-org/fable-standalone/dist/fable-library-js/Types.js';
import * as UtilMod from '@fable-org/fable-standalone/dist/fable-library-js/Util.js';
import { LIVE_ENTRY, LIVE_INPUT_TYPE, LIVE_SAMPLES, stageExport, traceExport, type LiveRopStage } from './liveRop';
import type { SandboxExecutionResult } from './types';

const PURE_FABLE_LIBS: Record<string, Record<string, unknown>> = {
  'Array.js': ArrayMod,
  'BigInt.js': BigIntMod,
  'Boolean.js': BooleanMod,
  'Char.js': CharMod,
  'Choice.js': ChoiceMod,
  'CollectionUtil.js': CollectionUtilMod,
  'Decimal.js': DecimalMod,
  'Double.js': DoubleMod,
  'FSharp.Collections.js': FSharpCollectionsMod,
  'FSharp.Core.js': FSharpCoreMod,
  'Int32.js': Int32Mod,
  'List.js': ListMod,
  'Long.js': LongMod,
  'Map.js': MapMod,
  'MapUtil.js': MapUtilMod,
  'Numeric.js': NumericMod,
  'Option.js': OptionMod,
  'Range.js': RangeMod,
  'Reflection.js': ReflectionMod,
  'Result.js': ResultMod,
  'Seq.js': SeqMod,
  'Seq2.js': Seq2Mod,
  'Set.js': SetMod,
  'String.js': StringMod,
  'System.js': SystemMod,
  'Types.js': TypesMod,
  'Util.js': UtilMod,
};

function requireLib(path: string): Record<string, unknown> {
  const match = path.match(/^fable-library-js\/([A-Za-z0-9_.$-]+\.js)$/);
  if (!match) throw new Error(`Blocked non-pure import path: ${path}`);
  const lib = PURE_FABLE_LIBS[match[1]];
  if (!lib) throw new Error(`Module "${match[1]}" is outside the pure sandbox runtime whitelist.`);
  return lib;
}

type ModuleFactory = (requireAllowedLibrary: typeof requireLib) => Record<string, unknown>;

/** Rewrite Fable's generated imports and exports for the two sandbox hosts. */
export function sandboxFactorySource(emittedJs: string): string {
  const exportNames: string[] = [];
  let body = emittedJs.replace(
    /^\s*import\s+(\w+)\s*,\s*\{([^}]+)\}\s+from\s+["']([^"']+)["'];?\s*$/gm,
    (_, alias: string, specs: string, specPath: string) => {
      const mapped = specs.replace(/\s+as\s+/g, ': ');
      return `const ${alias} = __requireLib(${JSON.stringify(specPath)}).default;\nconst {${mapped}} = __requireLib(${JSON.stringify(specPath)});`;
    },
  );
  body = body.replace(
    /^\s*import\s+\{([^}]+)\}\s+from\s+["']([^"']+)["'];?\s*$/gm,
    (_, specs: string, specPath: string) => {
      const mapped = specs.replace(/\s+as\s+/g, ': ');
      return `const {${mapped}} = __requireLib(${JSON.stringify(specPath)});`;
    },
  );
  body = body.replace(
    /^\s*import\s+\*\s+as\s+(\w+)\s+from\s+["']([^"']+)["'];?\s*$/gm,
    (_, alias: string, specPath: string) =>
      `const ${alias} = __requireLib(${JSON.stringify(specPath)});`,
  );
  body = body.replace(
    /^\s*import\s+(\w+)\s+from\s+["']([^"']+)["'];?\s*$/gm,
    (_, alias: string, specPath: string) =>
      `const ${alias} = __requireLib(${JSON.stringify(specPath)}).default;`,
  );
  if (/^\s*import\s+/m.test(body)) {
    throw new Error('Unsupported import declaration in generated sandbox module.');
  }
  body = body.replace(/^\s*export\s+(class|function|const|let)\s+([A-Za-z0-9_$]+)/gm, (_, kw: string, name: string) => {
    exportNames.push(name);
    return `${kw} ${name}`;
  });
  if (/^\s*export\s+/m.test(body)) {
    throw new Error('Unsupported export declaration in generated sandbox module.');
  }

  const returnObj = `{ ${[...new Set(exportNames)].join(', ')} }`;
  return `function (__requireLib) {
    "use strict";
    const fetch = undefined, XMLHttpRequest = undefined, WebSocket = undefined, importScripts = undefined, localStorage = undefined, sessionStorage = undefined, window = undefined, document = undefined;
    ${body}
    return ${returnObj};
  }`;
}

function prepareSandboxedModule(emittedJs: string, factory?: ModuleFactory): Record<string, unknown> {
  const compile = factory ?? new Function(`return (${sandboxFactorySource(emittedJs)});`)() as ModuleFactory;
  return compile(requireLib);
}

interface FableDecimal {
  e: number;
  toFixed(): string;
}

function isDecimalInstance(value: unknown): value is FableDecimal {
  return value instanceof (DecimalMod.default as new () => FableDecimal);
}

function toFableDecimal(value: unknown): unknown {
  const parse = DecimalMod.parse as ((s: string) => unknown) | undefined;
  const zero = DecimalMod.get_Zero as (() => unknown) | undefined;
  if (isDecimalInstance(value)) return value;
  const str = String(value ?? 0).trim();
  if (parse) return parse(str || '0');
  return zero ? zero() : value;
}

function fromFableValue(value: unknown, decimalText = false): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (isDecimalInstance(value)) {
    if (decimalText) return value.e >= -28 && value.e <= 28 ? value.toFixed() : String(value);
    const toNumber = DecimalMod.toNumber as ((d: unknown) => number) | undefined;
    return toNumber ? toNumber(value) : Number(String(value));
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.tag === 'number' && Array.isArray(obj.fields) && typeof obj.cases === 'function') {
    const caseName = (obj.cases as () => string[])()[obj.tag];
    const fields = (obj.fields as unknown[]).map(item => fromFableValue(item, decimalText));
    return fields.length ? { case: caseName, fields } : { case: caseName };
  }
  if (Array.isArray(value)) return value.map(item => fromFableValue(item, decimalText));
  if (Symbol.iterator in obj && typeof obj.head === 'object' && 'tail' in obj) {
    const toArr = ListMod.toArray as ((xs: unknown) => unknown[]) | undefined;
    return toArr ? toArr(value).map(item => fromFableValue(item, decimalText)) : Array.from(value as Iterable<unknown>).map(item => fromFableValue(item, decimalText));
  }
  return Object.fromEntries(Object.entries(obj).map(([key, field]) => [key, fromFableValue(field, decimalText)]));
}

function formatDisplayValue(value: unknown): string {
  if (value === null || value === undefined) return '()';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  const obj = value as Record<string, unknown>;
  if (typeof obj.case === 'string') {
    const fields = Array.isArray(obj.fields) ? obj.fields.map(formatDisplayValue).join(', ') : '';
    return fields ? `${obj.case} (${fields})` : obj.case;
  }
  if (Array.isArray(value)) return `[${value.map(formatDisplayValue).join('; ')}]`;
  return JSON.stringify(value);
}

function toFableTypedValue(raw: unknown, typeInfo: Record<string, unknown> | undefined): unknown {
  if (!typeInfo) return raw;
  const fullName = typeof typeInfo.fullname === 'string' ? typeInfo.fullname : '';
  if (fullName === 'System.Decimal') return toFableDecimal(raw);
  if (fullName === 'System.Int32') return Math.trunc(Number(raw ?? 0));
  if (fullName === 'System.Double') return Number(raw ?? 0);
  if (fullName === 'System.Boolean') return Boolean(raw);
  if (fullName === 'System.String') return String(raw ?? '');

  const fieldsGetter = typeInfo.fields as (() => [string, Record<string, unknown>][]) | undefined;
  const construct = typeInfo.construct as (new (...args: unknown[]) => unknown) | undefined;
  if (fieldsGetter && construct) {
    const fieldSpecs = fieldsGetter();
    const recordObj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const args = fieldSpecs.map(([name, fieldType]) => toFableTypedValue(recordObj[name], fieldType));
    return new construct(...args);
  }
  return raw;
}

export function executeSandboxedBlock(
  emittedJs: string,
  sampleInput: unknown,
  inputTypeName?: string,
  factory?: ModuleFactory,
): SandboxExecutionResult {
  const started = performance.now();
  try {
    const exports = prepareSandboxedModule(emittedJs, factory);
    const evaluateFn = exports.evaluate;
    if (typeof evaluateFn !== 'function') {
      throw new Error('Compiled block does not export an `evaluate` function.');
    }
    const cleanInputType = inputTypeName?.replace(/^.*\./, '').trim();
    const reflectionFn = cleanInputType ? exports[`${cleanInputType}_$reflection`] : undefined;
    const typeInfo = typeof reflectionFn === 'function' ? (reflectionFn() as Record<string, unknown>) : undefined;
    const fableInput = toFableTypedValue(sampleInput, typeInfo);
    const rawOutput = evaluateFn(fableInput);
    const marshaled = fromFableValue(rawOutput);
    const caseName = marshaled && typeof marshaled === 'object' && 'case' in marshaled
      ? String((marshaled as { case: string }).case)
      : undefined;
    return {
      ok: true,
      elapsedMs: performance.now() - started,
      caseName,
      valueJson: marshaled,
      displayText: formatDisplayValue(marshaled),
    };
  } catch (error) {
    return {
      ok: false,
      elapsedMs: performance.now() - started,
      displayText: 'Runtime Error',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}


export type RopAction = { kind: 'samples' } | { kind: 'scenario'; input: unknown };

function isDotNetDecimal(value: unknown): boolean {
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  const match = /^-?(\d{1,29})(?:\.(\d{1,28}))?$/.exec(String(value));
  if (!match) return false;
  const fraction = match[2]?.replace(/0+$/, '') ?? '';
  return BigInt(match[1] + fraction) <= 79228162514264337593543950335n;
}

function strictRecord(raw: unknown, typeInfo: Record<string, unknown> | undefined): unknown {
  if (typeof typeInfo?.fields !== 'function' || typeof typeInfo.construct !== 'function'
    || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Provide an input record matching the checked F# fields.');
  }
  const input = raw as Record<string, unknown>;
  const fields = typeInfo.fields() as [string, Record<string, unknown>][];
  if (Object.keys(input).length !== fields.length) throw new Error('Input fields do not match the checked F# record.');
  const args = fields.map(([name, type]) => {
    if (!Object.hasOwn(input, name)) throw new Error(`Missing input field ${name}.`);
    const value = input[name];
    if (typeof type.cases === 'function' && typeof type.construct === 'function') {
      const caseName = typeof value === 'string' ? value :
        value && typeof value === 'object' && Object.keys(value).length === 1 && Object.hasOwn(value, 'case')
          ? (value as { case: unknown }).case : undefined;
      const cases = type.cases() as { name: string; tag: number; fields: unknown[] }[];
      const selected = cases.find(item => item.name === caseName && item.fields.length === 0);
      if (!selected) throw new Error(`Input field ${name} needs one of: ${cases.map(item => item.name).join(', ')}.`);
      return Reflect.construct(type.construct, [selected.tag, []]);
    }
    // The compiler erases units of measure in this reflection information.
    const valid = type.fullname === 'System.Decimal'
      ? isDotNetDecimal(value)
      : type.fullname === 'System.Int32'
        ? typeof value === 'number' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647
        : type.fullname === 'System.Double'
          ? typeof value === 'number' && Number.isFinite(value)
          : type.fullname === 'System.Boolean' ? typeof value === 'boolean'
            : type.fullname === 'System.String' && typeof value === 'string';
    if (!valid) throw new Error(`Input field ${name} does not match ${type.fullname}.`);
    return toFableTypedValue(value, type);
  });
  return Reflect.construct(typeInfo.construct, args);
}

function unionCaseName(value: unknown): string | undefined {
  const union = value as { cases?: () => string[]; tag?: number } | null | undefined;
  return typeof union?.cases === 'function' && typeof union.tag === 'number' ? union.cases()[union.tag] : undefined;
}

/** Only the final outcome is marshaled. Intermediate checked values remain in this invocation. */
export function executeLiveRop(emittedJs: string, stages: LiveRopStage[], action: RopAction, factory?: ModuleFactory): SandboxExecutionResult {
  const started = performance.now();
  try {
    const exports = prepareSandboxedModule(emittedJs, factory);
    const readSamples = exports[LIVE_SAMPLES];
    const reflect = exports[LIVE_INPUT_TYPE];
    if (typeof readSamples !== 'function' || typeof reflect !== 'function' || !stages.length) {
      throw new Error('The emitted F# module does not expose the checked stages.');
    }
    if (action.kind === 'samples') {
      const scenarios: NonNullable<SandboxExecutionResult['scenarios']> = [];
      for (const [label, input] of readSamples() as Iterable<[string, unknown]>) {
        if (scenarios.length >= 50 || typeof label !== 'string' || label.length > 120) throw new Error('Use at most 50 short scenario names.');
        scenarios.push({ label, input: fromFableValue(input, true) as Record<string, unknown> });
      }
      return { ok: true, elapsedMs: performance.now() - started, displayText: 'F# scenarios', scenarios };
    }
    const fableInput = strictRecord(action.input, reflect());
    const executed = new Map<number, NonNullable<SandboxExecutionResult['trace']>['stages'][number]>();
    let track: 'Decision' | 'Ok' | 'Error' = 'Decision';
    let currentIndex: number | undefined = 0;
    let value: unknown = fableInput;
    let usedDirectExit = false;
    while (currentIndex !== undefined && !executed.has(currentIndex)) {
      const stage: LiveRopStage = stages[currentIndex];
      const call = exports[stageExport(currentIndex)];
      const traced = exports[traceExport(currentIndex)];
      if (typeof call !== 'function') throw new Error('A checked stage was not emitted.');
      let armIndex: number | undefined;
      let nextValue: unknown;
      if (typeof traced === 'function') {
        const tagged = traced(value);
        if (!Array.isArray(tagged) || !Number.isInteger(tagged[0]) || tagged[0] < 0 || tagged[0] >= stage.armCases.length) {
          throw new Error('The emitted match trace does not match its checked arms.');
        }
        [armIndex, nextValue] = tagged;
      } else {
        nextValue = call(value);
        const expected = unionCaseName(nextValue);
        if (expected && stage.armCases.every(Boolean)) {
          const indices = stage.armCases.flatMap((name, arm) => name === expected ? [arm] : []);
          if (indices.length === 1) armIndex = indices[0];
        }
      }
      if (stage.errorType) {
        const route = unionCaseName(nextValue);
        const fields = (nextValue as { fields?: unknown[] } | null)?.fields;
        if ((route !== 'Ok' && route !== 'Error') || fields?.length !== 1) {
          throw new Error('A checked railway stage did not return an F# Result.');
        }
        track = route;
        value = fields[0];
        executed.set(currentIndex, {
          stageId: stage.stageId,
          status: route === 'Error' ? 'error' : 'ok',
          ...(armIndex === undefined ? {} : { armIndex }),
        });
        usedDirectExit = route === 'Ok' && Boolean(stage.directOkExit);
        currentIndex = route === 'Error' || usedDirectExit ? undefined : stage.nextStageIndex;
      } else if (stage.routes?.length) {
        const routedCase = unionCaseName(nextValue);
        const routedFields = (nextValue as { fields?: unknown[] } | null)?.fields ?? [];
        executed.set(currentIndex, {
          stageId: stage.stageId,
          status: 'ok',
          ...(armIndex === undefined ? {} : { armIndex }),
          ...(routedCase ? { routedCase } : {}),
        });
        const matchedRoute = stage.routes.find(route => route.caseName === routedCase);
        if (matchedRoute?.targetStageIndex !== undefined) {
          if (routedFields.length === 1) {
            value = routedFields[0];
          } else if (routedFields.length === 0 && matchedRoute.passOriginalInput) {
            value = fableInput;
          } else {
            throw new Error('Unsupported route payload forwarding.');
          }
          currentIndex = matchedRoute.targetStageIndex;
        } else {
          usedDirectExit = true;
          currentIndex = undefined;
        }
      } else {
        value = nextValue;
        if (stage.wrapsOk) track = 'Ok';
        executed.set(currentIndex, {
          stageId: stage.stageId,
          status: 'ok',
          ...(armIndex === undefined ? {} : { armIndex }),
        });
        usedDirectExit = Boolean(stage.directOkExit);
        currentIndex = usedDirectExit ? undefined : stage.nextStageIndex;
      }
    }
    const trace: NonNullable<SandboxExecutionResult['trace']> = {
      track,
      stages: stages.map((stage, index) => executed.get(index) ?? { stageId: stage.stageId, status: 'bypassed' }),
    };
    if (usedDirectExit) {
      const decideFn = exports[LIVE_ENTRY];
      if (typeof decideFn !== 'function') throw new Error('The checked decide entrypoint was not emitted.');
      value = decideFn(fableInput);
      const decideReturnsResult = Boolean(stages[0]?.resultReturn);
      if (decideReturnsResult) {
        const topCase = unionCaseName(value);
        const topFields = (value as { fields?: unknown[] } | null)?.fields;
        if ((topCase === 'Ok' || topCase === 'Error') && topFields?.length === 1) {
          trace.track = topCase;
          value = topFields[0];
        }
      }
    }
    const marshaled = fromFableValue(value, true);
    return {
      ok: true, elapsedMs: performance.now() - started, caseName: unionCaseName(value),
      valueJson: trace.track === 'Decision' ? marshaled : { case: trace.track, fields: [marshaled] },
      displayText: formatDisplayValue(fromFableValue(value)), trace,
    };
  } catch (error) {
    return { ok: false, elapsedMs: performance.now() - started, displayText: 'Runtime Error',
      error: error instanceof Error ? error.message : String(error) };
  }
}
