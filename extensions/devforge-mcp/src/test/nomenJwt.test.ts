/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import test from 'node:test';
import { NomenTokenError, verifyNomenAccessToken } from '../auth/nomenJwt.ts';
import { rsaIssuer } from './support.ts';

const issuer = 'https://auth.example.test/realms/dev';
const now = 1_700_000_000;

function claims(extra: Record<string, unknown> = {}): Record<string, unknown> {
	return { iss: issuer, aud: 'devforge', sub: 'user-1', scope: 'openid devforge:mcp', exp: now + 600, iat: now, ...extra };
}

test('accepts a signed Nomen token with audience and scope', () => {
	const keys = rsaIssuer();
	const verified = verifyNomenAccessToken(keys.token(claims({ workspace: '/projects/app' })), {
		issuer, audience: 'devforge', scope: 'devforge:mcp', jwks: keys.jwks, now
	});
	assert.equal(verified.subject, 'user-1');
	assert.equal(verified.workspace, '/projects/app');
});

test('rejects alg none, bad signature, audience, scope, and expiry', () => {
	const keys = rsaIssuer();
	const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
	const payload = Buffer.from(JSON.stringify(claims())).toString('base64url');
	assert.throws(() => verifyNomenAccessToken(`${header}.${payload}.`, { issuer, audience: 'devforge', scope: 'devforge:mcp', jwks: keys.jwks, now }), NomenTokenError);
	const forged = keys.token(claims());
	const parts = forged.split('.');
	parts[2] = Buffer.from('nope').toString('base64url');
	assert.throws(() => verifyNomenAccessToken(parts.join('.'), { issuer, audience: 'devforge', scope: 'devforge:mcp', jwks: keys.jwks, now }), /bad signature/);
	assert.throws(() => verifyNomenAccessToken(keys.token(claims({ aud: 'other' })), { issuer, audience: 'devforge', scope: 'devforge:mcp', jwks: keys.jwks, now }), /audience/);
	assert.throws(() => verifyNomenAccessToken(keys.token(claims({ scope: 'openid' })), { issuer, audience: 'devforge', scope: 'devforge:mcp', jwks: keys.jwks, now }), /scope/);
	assert.throws(() => verifyNomenAccessToken(keys.token(claims({ exp: now - 10 })), { issuer, audience: 'devforge', scope: 'devforge:mcp', jwks: keys.jwks, now }), /expired/);
	assert.throws(() => verifyNomenAccessToken(keys.token(claims({ iss: 'https://evil.example' })), { issuer, audience: 'devforge', scope: 'devforge:mcp', jwks: keys.jwks, now }), /issuer/);
});
