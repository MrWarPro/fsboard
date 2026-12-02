---
name: fsboard-local
description: Lift a decision into F# and verify the ROP-CONTRACT-v1 policy with the local FsBoard stdio MCP tools.
---

# Lift and verify a decision locally (`ROP-CONTRACT-v1`)

From the FsBoard checkout, install the locked dependencies and run `npm run build:mcp` once. The built server uses the installed Fable compiler and reference files. Running it requires Node 22 and works offline.

Register the server with a local coding agent. Set `FSBOARD_URL` for share links if your local board uses a different origin or port. The default is `http://127.0.0.1:5222/`.

- **Claude Code** — `claude mcp add --transport stdio fsboard-mcp -- node /absolute/checkout/output/mcp/fsboard-mcp.mjs`
- **Codex** — `codex mcp add fsboard-mcp -- node /absolute/checkout/output/mcp/fsboard-mcp.mjs`
- **Cursor and Antigravity** — add this stdio entry in the agent's MCP settings. Use an absolute path to your checkout.

```json
{
  "mcpServers": {
    "fsboard-mcp": {
      "command": "node",
      "args": ["/absolute/checkout/output/mcp/fsboard-mcp.mjs"],
      "env": { "FSBOARD_URL": "http://127.0.0.1:5222/" }
    }
  }
}
```

1. Call `get_symbolic_facade_spec` to read **`ROP-CONTRACT-v1`**. Collect existing decision tests and identify the pure decision boundary before editing.
2. Lift pure mechanics into a `module private` helper (Layer 1) and the public decision into one self-contained `.fs` file (Layer 2) with explicit signatures, `/// @board why` rationales, and a typed `/// @board samples` list.
3. Call `validate_symbolic_core` with `[{ name, content }]` (plus optional `sampleInputs`).
   - `validate_symbolic_core` is a **strict binary gate** (`valid: true` vs `isError: true` + structured `violations[]` referencing `ROP-01..ROP-06`, `range`, and `fixHint`). There is no silent static/downgrade fallback.
   - Fix any reported `violations` until `valid: true`, then verify every scenario's `result.trace.stages` (`status` and `armIndex`).
4. Compare actual outcomes with the original decision and verify the F# under `.NET` (`dotnet fsi --warnaserror`). Call `export_board_url` (gated on `ROP-CONTRACT-v1` pass) to produce a read-only `#board=` snapshot link.

The server operates offline over stdio. Use it with source you trust. Configure the agent itself for local processing if code must stay on your machine. A board URL carries source in its fragment. Share that URL only with people who can see the source.
