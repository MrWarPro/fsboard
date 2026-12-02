# Browser analysis boundary

`client.ts` owns one lazy worker and one replaceable pending request. The first
request allows 120 seconds for asset loading and checker initialization. Once
the worker reports that checking has started, the first check gets a fresh
30-second deadline. Warm checks have a 30-second deadline from dispatch.
Either deadline terminates the worker. Replies carry the source revision.
`worker.ts` loads only the installed compiler and metadata assets served by the
app's own origin. Source, project paths and reference directives never choose a
network URL. The fixed metadata reader cannot access the user's filesystem.
Static Read View uses checking and projection only. Live ROP emits Fable JS
after contract checks. The disposable browser worker loads its runtime before
the 150 ms execution deadline starts. Making a local copy of an untrusted
snapshot enables editing while leaving execution behind the trust action.

The integration pins **@fable-org/fable-standalone 3.7.2 (Fable 5.21.0)** and
**@fable-org/fable-metadata 2.2.0**. Public manager methods provide parsing,
checking and tooltip display strings. The public result interface does **not**
expose a source AST. `fcs-adapter.ts` is an experimental, version-guarded adapter
over the actual structured internal `parseFileResultsOpt.input` and compiler
name-resolution records. It does not parse the debug AST dump or a target JS AST.
The union field positions and packed source-range layout are pinned internal
contracts. Update them only with the actual-compiler integration tests.

The source AST preserves declarations, expressions and exact source ranges.
Compiler declaration locations (including interned file identity) connect uses
to definitions across checks. Compiler stamps alone are unsuitable because they
can change between per-file checks. Assembly/entity identity distinguishes
FSharp.Core operators and Result functions from same-spelled user definitions.
Tooltip text is presentation only; it does not determine symbol identity.

Active patterns use the same pinned compiler boundary. `APInfo` supplies total/partial
classification and declared case names/ranges; `ActivePatternCase` supplies the owning
value declaration identity and case index. Internal lookups use the packed declaration
range (including source-file identity), never case spelling or per-check stamps. Public
case IDs belong to the projected definition. Only compiler-resolved pattern uses get
case links; unresolved or external definitions retain source/diagnostics. A partial
pattern's `_` is not a fabricated output case. Unsupported implementation bodies remain
source-preserved even when the active-pattern declaration and its case links are known.

The subset IR supports record/union/measure declarations and named function/value
bindings; ordinary expressions; direct forward piping and composition; and match
arms with guards and multiline source. It keeps bounded expressions as source
text, without claiming a complete behavioral model. Unhandled type/declaration
forms, effects syntax, richer expressions and bindings remain source-linked
unsupported regions with explanations. Unknown projection is not impurity.
No exhaustiveness, purity, determinism or runtime correctness is inferred by the
board. Genuine compiler diagnostics remain separate from projection notices.

## Live ROP shape (`ROP-CONTRACT-v1`)

A single self-contained F# source file must satisfy `ROP-01..ROP-06` to execute in the Live ROP Switchboard:

- **`ROP-01` (Pure & Exhaustive Core):** Single file, `0` compiler errors, `0` `FS0025`/`FS0026` completeness warnings, and no imperative/effectful constructs (`mutable`, loops, `async`/`task`, I/O). Pure `[a .. b]` range expressions are permitted.
- **`ROP-02` (Explicit `decide` Entrypoint):** One public `let decide (input: InputRecord) : OutputType` function with an explicit parameter and return type.
- **`ROP-03` (Serializable Input Record):** Public record with fields of `string | int | decimal | bool | float | decimal<u> | int<u> | public fieldless union`.
- **`ROP-04` (Explicit Stage Pipeline / Router):** Supports single-stage `match`, `Result.bind`/`Result.map` railways of public explicitly-typed stages, or a Multi-Way DU Router (`match input |> triage with | CaseA x -> stageA x | ...`).
- **`ROP-05` (Public Union / `Result` Outcomes):** `OutputType` is a public DU or `Result<SuccessUnion, ErrorUnion>`.
- **`ROP-06` (Executable `@board samples`):** One `/// @board samples` binding of `(string * InputRecord) list` with at least one case that passes sandbox execution.

The same strict reflection-based JSON input conversion runs in both the browser worker and Node `vm` sandbox hosts; Fable erases units of measure at runtime.

The runner executes the Fable-emitted stages in one invocation and marshals only the final outcome. A trace comes from an FCS-checked copy of each supported `match` with its arm index (`armIndex` and optional `routedCase` for DU triage routers). If trace compilation fails, an original stage can identify an arm only when every arm has a known return constructor and a single arm matches. An early `Error` or unchosen DU branch marks subsequent or sibling stages as bypassed. Shared source snapshots open static until trusted. See [the lifting spec](../../public/lift-spec.md) for canonical examples and agent rules.

The contract and Fable import checks define the supported subset. Compare
outcomes with the original policy to establish semantic parity. The local MCP
runtime uses the same contract and library allowlist inside a V8 context in a
disposable Node worker. Use the stdio server for trusted source, since
[Node `vm` is intended for trusted code](https://nodejs.org/download/release/v22.22.0/docs/api/vm.html).

Known limits:

- At most 12 selected `.fs`/`.fsx` files, 200,000 total UTF-8 bytes; displayed file
  order is compiler project order. Script source can be checked but `#r`/`#load`
  cannot load additional dependencies. No project/NuGet restore or arbitrary DLLs.
  Browser DOM assemblies and Fable.Repl.Lib are deliberately excluded from assets.
- Cold asset loading and checking happen off the UI thread. A terminated worker
  can restart on a later edit.
- Source recovery after syntax errors is best effort. A shape/version mismatch
  fails explicitly rather than falling back to heuristic parsing.
- Reverse/tuple pipes, custom operators and arbitrary higher-order control flow
  are not flattened into a chain. Compiler-resolved standard `|>` and `>>` are.
- In this pinned browser bundle, FS0025 can have the raw message `internal error:`.
  Its genuine warning code/range are retained; the main text explains incomplete
  matching, and help preserves the original message. The adapter
  does not fabricate the compiler's missing-case list or insert case stubs.
- General applications may call effects. Their visualization does not execute
  them or classify their purity. Type members are retained but not visualized.

The adapter depends on internal layouts in the pinned compiler package's
`src/Main.fs` and `src/Interfaces.fs`. Integration tests exercise those
layouts against the installed compiler in `tests/analysisCompiler.test.ts`.
