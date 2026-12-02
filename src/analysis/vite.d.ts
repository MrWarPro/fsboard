/// <reference types="vite/client" />
declare module '*?url&no-inline' { const url: string; export default url; }
declare module '@fable-org/fable-standalone';
declare module '@fable-org/fable-standalone/dist/fable-library-js/*' {
  const mod: Record<string, any>;
  export default mod;
  export const startAsPromise: ((computation: unknown, cancelToken?: unknown) => Promise<unknown>) | undefined;
  export const protectedReturn: ((value?: unknown) => unknown) | undefined;
  export const parse: ((s: string) => unknown) | undefined;
  export const get_Zero: (() => unknown) | undefined;
  export const toNumber: ((d: unknown) => number) | undefined;
  export const toArray: ((xs: unknown) => unknown[]) | undefined;
}
declare module '@fable-org/fable-metadata' { export function getAssembliesDir(): string; }
