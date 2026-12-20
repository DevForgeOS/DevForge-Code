/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import { LOOPBACK_HOST } from '../runtime/config.ts';

export interface ServerSignInOptions {
	readonly serverUrl: string;
	readonly loginPath: string;
	readonly providerId?: string;
	readonly fetchImpl?: typeof fetch;
	readonly openUrl: (url: string) => PromiseLike<unknown> | void;
	readonly timeoutMs?: number;
}

export interface ServerTokenSet {
	readonly accessToken: string;
	readonly refreshToken?: string;
	readonly expiresIn?: number;
	readonly tokenType: string;
}

export class ServerSignInError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ServerSignInError';
	}
}

/**
 * RFC 8252 loopback PKCE against a DevForge-Server login URL.
 * Works for Nomen (`/auth/nomen/login`) and standalone OIDC (`/auth/oidc/login`).
 */
export async function signInWithLoopback(options: ServerSignInOptions): Promise<ServerTokenSet> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const serverUrl = normalizeServerUrl(options.serverUrl);
	const verifier = randomBytes(32).toString('base64url');
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	const state = randomBytes(16).toString('base64url');
	const redirect = await listenForCode(state, options.timeoutMs ?? 120_000);
	const login = new URL(options.loginPath, serverUrl.endsWith('/') ? serverUrl : `${serverUrl}/`);
	login.searchParams.set('redirect_uri', redirect.redirectUri);
	login.searchParams.set('code_challenge', challenge);
	login.searchParams.set('code_challenge_method', 'S256');
	login.searchParams.set('state', state);
	login.searchParams.set('response_type', 'code');
	if (options.providerId) {
		login.searchParams.set('provider', options.providerId);
	}
	await options.openUrl(login.toString());
	const callback = await redirect.takeCallback();
	if (callback.accessToken) {
		return {
			accessToken: callback.accessToken,
			tokenType: callback.tokenType || 'Bearer',
			...(callback.refreshToken ? { refreshToken: callback.refreshToken } : {}),
			...(typeof callback.expiresIn === 'number' ? { expiresIn: callback.expiresIn } : {})
		};
	}
	if (!callback.code) {
		throw new ServerSignInError('authorization response missing code');
	}
	return exchangeCode(fetchImpl, serverUrl, {
		code: callback.code,
		redirectUri: redirect.redirectUri,
		verifier
	});
}

export function normalizeServerUrl(value: string): string {
	const trimmed = value.trim().replace(/\/+$/, '');
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new ServerSignInError('DevForge-Server URL must be an http(s) URL');
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new ServerSignInError('DevForge-Server URL must be an http(s) URL');
	}
	if (!parsed.host) {
		throw new ServerSignInError('DevForge-Server URL must include a host');
	}
	return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
}

async function exchangeCode(fetchImpl: typeof fetch, serverUrl: string, input: { code: string; redirectUri: string; verifier: string }): Promise<ServerTokenSet> {
	const jsonResponse = await fetchImpl(`${serverUrl}/api/v1/auth/token`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', accept: 'application/json' },
		body: JSON.stringify({
			grant_type: 'authorization_code',
			grantType: 'authorization_code',
			code: input.code,
			redirect_uri: input.redirectUri,
			redirectUri: input.redirectUri,
			code_verifier: input.verifier,
			codeVerifier: input.verifier
		})
	});
	if (jsonResponse.ok) {
		return readTokenSet(await jsonResponse.json());
	}
	const form = new URLSearchParams({
		grant_type: 'authorization_code',
		code: input.code,
		redirect_uri: input.redirectUri,
		code_verifier: input.verifier
	});
	const formResponse = await fetchImpl(`${serverUrl}/api/v1/auth/token`, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
		body: form
	});
	if (!formResponse.ok) {
		throw new ServerSignInError(`token endpoint returned ${formResponse.status}`);
	}
	return readTokenSet(await formResponse.json());
}

export function readTokenSet(value: unknown): ServerTokenSet {
	const body = asRecord(value);
	const accessToken = stringField(body, 'access_token') || stringField(body, 'accessToken');
	if (!accessToken) {
		throw new ServerSignInError('token response missing access_token');
	}
	const refreshToken = stringField(body, 'refresh_token') || stringField(body, 'refreshToken');
	const expiresIn = numberField(body, 'expires_in') ?? numberField(body, 'expiresIn');
	return {
		accessToken,
		tokenType: stringField(body, 'token_type') || stringField(body, 'tokenType') || 'Bearer',
		...(refreshToken ? { refreshToken } : {}),
		...(typeof expiresIn === 'number' ? { expiresIn } : {})
	};
}

interface CallbackResult {
	readonly code?: string;
	readonly accessToken?: string;
	readonly refreshToken?: string;
	readonly expiresIn?: number;
	readonly tokenType?: string;
}

function listenForCode(expectedState: string, timeoutMs: number): Promise<{ redirectUri: string; takeCallback: () => Promise<CallbackResult> }> {
	return new Promise((resolve, reject) => {
		let settled = false;
		let deliver: (value: CallbackResult) => void = () => undefined;
		let fail: (error: Error) => void = () => undefined;
		const callback = new Promise<CallbackResult>((resolveCode, rejectCode) => {
			deliver = resolveCode;
			fail = rejectCode;
		});
		callback.catch(() => undefined);
		const server = http.createServer((req, res) => {
			const url = new URL(req.url || '/', `http://${LOOPBACK_HOST}`);
			const complete = (status: number, body: string, error?: Error, value?: CallbackResult) => {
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
			const state = url.searchParams.get('state');
			if (error || state !== expectedState) {
				complete(400, '<!DOCTYPE html><html><body><p>DevForgeOS authorization failed. You can close this window.</p></body></html>', new ServerSignInError(error || 'authorization response failed state check'));
				return;
			}
			const accessToken = url.searchParams.get('access_token') || undefined;
			const code = url.searchParams.get('code') || undefined;
			if (!accessToken && !code) {
				complete(400, '<!DOCTYPE html><html><body><p>DevForgeOS authorization failed. You can close this window.</p></body></html>', new ServerSignInError('authorization response missing code'));
				return;
			}
			const expiresRaw = url.searchParams.get('expires_in');
			complete(200, '<!DOCTYPE html><html><body><p>DevForgeOS connected. You can close this window.</p></body></html>', undefined, {
				...(code ? { code } : {}),
				...(accessToken ? { accessToken } : {}),
				...(url.searchParams.get('refresh_token') ? { refreshToken: url.searchParams.get('refresh_token') || undefined } : {}),
				...(expiresRaw && Number.isFinite(Number(expiresRaw)) ? { expiresIn: Number(expiresRaw) } : {}),
				...(url.searchParams.get('token_type') ? { tokenType: url.searchParams.get('token_type') || undefined } : {})
			});
		});
		const timer = setTimeout(() => failCode(new ServerSignInError('authorization timed out')), timeoutMs);
		function failCode(error: Error): void {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			server.close();
			fail(error);
		}
		function succeed(value: CallbackResult): void {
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
				const error = new ServerSignInError('loopback listener failed');
				failCode(error);
				reject(error);
				return;
			}
			resolve({ redirectUri: `http://${LOOPBACK_HOST}:${address.port}/callback`, takeCallback: () => callback });
		});
	});
}

function asRecord(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return {};
	}
	return value as Record<string, unknown>;
}

function stringField(body: Record<string, unknown>, key: string): string | undefined {
	const value = body[key];
	return typeof value === 'string' && value ? value : undefined;
}

function numberField(body: Record<string, unknown>, key: string): number | undefined {
	const value = body[key];
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
