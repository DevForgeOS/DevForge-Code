# DevForgeOS

Workbench MCP server and remote DevSpace connector for stock VS Code, Cursor, VSCodium, and `openvscode-server`.

Local mode listens on the loopback interface with a per-session bearer token. DevSpace mode checks RS256 Nomen access tokens (issuer, audience, scope, and workspace claim). Issuer, audience, scope, client id, the public MCP URL, and the DevForge-Server URL are set in the **DevForgeOS** sidebar. Nothing in this package pins a host.

Connect to DevForge-Server from the sidebar: enter the server URL, complete browser sign-in, then pick a remote DevSpace. **Connect Remote** writes a managed SSH host and a short-lived certificate. **Open in Browser (DevForgeOS)** opens the hosted IDE. **Copy AI Client Config** fills the remote `/mcp/{id}/` URL and a fresh token.

```bash
openvscode-server --install-extension devforge-mcp.vsix
```

See the repository README for build commands.
