# FsBoard

FsBoard turns selected F# decision policies into a spatial board. Follow a `Result` railway or a discriminated-union router, inspect the `match` arms, and run scenarios against the same source.

[Open FsBoard](https://fsboard.vinhtn.me/) · [Essays & notes on vinhtn.me](https://vinhtn.me/writing/)

The browser type-checks source in a Web Worker using pinned `@fable-org/fable-standalone` **3.7.2** and `@fable-org/fable-metadata` **2.2.0**. For policies that satisfy [ROP-CONTRACT-v1](public/lift-spec.md), each scenario runs in a disposable worker with a **150 ms** execution timeout after startup. The board highlights the selected match arms and any stages the scenario bypassed.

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

The final command requires a .NET SDK with F# Interactive. It checks the five curated presets against expected .NET outcomes.

## Local MCP and WebMCP

Build the offline stdio MCP server, then register it with an MCP client.

```bash
npm run build:mcp
```

Use `node /absolute/checkout/output/mcp/fsboard-mcp.mjs` as the client’s stdio command. `FSBOARD_URL` sets the base for generated links and defaults to `http://127.0.0.1:5222/`. The server offers `get_symbolic_facade_spec`, `validate_symbolic_core`, and `export_board_url`. Run it with source you trust. See [the MCP setup guide](mcp/SKILL.md) for client configuration.

On browsers that expose WebMCP tool registration, open FsBoard in a compatible browser and connect a WebMCP client. The page registers `get_contract_spec`, `load_files`, `get_projection`, and `run_scenario`. See [the lifting contract](public/lift-spec.md) for the tool workflow and input format.

## License

[Apache License 2.0](LICENSE) · [NOTICE](NOTICE) · [Third-party notices](THIRD-PARTY-NOTICES.txt)
