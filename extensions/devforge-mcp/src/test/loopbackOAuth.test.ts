/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { authorizeWithLoopback } from '../auth/loopbackOAuth.ts';
import { LOOPBACK_HOST } from '../runtime/config.ts';

test('RFC 8252 loopback PKCE exchanges a code with the configured issuer', async () => {
	let seenChallenge = '';
	const issuer = await new Promise<http.Server>((resolve) => {
		const server = http.createServer((req, res) => {
			const url = new URL(req.url || '/', `http://${LOOPBACK_HOST}`);
			if (url.pathname === '/.well-known/openid-configuration') {
				const base = `http://${LOOPBACK_HOST}:${(server.address() as { port: number }).port}`;
				json(res, { authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks` });
				return;
			}
			if (url.pathname === '/authorize') {
				seenChallenge = url.searchParams.get('code_challenge') || '';
				const redirect = new URL(url.searchParams.get('redirect_uri') || '');
				redirect.searchParams.set('code', 'sample-code');
				redirect.searchParams.set('state', url.searchParams.get('state') || '');
				res.writeHead(302, { location: redirect.toString() });
				res.end();
				return;
			}
			if (url.pathname === '/token') {
				let body = '';
				req.on('data', chunk => { body += chunk; });
				req.on('end', () => {
					const form = new URLSearchParams(body);
					const expected = createHash('sha256').update(form.get('code_verifier') || '').digest('base64url');
					assert.equal(expected, seenChallenge);
					assert.equal(form.get('code'), 'sample-code');
					assert.equal(form.get('client_id'), 'devforge');
					json(res, { access_token: 'issued-token', token_type: 'Bearer', expires_in: 300, scope: 'devforge:mcp' });
				});
				return;
			}
			res.writeHead(404);
			res.end();
		});
		server.listen(0, LOOPBACK_HOST, () => resolve(server));
	});
	const port = (issuer.address() as { port: number }).port;
	try {
		const result = await authorizeWithLoopback({
			issuer: `http://${LOOPBACK_HOST}:${port}`,
			clientId: 'devforge',
			scope: 'devforge:mcp',
			audience: 'devforge',
			openUrl: async url => {
				const response = await fetch(url, { redirect: 'manual' });
				const location = response.headers.get('location');
				assert.ok(location);
				await fetch(location);
			}
		});
		assert.equal(result.accessToken, 'issued-token');
		assert.equal(result.tokenType, 'Bearer');
	} finally {
		await new Promise<void>(resolve => issuer.close(() => resolve()));
	}
});

function json(res: http.ServerResponse, body: unknown): void {
	const payload = JSON.stringify(body);
	res.writeHead(200, { 'content-type': 'application/json' });
	res.end(payload);
}
