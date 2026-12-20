# DevForge agents

This repository is a VS Code extension plus an AI client kit. Do not treat it as a Code-OSS tree, and do not publish it as a hosted web app.

## Layers

* `extensions/devforge-mcp` is the product. `src/extension.ts` is the workbench entry. `src/mcp/httpServer.ts` is Streamable HTTP. `src/stdioBridge.ts` is the stdio bridge. `src/host/vscodeHost.ts` talks to the workbench. `src/host/filesystemHost.ts` is the host used by tests and the standalone fixture. `src/auth` is local bearer tokens and Nomen RS256 validation. `src/remote` is the DevForge-Server client, SecretStorage tokens, loopback PKCE, and managed SSH config. `src/tools` is the catalog and dispatcher. `src/ui` is the status bar text and the DevForgeOS sidebar webview. `src/setup/clientSetup.ts` is the `devforge.client.v1` contract.
* `clients/grok` is a working HTTP plugin. Its integration test starts the fixture server in the extension package.
* `clients/codex` and `clients/claude` re-export the same contract as setup generators. Keep their manifests on `devforge.client.v1` and `streamable-http`.

Issuer, audience, scope, client id, and the public MCP URL are configuration. Do not hardcode a deployment host or a secret. Loopback bind is `LOOPBACK_HOST` in `src/runtime/config.ts` because local mode and the RFC 8252 redirect listener must stay on loopback.

## Commands

```bash
npm run typecheck
npm test
npm run bundle
npm run package:vsix
npm run verify
```

`package:vsix` bundles with esbuild, then packs with `@vscode/vsce`. The workbench entry is `dist/extension.js` and `vscode` stays external. After a behavior change, run `npm test` and `npm run verify:vsix -w devforge-mcp`.

## Checks that must stay true

* Local mode rejects a non-loopback `Host` and a wrong bearer token.
* DevSpace mode requires RS256, the configured issuer, audience, and scope, and refuses a workspace claim outside the open roots.
* Tool calls outside the workspace root fail. UI commands outside the allowlist fail. Both are audited.
* Grok, Codex, and Claude setup documents carry `devforge.client.v1`.
* Telemetry and remote MCP tools forward the signed-in DevForge-Server token and surface 403 RBAC denials with the required permission.
* The DevForge-Server URL is entered in the DevForgeOS sidebar. Tokens never go into plaintext settings.
