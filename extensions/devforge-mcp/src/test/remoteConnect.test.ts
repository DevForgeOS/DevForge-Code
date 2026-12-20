/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startFixtureServer } from '../standalone.ts';
import { createRemoteBridge } from '../remote/remoteSession.ts';
import { DevForgeServerClient } from '../remote/serverClient.ts';
import { SshConfigManager } from '../remote/sshConfigManager.ts';
import { MemoryTokenVault, SERVER_TOKEN_KEY } from '../remote/tokenVault.ts';
import { parseConnectQuery } from '../remote/connectRemote.ts';
import { startMockDevForgeServer } from './devforgeServerFixture.ts';

test('DevForge-Server client discovers providers, stores tokens, refreshes, and lists DevSpaces', async () => {
	const mock = await startMockDevForgeServer();
	const vault = new MemoryTokenVault();
	try {
		const client = new DevForgeServerClient({ serverUrl: mock.url, vault });
		const discovery = await client.discover();
		assert.equal(discovery.health.brandName, 'DevForgeOS');
		assert.ok(discovery.providers.some(provider => provider.kind === 'nomen'));
		await client.signIn({
			openUrl: async url => {
				const response = await fetch(url, { redirect: 'manual' });
				const location = response.headers.get('location');
				assert.ok(location);
				await fetch(location);
			}
		});
		const stored = JSON.parse(await vault.get(SERVER_TOKEN_KEY) || '{}') as { accessToken?: string };
		assert.equal(stored.accessToken, mock.member.token);
		const me = await client.me();
		assert.equal(me.role, 'member');
		assert.equal(me.displayName, 'Member One');
		const spaces = await client.listDevSpaces();
		assert.equal(spaces[0]?.id, 'ds-1');
		const connect = await client.connect('ds-1');
		assert.match(connect.mcpUrl, /\/mcp\/ds-1\//);
		const refreshed = await client.refresh(mock.member.refreshToken);
		assert.equal(refreshed.accessToken, mock.member.token);
	} finally {
		await mock.close();
	}
});

test('SSH config manager writes a managed include without clobbering user hosts', () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-ssh-'));
	const sshDir = path.join(home, '.ssh');
	fs.mkdirSync(sshDir, { recursive: true });
	fs.writeFileSync(path.join(sshDir, 'config'), 'Host keep-me\n  HostName keep.example.test\n');
	const manager = new SshConfigManager({ homeDir: home });
	const keys = manager.writeKeyPair('ds-1');
	manager.storeCertificate(keys.certificatePath, 'ssh-ed25519-cert-v01@openssh.com AAAATESTCERT');
	manager.writeManagedHost({
		alias: manager.aliasFor('alpha', 'ds-1'),
		hostName: 'ds-1',
		user: 'devspace',
		identityFile: keys.privateKeyPath,
		certificateFile: keys.certificatePath,
		proxyCommand: 'shippin-bridge proxy ds-1'
	});
	const config = fs.readFileSync(path.join(sshDir, 'config'), 'utf8');
	assert.match(config, /^# >>> DevForgeOS managed\nInclude config\.d\/\*\.conf\n# <<< DevForgeOS managed/m);
	assert.match(config, /Host keep-me/);
	assert.match(config, /HostName keep.example.test/);
	const managed = fs.readFileSync(path.join(sshDir, 'config.d', 'devforge.conf'), 'utf8');
	assert.match(managed, /Host devforge-alpha-/);
	assert.equal(fs.statSync(keys.certificatePath).mode & 0o777, 0o600);
	assert.equal(fs.statSync(keys.privateKeyPath).mode & 0o777, 0o600);
	assert.deepEqual(parseConnectQuery('server=https%3A%2F%2Fdevforge.example&devspace=ds-1'), {
		server: 'https://devforge.example',
		devspace: 'ds-1'
	});
});

test('MCP telemetry tools return measurements for authorized callers and 403 permission text when denied', async () => {
	const mock = await startMockDevForgeServer();
	const vault = new MemoryTokenVault();
	await vault.store(SERVER_TOKEN_KEY, JSON.stringify({
		serverUrl: mock.url,
		accessToken: mock.member.token,
		refreshToken: mock.member.refreshToken,
		tokenType: 'Bearer',
		expiresAt: Date.now() + 300_000
	}));
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-telemetry-'));
	const remote = createRemoteBridge({ vault, serverUrl: () => mock.url });
	const server = await startFixtureServer({ mode: 'local', roots: [root], token: 'local-telemetry', remote });
	try {
		const init = await rpc(server.url, 'local-telemetry', {
			jsonrpc: '2.0', id: 1, method: 'initialize',
			params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'grok', version: '1.0.0' } }
		});
		await rpc(server.url, 'local-telemetry', { jsonrpc: '2.0', method: 'notifications/initialized' }, init.session);
		const tools = await rpc(server.url, 'local-telemetry', { jsonrpc: '2.0', id: 2, method: 'tools/list' }, init.session);
		const names = ((tools.json.result as { tools: { name: string }[] }).tools).map(tool => tool.name);
		for (const required of ['devforge.measurements.summary', 'devforge.measurements.series', 'devforge.optimization.recommendations', 'devforge.optimization.apply', 'devforge.remote.list', 'devforge.remote.connect']) {
			assert.ok(names.includes(required), required);
		}
		const allowed = await rpc(server.url, 'local-telemetry', {
			jsonrpc: '2.0', id: 3, method: 'tools/call',
			params: { name: 'devforge.measurements.summary', arguments: { scope: 'self', window: '1h' } }
		}, init.session);
		const allowedResult = allowed.json.result as { isError: boolean; structuredContent: { recommendations: unknown[] } };
		assert.equal(allowedResult.isError, false);
		assert.equal(allowedResult.structuredContent.recommendations.length, 1);
		const denied = await rpc(server.url, 'local-telemetry', {
			jsonrpc: '2.0', id: 4, method: 'tools/call',
			params: { name: 'devforge.measurements.summary', arguments: { scope: 'fleet', window: '1h' } }
		}, init.session);
		const deniedResult = denied.json.result as { isError: boolean; structuredContent: { error: string } };
		assert.equal(deniedResult.isError, true);
		assert.match(deniedResult.structuredContent.error, /measurements:fleet/);
		const listed = await rpc(server.url, 'local-telemetry', {
			jsonrpc: '2.0', id: 5, method: 'tools/call',
			params: { name: 'devforge.remote.list', arguments: {} }
		}, init.session);
		assert.equal((listed.json.result as { isError: boolean }).isError, false);
	} finally {
		await server.close();
		await mock.close();
	}
});

async function rpc(url: string, token: string, body: unknown, session?: string): Promise<{ status: number; session?: string; json: Record<string, unknown> }> {
	const response = await fetch(url, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream',
			authorization: `Bearer ${token}`,
			...(session ? { 'mcp-session-id': session } : {})
		},
		body: JSON.stringify(body)
	});
	const text = await response.text();
	return { status: response.status, session: response.headers.get('mcp-session-id') || undefined, json: text ? JSON.parse(text) as Record<string, unknown> : {} };
}
