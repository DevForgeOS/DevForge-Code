/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import { LOOPBACK_HOST } from '../runtime/config.ts';

export interface LoopbackOAuthOptions {
	readonly issuer: string;
	readonly clientId: string;
	readonly scope: string;
	readonly audience?: string;
	readonly fetchImpl?: typeof fetch;
	readonly openUrl: (url: string) => PromiseLike<unknown> | void;
	readonly timeoutMs?: number;
}

export interface LoopbackOAuthResult {
	readonly accessToken: string;
	readonly tokenType: string;
	readonly expiresIn?: number;
	readonly scope?: string;
}

interface DiscoveryDocument {
	readonly authorization_endpoint?: string;
	readonly token_endpoint?: string;
}

export class OAuthFlowError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'OAuthFlowError';
	}
}

/**
 * OAuth 2.1 authorization-code + PKCE on an ephemeral loopback port (RFC 8252).
 * The issuer is whatever the operator configured in the panel or NOMEN_ISSUER.
 */
export async function authorizeWithLoopback(options: LoopbackOAuthOptions): Promise<LoopbackOAuthResult> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const issuer = options.issuer.replace(/\/+$/, '');
	if (!issuer || !options.clientId || !options.scope) {
		throw new OAuthFlowError('issuer, client id, and scope are required');
	}
	const discovery = await readDiscovery(fetchImpl, issuer);
	const verifier = randomBytes(32).toString('base64url');
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	const state = randomBytes(16).toString('base64url');
	const redirect = await listenForCode(state, options.timeoutMs ?? 120_000);
	const authorize = new URL(discovery.authorization_endpoint);
	authorize.searchParams.set('response_type', 'code');
	authorize.searchParams.set('client_id', options.clientId);
	authorize.searchParams.set('redirect_uri', redirect.redirectUri);
	authorize.searchParams.set('scope', options.scope);
	authorize.searchParams.set('state', state);
	authorize.searchParams.set('code_challenge', challenge);
	authorize.searchParams.set('code_challenge_method', 'S256');
	if (options.audience) {
		authorize.searchParams.set('resource', options.audience);
	}
	await options.openUrl(authorize.toString());
	const code = await redirect.takeCode();
	const body = new URLSearchParams({
		grant_type: 'authorization_code',
		code,
		redirect_uri: redirect.redirectUri,
		client_id: options.clientId,
		code_verifier: verifier
	});
	if (options.audience) {
		body.set('resource', options.audience);
	}
	const tokenResponse = await fetchImpl(discovery.token_endpoint, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
		body
	});
	if (!tokenResponse.ok) {
		throw new OAuthFlowError(`token endpoint returned ${tokenResponse.status}`);
	}
	const token = await tokenResponse.json() as { access_token?: string; token_type?: string; expires_in?: number; scope?: string };
	if (!token.access_token) {
		throw new OAuthFlowError('token response missing access_token');
	}
	return {
		accessToken: token.access_token,
		tokenType: token.token_type || 'Bearer',
		...(typeof token.expires_in === 'number' ? { expiresIn: token.expires_in } : {}),
		...(token.scope ? { scope: token.scope } : {})
	};
}

async function readDiscovery(fetchImpl: typeof fetch, issuer: string): Promise<{ authorization_endpoint: string; token_endpoint: string }> {
	const response = await fetchImpl(`${issuer}/.well-known/openid-configuration`);
	if (!response.ok) {
		throw new OAuthFlowError(`discovery failed (${response.status})`);
	}
	const document = await response.json() as DiscoveryDocument;
	if (!document.authorization_endpoint || !document.token_endpoint) {
		throw new OAuthFlowError('discovery document is incomplete');
	}
	return {
		authorization_endpoint: document.authorization_endpoint,
		token_endpoint: document.token_endpoint
	};
}

function listenForCode(expectedState: string, timeoutMs: number): Promise<{ redirectUri: string; takeCode: () => Promise<string> }> {
	return new Promise((resolve, reject) => {
		let settled = false;
		let deliver: (value: string) => void = () => undefined;
		let fail: (error: Error) => void = () => undefined;
		const code = new Promise<string>((resolveCode, rejectCode) => {
			deliver = resolveCode;
			fail = rejectCode;
		});
		code.catch(() => undefined);
		const server = http.createServer((req, res) => {
			const url = new URL(req.url || '/', `http://${LOOPBACK_HOST}`);
			const complete = (status: number, body: string, error?: Error, value?: string) => {
				res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
				res.end(body, () => {
					if (error) {
						failCode(error);
					} else if (value) {
						succeed(value);
					}
				});
			};
			if (url.pathname !== '/callback') {
				res.writeHead(404, { 'content-type': 'text/plain' });
				res.end('not found');
				return;
			}
			const error = url.searchParams.get('error');
			const authCode = url.searchParams.get('code');
			const state = url.searchParams.get('state');
			if (error || !authCode || state !== expectedState) {
				complete(400, '<!DOCTYPE html><html><body><p>DevForge authorization failed. You can close this window.</p></body></html>', new OAuthFlowError(error || 'authorization response failed state or code check'));
				return;
			}
			complete(200, '<!DOCTYPE html><html><body><p>DevForge connected. You can close this window.</p></body></html>', undefined, authCode);
		});
		const timer = setTimeout(() => failCode(new OAuthFlowError('authorization timed out')), timeoutMs);
		function failCode(error: Error): void {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			server.close();
			fail(error);
		}
		function succeed(value: string): void {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			server.close();
			deliver(value);
		}
		server.on('error', err => {
			failCode(err);
			reject(err);
		});
		server.listen(0, LOOPBACK_HOST, () => {
			if (settled) {
				return;
			}
			const address = server.address();
			if (!address || typeof address === 'string') {
				const error = new OAuthFlowError('loopback listener failed');
				failCode(error);
				reject(error);
				return;
			}
			resolve({ redirectUri: `http://${LOOPBACK_HOST}:${address.port}/callback`, takeCode: () => code });
		});
	});
}
