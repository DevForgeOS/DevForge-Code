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
import { startFixtureServer } from '../../../extensions/devforge-mcp/src/standalone.ts';
import { createRemoteBridge } from '../../../extensions/devforge-mcp/src/remote/remoteSession.ts';
import { MemoryTokenVault, SERVER_TOKEN_KEY } from '../../../extensions/devforge-mcp/src/remote/tokenVault.ts';
import { startMockDevForgeServer } from '../../../extensions/devforge-mcp/src/test/devforgeServerFixture.ts';
import { connectDevForge, loadManifest } from '../src/plugin.ts';

test('Grok plugin reads DevForgeOS telemetry and surfaces RBAC denials', async () => {
	const mock = await startMockDevForgeServer();
	const vault = new MemoryTokenVault();
	await vault.store(SERVER_TOKEN_KEY, JSON.stringify({
		serverUrl: mock.url,
		accessToken: mock.admin.token,
		refreshToken: mock.admin.refreshToken,
		tokenType: 'Bearer',
		expiresAt: Date.now() + 300_000
	}));
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-grok-telemetry-'));
	const server = await startFixtureServer({
		mode: 'local',
		roots: [root],
		token: 'grok-telemetry',
		remote: createRemoteBridge({ vault, serverUrl: () => mock.url })
	});
	try {
		const manifest = loadManifest(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin.manifest.json'));
		assert.equal(manifest.contract, 'devforge.client.v1');
		const session = await connectDevForge({ mode: 'local', mcpUrl: server.url, token: 'grok-telemetry' });
		const tools = await session.listTools();
		const names = tools.map(tool => tool.name);
		assert.ok(names.includes('devforge.measurements.summary'));
		assert.ok(names.includes('devforge.remote.list'));
		const summary = await session.callTool('devforge.measurements.summary', { scope: 'fleet', window: '24h' });
		assert.equal(summary.isError, false);
		assert.match(summary.text, /stop_idle/);
		const series = await session.callTool('devforge.measurements.series', { scope: 'org', window: '1h', devspaceId: 'ds-1' });
		assert.equal(series.isError, false);
		const listed = await session.callTool('devforge.remote.list', {});
		assert.equal(listed.isError, false);
		await session.close();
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
	const deniedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-grok-denied-'));
	const deniedServer = await startFixtureServer({
		mode: 'local',
		roots: [deniedRoot],
		token: 'grok-denied',
		remote: createRemoteBridge({ vault: deniedVault, serverUrl: () => mock.url })
	});
	try {
		const session = await connectDevForge({ mode: 'local', mcpUrl: deniedServer.url, token: 'grok-denied' });
		const denied = await session.callTool('devforge.measurements.summary', { scope: 'fleet', window: '1h' });
		assert.equal(denied.isError, true);
		assert.match(denied.text, /measurements:fleet/);
		await session.close();
	} finally {
		await deniedServer.close();
		await mock.close();
	}
});
