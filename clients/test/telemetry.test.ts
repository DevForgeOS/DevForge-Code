/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startFixtureServer } from '../../extensions/devforge-mcp/src/standalone.ts';
import { createRemoteBridge } from '../../extensions/devforge-mcp/src/remote/remoteSession.ts';
import { MemoryTokenVault, SERVER_TOKEN_KEY } from '../../extensions/devforge-mcp/src/remote/tokenVault.ts';
import { startMockDevForgeServer } from '../../extensions/devforge-mcp/src/test/devforgeServerFixture.ts';
import { renderClaudeSetup } from '../claude/src/setup.ts';
import { renderCodexSetup } from '../codex/src/setup.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

test('Codex and Claude register DevForgeOS telemetry groups and MCP enforces RBAC', async () => {
	const mock = await startMockDevForgeServer();
	const vault = new MemoryTokenVault();
	await vault.store(SERVER_TOKEN_KEY, JSON.stringify({
		serverUrl: mock.url,
		accessToken: mock.admin.token,
		refreshToken: mock.admin.refreshToken,
		tokenType: 'Bearer',
		expiresAt: Date.now() + 300_000
	}));
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-adapter-telemetry-'));
	const server = await startFixtureServer({
		mode: 'local',
		roots: [root],
		token: 'adapter-telemetry',
		remote: createRemoteBridge({ vault, serverUrl: () => mock.url })
	});
	try {
		const profile = { mode: 'devspace' as const, mcpUrl: `${mock.url}/mcp/ds-1/`, token: mock.admin.token };
		assert.match(renderCodexSetup('codex', profile).body, /telemetry remote/);
		assert.match(renderCodexSetup('codex', profile).body, /DevForgeOS/);
		const claude = JSON.parse(renderClaudeSetup('claude', profile).body) as { brand: string; toolGroups: string[]; mcpServers: { devforge: { url: string } } };
		assert.equal(claude.brand, 'DevForgeOS');
		assert.ok(claude.toolGroups.includes('telemetry'));
		assert.equal(claude.mcpServers.devforge.url, profile.mcpUrl);
		for (const client of ['codex', 'claude'] as const) {
			const manifest = JSON.parse(fs.readFileSync(path.join(here, '..', client, 'adapter.manifest.json'), 'utf8')) as { brand: string; toolGroups: string[] };
			assert.equal(manifest.brand, 'DevForgeOS');
			assert.ok(manifest.toolGroups.includes('remote'));
		}
		const allowed = await callTool(server.url, 'adapter-telemetry', 'devforge.measurements.summary', { scope: 'org', window: '24h', orgId: 'org-1' });
		assert.equal(allowed.isError, false);
	} finally {
		await server.close();
	}

	const deniedVault = new MemoryTokenVault();
	await deniedVault.store(SERVER_TOKEN_KEY, JSON.stringify({
		serverUrl: mock.url,
		accessToken: mock.viewer.token,
		refreshToken: mock.viewer.refreshToken,
		tokenType: 'Bearer',
		expiresAt: Date.now() + 300_000
	}));
	const deniedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-adapter-denied-'));
	const deniedServer = await startFixtureServer({
		mode: 'local',
		roots: [deniedRoot],
		token: 'adapter-denied',
		remote: createRemoteBridge({ vault: deniedVault, serverUrl: () => mock.url })
	});
	try {
		const denied = await callTool(deniedServer.url, 'adapter-denied', 'devforge.optimization.apply', { devspaceId: 'ds-1', action: 'stop_idle' });
		assert.equal(denied.isError, true);
		assert.match(denied.text, /devspaces:operate/);
	} finally {
		await deniedServer.close();
		await mock.close();
	}
});

async function callTool(mcpUrl: string, token: string, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
	const init = await fetch(mcpUrl, {
		method: 'POST',
		headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${token}` },
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'codex', version: '1' } } })
	});
	const session = init.headers.get('mcp-session-id') || '';
	await fetch(mcpUrl, {
		method: 'POST',
		headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'mcp-session-id': session },
		body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
	});
	const response = await fetch(mcpUrl, {
		method: 'POST',
		headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-session-id': session },
		body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } })
	});
	const payload = await response.json() as { result: { isError: boolean; content: { text: string }[] } };
	return { isError: payload.result.isError, text: payload.result.content[0]?.text || '' };
}
