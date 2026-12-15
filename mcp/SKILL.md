---
name: fsboard-local
description: Lift a decision into F# and verify the ROP-CONTRACT-v1 policy with the local FsBoard stdio MCP tools.
---

# Lift and verify a decision locally (`ROP-CONTRACT-v1`)

Clone FsBoard, install the locked dependencies, and build the MCP server once (Node 22+):

```bash
git clone https://github.com/mrwarpro/fsboard.git && cd fsboard && npm ci && npm run build:mcp
```

If you already have a local checkout, run `npm ci && npm run build:mcp` from the repository root. The built server uses the installed Fable compiler and reference files and works offline.

Register the server with a local coding agent. `FSBOARD_URL` sets the base URL for `export_board_url` share links: it defaults to `http://127.0.0.1:5222/` (for local `npm run dev`), or set `FSBOARD_URL=https://fsboard.vinhtn.me/` to open generated links directly on the hosted web app without running a local dev server.

- **Claude Code** — `claude mcp add --transport stdio fsboard-mcp -- node /absolute/checkout/output/mcp/fsboard-mcp.mjs`
- **Codex** — `codex mcp add fsboard-mcp -- node /absolute/checkout/output/mcp/fsboard-mcp.mjs`
- **Cursor and Antigravity** — add this stdio entry in the agent's MCP settings. Use an absolute path to your checkout (set `FSBOARD_URL` to `https://fsboard.vinhtn.me/` if you are not running `npm run dev` locally).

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
