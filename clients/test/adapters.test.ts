/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderClaudeSetup, claudeAddCommand } from '../claude/src/setup.ts';
import { renderCodexSetup } from '../codex/src/setup.ts';
import { LOOPBACK_HOST } from '../../extensions/devforge-mcp/src/runtime/config.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

test('Codex and Claude manifests match the Grok contract', () => {
	const grok = JSON.parse(readFileSync(path.join(here, '..', 'grok', 'plugin.manifest.json'), 'utf8')) as { contract: string; transport: string; brand: string; toolGroups: string[] };
	const codex = JSON.parse(readFileSync(path.join(here, '..', 'codex', 'adapter.manifest.json'), 'utf8')) as { contract: string; transport: string; client: string; brand: string; toolGroups: string[] };
	const claude = JSON.parse(readFileSync(path.join(here, '..', 'claude', 'adapter.manifest.json'), 'utf8')) as { contract: string; transport: string; client: string; brand: string; toolGroups: string[] };
	assert.equal(codex.contract, grok.contract);
	assert.equal(claude.contract, grok.contract);
	assert.equal(codex.transport, grok.transport);
	assert.equal(claude.transport, grok.transport);
	assert.equal(codex.client, 'codex');
	assert.equal(claude.client, 'claude');
	assert.equal(grok.brand, 'DevForgeOS');
	assert.equal(codex.brand, 'DevForgeOS');
	assert.equal(claude.brand, 'DevForgeOS');
	assert.ok(grok.toolGroups.includes('telemetry'));
	assert.ok(codex.toolGroups.includes('remote'));
	const profile = { mode: 'local' as const, mcpUrl: `http://${LOOPBACK_HOST}:9/mcp`, token: 'abc' };
	assert.match(renderCodexSetup('codex', profile).body, /mcp_servers\.devforge/);
	assert.match(renderClaudeSetup('claude', profile).filename, /claude/);
	assert.match(claudeAddCommand(profile), /--transport http/);
});
