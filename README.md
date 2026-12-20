# DevForgeOS Extension Pack & AI Client Kit

Standalone DevForgeOS MCP extension and the AI clients that speak to it. This repository is not a Code-OSS fork. The extension packages as a normal `.vsix` and installs into stock VS Code, Cursor, VSCodium, or `openvscode-server`.

## Layout

```
extensions/devforge-mcp/   MCP server, DevForgeOS sidebar, and remote DevSpace connector
clients/grok/              HTTP plugin and end-to-end test
clients/codex/             Codex adapter manifest and setup generator
clients/claude/            Claude adapter manifest and setup generator
```

Grok, Codex, and Claude share one typed contract, `devforge.client.v1`, rendered by `extensions/devforge-mcp/src/setup/clientSetup.ts`. The Grok plugin is the reference HTTP client. Codex and Claude emit the same connection profile in their own config shapes.

## What the extension does

The server speaks MCP Streamable HTTP on a loopback port (default `8095`) and a stdio bridge that forwards newline-delimited JSON-RPC to that HTTP endpoint.

* **Local.** A per-session bearer token. Requests whose `Host` is not loopback are rejected.
* **DevSpace.** RS256 Nomen OAuth 2.1 JWTs. The issuer comes from the panel or `NOMEN_ISSUER`. The server checks audience, scope, and the workspace claim, and publishes OAuth protected-resource metadata. JWKS comes from the issuer's discovery document.
* **DevForge-Server.** Enter a server URL in the DevForgeOS sidebar, sign in with the RFC 8252 loopback PKCE flow, and pick a remote DevSpace. Tokens stay in VS Code SecretStorage and refresh through `POST /api/v1/auth/token/refresh`. Clicking **Open in Local DevForge** in the Operations Panel opens `vscode://devforge.devforge-mcp/connect?server=<url>&devspace=<id>`.

Tool groups (workspace, editor, terminal, git, UI, telemetry, remote) toggle from the sidebar. Workspace tools cover search, symbols, definition, references, and hover. Editor tools cover ranged reads, live diagnostics, and structured edits. Terminal tools run tasks and an allowlisted command set. UI tools run an allowlisted set of workbench commands and write every call to an audit ring buffer. Telemetry tools query RBAC-enforced measurements and apply idle-stop or rightsize actions. Remote tools list and connect DevSpaces.

The status bar shows DevForgeOS Local or DevSpace plus MCP status. The **DevForgeOS** view sets the mode, tool groups, Nomen issuer, DevForge-Server URL, and one-click Grok, Codex, and Claude pairing.

## Install

Build the package (see below), then:

```bash
code --install-extension extensions/devforge-mcp/devforge-mcp.vsix
cursor --install-extension extensions/devforge-mcp/devforge-mcp.vsix
codium --install-extension extensions/devforge-mcp/devforge-mcp.vsix
```

Hosted DevSpaces pre-install the same file into stock `openvscode-server`:

```bash
openvscode-server --install-extension devforge-mcp.vsix
```

Set `DEVFORGE_MODE=devspace` when the process should start in DevSpace mode. Set `NOMEN_ISSUER` (or fill the panel) before DevSpace auth will accept tokens. `NOMEN_AUDIENCE`, `NOMEN_SCOPE`, `NOMEN_CLIENT_ID`, and `DEVFORGE_PUBLIC_MCP_URL` override the matching panel fields when those fields are empty. `DEVFORGE_MCP_TOKEN` pins the local session token. `DEVFORGE_PROJECTS_ROOT` is recorded on the mode resource for the host.

Clients that cannot speak HTTP can use the stdio bridge after the server is listening:

```bash
node extensions/devforge-mcp/dist/stdio.js --url "$DEVFORGE_MCP_URL" --token "$DEVFORGE_MCP_TOKEN"
```

## Develop

Node 22 or newer.

```bash
npm install
npm run typecheck
npm test
npm run bundle
npm run package:vsix
npm run verify
```

`npm test` runs the extension unit tests (HTTP, Nomen JWT, loopback OAuth, path guard, panel, DevForge-Server client, SSH config, RBAC telemetry) and the client tests (Grok against a live server and a mock DevForge-Server, Codex and Claude adapters). `npm run verify` typechecks, tests, packages the `.vsix`, and checks that the archive contains the extension manifest, the activity-bar icon, and the extension, stdio, and standalone bundles.

Forgejo CI is `.forgejo/workflows/ci.yml`. Set the repository variable `DEVFORGE_RUNNER` to override the default `ubuntu-latest` runner.
