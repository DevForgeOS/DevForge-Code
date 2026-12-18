# DevForge MCP

Workbench MCP server for stock VS Code, Cursor, VSCodium, and `openvscode-server`.

Local mode listens on the loopback interface with a per-session bearer token. DevSpace mode checks RS256 Nomen access tokens (issuer, audience, scope, and workspace claim). Issuer, audience, scope, client id, and the public MCP URL are set in the **DevForge MCP** sidebar. Nothing in this package pins a host.

```bash
openvscode-server --install-extension devforge-mcp.vsix
```

See the repository README for build commands.
