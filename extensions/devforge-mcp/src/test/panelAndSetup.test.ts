/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import test from 'node:test';
import { claudeAddCommand, renderClientSetup } from '../setup/clientSetup.ts';
import { LOOPBACK_HOST, readEffectiveConfig } from '../runtime/config.ts';
import { formatStatusText } from '../ui/statusText.ts';
import { escapeHtml, reducePanel, renderPanelHtml, type PanelState } from '../ui/panelModel.ts';
import { runStdioBridge } from '../stdioBridge.ts';
import { PassThrough } from 'node:stream';

const state: PanelState = {
	launchMode: 'local',
	mode: 'host',
	running: true,
	sessions: 1,
	endpoint: `http://${LOOPBACK_HOST}:8095/mcp`,
	issuer: '',
	audience: 'devforge',
	scope: 'devforge:mcp',
	clientId: 'devforge',
	publicMcpUrl: '',
	groups: { workspace: true, editor: true, terminal: false, git: true, ui: true, telemetry: true, remote: true },
	audit: [],
	message: '',
	serverUrl: '',
	recentServers: [],
	signedIn: false,
	displayName: '',
	email: '',
	role: '',
	orgName: '',
	brandName: 'DevForgeOS',
	devspaces: [],
	remoteMessage: ''
};

test('panel state and status text stay UI-driven', () => {
	const next = reducePanel(state, { type: 'setMode', mode: 'devspace' });
	assert.equal(next.mode, 'devspace');
	const html = renderPanelHtml({ ...next, issuer: '<script>' }, 'nonce');
	assert.equal(html.includes('<script nonce="nonce">'), true);
	assert.equal(html.includes('&lt;script&gt;'), true);
	assert.equal(escapeHtml(`"'<>&`), '&quot;&#39;&lt;&gt;&amp;');
	assert.equal(formatStatusText({ mode: 'devspace', running: false, sessions: 0 }), '$(server) DevForgeOS DevSpace · MCP Stopped · 0');
	assert.match(html, /Connect to DevForge Server/);
	assert.match(html, /DevForgeOS/);
	const config = readEffectiveConfig({
		enabled: true,
		modeSetting: 'host',
		port: 8095,
		issuer: '',
		audience: '',
		scope: '',
		clientId: '',
		publicMcpUrl: '',
		groups: { workspace: true, editor: true, terminal: true, git: true, ui: true, telemetry: true, remote: true }
	}, { DEVFORGE_MODE: 'devspace', NOMEN_ISSUER: 'https://auth.example.test' });
	assert.equal(config.mode, 'devspace');
	assert.equal(config.issuer, 'https://auth.example.test');
	assert.equal(config.hostBind, LOOPBACK_HOST);
});

test('client setup documents share one contract', () => {
	const profile = { mode: 'local' as const, mcpUrl: `http://${LOOPBACK_HOST}:8095/mcp`, token: 'secret' };
	const grok = JSON.parse(renderClientSetup('grok', profile).body) as { contract: string; authorization: string; instructions: string };
	const claude = JSON.parse(renderClientSetup('claude', profile).body) as { mcpServers: { devforge: { url: string; headers: { Authorization: string } } } };
	const codex = renderClientSetup('codex', profile).body;
	assert.equal(grok.contract, 'devforge.client.v1');
	assert.equal(grok.authorization, 'Bearer secret');
	assert.match(grok.instructions, /devforge_diagnostics/);
	assert.equal((grok as { brand?: string }).brand, 'DevForgeOS');
	assert.equal(claude.mcpServers.devforge.url, profile.mcpUrl);
	assert.equal(claude.mcpServers.devforge.headers.Authorization, 'Bearer secret');
	assert.match(codex, new RegExp(`url = "http://${LOOPBACK_HOST.replace(/\./g, '\\.')}:8095/mcp"`));
	assert.match(claudeAddCommand(profile), /claude mcp add --transport http/);
	const hosted = JSON.parse(renderClientSetup('grok', { mode: 'devspace', mcpUrl: 'https://ide.example.test/mcp', issuer: 'https://auth.example.test', audience: 'devforge', scope: 'devforge:mcp', clientId: 'devforge' }).body) as { oauth: { issuer: string } };
	assert.equal(hosted.oauth.issuer, 'https://auth.example.test');
});

test('stdio bridge forwards initialize to the HTTP server', async () => {
	const input = new PassThrough();
	const output = new PassThrough();
	const chunks: string[] = [];
	output.on('data', chunk => chunks.push(chunk.toString()));
	const done = runStdioBridge({
		url: `http://${LOOPBACK_HOST}/mcp`,
		token: 't',
		input,
		output,
		fetchImpl: async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), {
			status: 200,
			headers: { 'content-type': 'application/json', 'mcp-session-id': 's1' }
		})
	});
	input.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }) + '\n');
	await done;
	assert.match(chunks.join(''), /"ok":true/);
});
