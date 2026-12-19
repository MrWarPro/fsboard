# FsBoard

FsBoard turns selected F# decision policies into a spatial board. Follow a `Result` railway or a discriminated-union router, inspect the `match` arms, and run scenarios against the same source.

[Open FsBoard](https://fsboard.vinhtn.me/) · [Companion essay (F# Advent 2026)](https://vinhtn.me/writing/fsadvent-2026-raising-the-why-above-the-code/) · [More essays on vinhtn.me](https://vinhtn.me/writing/)

[![FsBoard showing Order Promo Policy with Promo.fs on the left and the live Result railway on the right](docs/fsboard-order-promo.png)](https://fsboard.vinhtn.me/)

The browser type-checks source in a Web Worker using pinned `@fable-org/fable-standalone` **3.7.2** and `@fable-org/fable-metadata` **2.2.0**. For policies that satisfy [ROP-CONTRACT-v1](public/lift-spec.md), each scenario runs in a disposable worker with a **150 ms** execution timeout after startup. Two doc-comment conventions drive the board from the same `.fs` file: `/// @board why` attaches business rationale to a stage card, and `/// @board samples` marks the typed scenarios replayed against it. The board highlights the selected match arms and any stages the scenario bypassed.

Included presets: **Order Promo Policy** (validation gate + channel discount railway), **Order Credit Review** (single-stage credit and discount policy), **Validation Railway** (multi-stage `Result.bind` checks), **SaaS Plan Change (3-Way Router)** (discriminated-union routing across upgrade, downgrade, and cancellation tracks), **PR & Release Gate (3-Way Router)** (3-way router with release-freeze and invalid short-circuits), and **Partial Refund** (refund limit before chargeback review).

In **Partial Refund**, choose **Try a change** to walk through a pending chargeback. Run `$75 · Pending`, inspect the two checks in `decide`, then choose **Swap & replay**. The same request now stops at the dispute check (`Frozen`) instead of the balance check (`Rejected`). **Undo swap** restores the original order. **Done** keeps the change in your local session.

A `#board=` link carries the selected source and context in the URL fragment. It opens as a static, read-only snapshot with locally recomputed diagnostics. **Make a local copy** enables editing. **Trust & run scenarios** enables execution. Share links with people who can see the included source. SVG and PNG exports provide a static reading layout.

## Quick start

Use Node.js 22 and npm.

```bash
npm install && npm run dev
```

Open [http://127.0.0.1:5222/](http://127.0.0.1:5222/).

## Verification

```bash
npm run typecheck
npm test
npm run build
npm run build:mcp
dotnet fsi --warnaserror --exec tests/parity.fsx
```

The final command requires a .NET SDK with F# Interactive. It checks the six curated presets against expected .NET outcomes.

## Local MCP and WebMCP

Clone the repository (if you do not already have a local checkout), install dependencies, and build the offline stdio MCP server, then register it with an MCP client.

```bash
git clone https://github.com/mrwarpro/fsboard.git && cd fsboard && npm ci && npm run build:mcp
```

Use `node /absolute/checkout/output/mcp/fsboard-mcp.mjs` as the client’s stdio command. `FSBOARD_URL` sets the base URL for `export_board_url` links: it defaults to `http://127.0.0.1:5222/` (for local `npm run dev`), or set `FSBOARD_URL=https://fsboard.vinhtn.me/` to open generated links directly on the hosted web app without running a local dev server. The server offers `get_symbolic_facade_spec`, `validate_symbolic_core`, and `export_board_url`. Run it with source you trust and share links only with people allowed to view the source. See [the MCP setup guide](mcp/SKILL.md) for client configuration.

On browsers that expose WebMCP tool registration, open FsBoard in a compatible browser and connect a WebMCP client. The page registers `get_contract_spec`, `load_files`, `get_projection`, and `run_scenario`. See [the lifting contract](public/lift-spec.md) for the tool workflow and input format.

## License

[Apache License 2.0](LICENSE) · [NOTICE](NOTICE) · [Third-party notices](THIRD-PARTY-NOTICES.txt)
