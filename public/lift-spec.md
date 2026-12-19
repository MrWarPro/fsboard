# FsBoard Agent Protocol · ROP-CONTRACT-v1

Give this contract to your coding agent. FsBoard checks policy shape before running scenarios. The local MCP server verifies all six rules (`ROP-01` through `ROP-06`), including execution of every authored scenario, before `export_board_url` returns a link.

The copy action copies this contract. The local `fsboard-mcp` server checks and runs trusted F# source offline. A compatible WebMCP client can load and test F# in the browser. Load source you trust, since eligible policies can run their first scenario automatically.

---

## 1. Boundary & Two-Layer Architecture

Before lifting code into F#:

1. **Isolate side effects at the caller.** Keep I/O, HTTP, database writes, clock reads (`DateTime.UtcNow`), random numbers, and auth checks outside the policy. Pass facts (dates, counts, reference data, flags) into the policy as fields of the input record.
2. **Preserve caller-visible semantics.** Keep validation order, error precedence, midpoint/cap rounding, and inclusive vs exclusive numeric boundaries intact. Record concrete test cases from existing tests before refactoring.
3. **Layer 1 · Pure mechanics (`module private`):** Hold deterministic parsing, normalization, and math in a `module private` helper module (e.g. `OrderMechanics`). Give predicates natural pipe-friendly names and keep key domain thresholds visible at the Layer 2 call site (e.g. `order.DiscountPct |> hasDiscountAbove 0.12m`).
4. **Layer 2 · Public policy:** Keep public types, `let decide`, named public stages, `/// @board why` rationales, and `/// @board samples` in one top-level module. FsBoard renders Layer 2 as the ROP Switchboard while folding Layer 1 mechanics out of the visual pipeline. When a guard combines or negates checks, prefer a name that states when the branch applies and leave simple comparisons in plain view.

---

## 2. Contract Rules (`ROP-01` .. `ROP-06`)

These rules apply to live policies. The static reader can also project supported definitions from files outside this contract.

| Rule | Guarantee | Allowed | Forbidden / Failure Trigger |
| --- | --- | --- | --- |
| **`ROP-01`** | **Pure, Self-Contained & Exhaustive** | Single F# source file with pure expressions, `match`, pipelines, `[a .. b]` ranges, records, discriminated unions, and `Result<_, _>`. | Multi-file split, compiler errors, `FS0025` (incomplete match), `FS0026` (unreachable arm), `let mutable`, loops, external effects such as `System.IO`/`Console`/`DateTime.Now`, reserved instrumentation names. |
| **`ROP-02`** | **Single Typed `decide` Entrypoint** | Exactly one public `let decide (input: InputRecord) : OutputType = ...` inside the top-level module. | Zero or multiple public `decide` functions; missing parameter/return type annotations; top-level code outside a module. |
| **`ROP-03`** | **Serializable Input Record** | Public non-empty record type whose every field is `string`, `decimal`, `int`, `bool`, `float`, measured `decimal<u>` / `int<u>`, or a public **fieldless** DU (e.g. `type Credit = Clear \| Blocked`). | Tuples, `option`, `list`, maps, functions, nested records, or unions with payloads inside `InputRecord`; `private` record representation. |
| **`ROP-04`** | **Explicit Stage Pipeline** | `decide` starts directly from its parameter (`input`) using one of the four supported shapes below; every stage is a **named public function** with explicit `(x: In) : Out` types. | Inline lambdas (`Result.map (fun x -> ...)`), piping `Unchecked.defaultof<_>`, private/untyped stages, or mismatch between stage `Result` types and `decide`'s return type. |
| **`ROP-05`** | **Transparent Public Outcomes & Fable Emit** | Public outcome/error discriminated unions (with `private` constructors allowed only on **intermediate** validated types passed between stages, never on `decide`'s final outcome/error). | Private representation on the final outcome or error type; F# constructs that fail Fable JavaScript emission. |
| **`ROP-06`** | **Executable `/// @board samples`** | Exactly one public value annotated with `/// @board samples` of type `(string * InputRecord) list`, with 1–50 scenarios and labels of at most 120 characters. | Missing or multiple `@board samples`, parameterized function instead of value, empty or oversized list, oversized labels, or a runtime failure. |

---

## 3. Supported Pipeline Shapes

Choose the simplest shape for `let decide`:

| Shape | Body of `let decide (input: InputRecord) : ...` | Switchboard Rendering |
| --- | --- | --- |
| **Single Decision** | `input \|> evaluate` (or `evaluate input`, or direct `match` inside `decide`) | `Input -> Stage 1 -> Outcomes` |
| **Gate + Policy** | `input \|> validateOrder \|> Result.map evaluatePromoPolicy` | `Input -> Stage 1 (Ok / Error bypass) -> Stage 2 -> Outcomes` |
| **Multi-Stage Railway** | `input \|> checkA \|> Result.bind checkB \|> Result.map finalize` (final stage may also be `Result.bind`) | Sequential stages; first `Error` bypasses all downstream stages |
| **Multi-Way DU Router** | `match input \|> triage with \| FastTrack x -> x \|> priceFast \| Escalate x -> x \|> routeEscalate \| Invalid r -> Rejected r` | Stage 1 routes to parallel branch stages or directly to terminal outcomes |

- **Composable pipelines and routers:** A `Result` gate can be followed by `Result.bind` or `Result.map`. A match on that pipeline must forward `Error e` unchanged and either pass the `Ok` binding to a named stage or return `Ok Outcome` directly. Use a multi-case DU for distinct business paths. Router arms can forward a single matched payload (`| Case x -> x |> nextStage`) or return an outcome directly. Use a record to carry multiple values into a stage. Tuple payloads, inline argument transforms, and or-patterns are unsupported in routed stage calls.
- **Result wrapping:** Use one `Ok (...)` or a final `|> Ok` to lift a pure stage outcome into a `Result`. `Ok (...)` can also wrap a pure DU router. Return a Result-returning pipeline directly, or map its result to a business outcome in a named stage before wrapping it. `decide` supports up to six nested match levels.
- **Board scope & readability:** Focus each board on one cohesive decision question (~3–6 input fields, ~3–8 outcomes) rather than multiplexing unrelated commands via an `Action` enum. Keep `Error` gates earlier in the pipeline and prefer `Result.map` on the final stage so its business arms project directly onto the board.
- Annotate public stages with `/// @board why <short business rationale>` above each stage binding so the switchboard displays **The Why** above the code. Use `match ... with` as the terminal expression of each public stage so the F# compiler enforces exhaustiveness (`FS0025`/`FS0026`) and FsBoard can project branch arms and the per-stage **`Look inside`** match inspector.

---

## 4. Canonical F# Skeleton

```fsharp
module PolicyExample

[<Measure>] type usd

type CreditStatus = Clear | Blocked

type OrderInput =
    { Credit: CreditStatus
      DiscountPct: decimal
      OrderTotal: decimal<usd> }

type ValidatedOrder = private ValidatedOrder of OrderInput
type ValidationError = InvalidTotal of string
type Decision = AutoApproved of decimal<usd> | NeedsReview | Hold

module private Mechanics =
    let exceedsLimit limit pct = pct > limit
    let netTotal total pct = total * (1m - pct)

/// @board why Reject invalid orders before pricing runs
let validateOrder (input: OrderInput) : Result<ValidatedOrder, ValidationError> =
    match input.OrderTotal with
    | total when total <= 0m<usd> -> Error (InvalidTotal "Order total must be positive")
    | _ -> Ok (ValidatedOrder input)

/// @board why Route high-discount or blocked orders to review/hold
let evaluatePolicy (ValidatedOrder order) : Decision =
    match order.Credit with
    | Blocked -> Hold
    | Clear when order.DiscountPct |> Mechanics.exceedsLimit 0.12m -> NeedsReview
    | Clear -> AutoApproved (Mechanics.netTotal order.OrderTotal order.DiscountPct)

let decide (input: OrderInput) : Result<Decision, ValidationError> =
    input |> validateOrder |> Result.map evaluatePolicy

/// @board samples
/// @board featured 1, 2, 3
let samples : (string * OrderInput) list =
    [ ("At 12% limit", { Credit = Clear; DiscountPct = 0.12m; OrderTotal = 250m<usd> })
      ("Over 12% limit", { Credit = Clear; DiscountPct = 0.1201m; OrderTotal = 250m<usd> })
      ("Invalid zero total", { Credit = Clear; DiscountPct = 0.05m; OrderTotal = 0m<usd> }) ]
```

### Sample & JSON Input Rules
- Optional `/// @board featured 1, 2, ...` selects up to six 1-based indices. Once execution is enabled, the board starts with the first featured scenario or the first sample if none are featured.
- **Custom JSON / MCP `sampleInputs`:**
  - Send `decimal` and `decimal<u>` as strings to preserve exact digits (e.g. `"0.1201"`, `"250.00"`).
  - Send fieldless discriminated unions as `"Clear"` or `{"case":"Clear"}`.
  - Supply measured values in the declared unit. Use a JSON number for `int<u>` and a decimal string for `decimal<u>`.

---

## 5. Mandatory Verification Protocol

### Track A · Local MCP (`fsboard-mcp`) & Browser WebMCP
1. **Read contract:** Call `get_symbolic_facade_spec` (MCP) or `get_contract_spec` (WebMCP).
2. **Lift & annotate:** Write one self-contained `.fs` file following Layers 1 & 2, `ROP-01..06`, `/// @board why`, and `/// @board samples` covering happy paths, exact boundary edges (`limit`, `limit + epsilon`), invalid gates, and any edge caps.
3. **Verify the policy.** In stdio MCP, call `validate_symbolic_core` to check the contract and every authored scenario. Use `sampleInputs` to add boundary cases. In WebMCP, call `load_files` and poll `get_projection` until checking completes, then call `run_scenario` for each input you want to verify.
   - Inspect `violations` (`rule`, `message`, `range`, `fixHint`) when `valid` is false. A browser projection reports the current check. Scenario results report runtime outcomes.
   - Verify `trace.stages` shows expected `ok`, `error`, and `bypassed` states and `armIndex` values.
4. **Export a reader snapshot.** Use `export_board_url` in stdio MCP or **Share domain** in the browser. Share the resulting `#board=` URL with recipients who can view the source. A recipient must enable execution to run scenarios.

### Track B · Remote / Cloud / Offline Agents (without `fsboard-mcp`)
1. Draft the single-file policy strictly following Sections 2–4 (`ROP-01..06`, no multi-file dependencies, no `FS0025`/`FS0026`, no inline lambdas in `decide`).
2. Compile locally with warnings as errors if `.NET` SDK is installed:
   `dotnet fsi --warnaserror --exec Policy.fs` (or add `fsc` / test parity script comparing original behavior vs `decide` across boundary cases).
3. Deliver the self-contained `.fs` file plus behavioural parity table so the developer can paste or import it directly into **FsBoard** (`https://fsboard.vinhtn.me/`) where the live compiler + sandbox immediately verify `ROP-CONTRACT-v1`.
