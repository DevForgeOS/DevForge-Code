/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { createPublicKey, createVerify, type JsonWebKey } from 'node:crypto';

export interface JwksDocument {
	readonly keys: readonly JsonWebKey[];
}

export interface NomenClaims {
	readonly subject: string;
	readonly workspace?: string;
	readonly scope: string;
	readonly audience: readonly string[];
	readonly issuer: string;
	readonly expiresAt: number;
}

export class NomenTokenError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'NomenTokenError';
	}
}

export interface VerifyNomenOptions {
	readonly issuer: string;
	readonly audience: string;
	readonly scope: string;
	readonly jwks: JwksDocument;
	readonly now?: number;
}

export function verifyNomenAccessToken(token: string, options: VerifyNomenOptions): NomenClaims {
	const parts = token.split('.');
	if (parts.length !== 3 || parts.some(part => part.length === 0)) {
		throw new NomenTokenError('malformed token');
	}
	let header: { alg?: string; kid?: string };
	let payload: Record<string, unknown>;
	try {
		header = JSON.parse(decodeBase64Url(parts[0]).toString('utf8')) as { alg?: string; kid?: string };
		payload = JSON.parse(decodeBase64Url(parts[1]).toString('utf8')) as Record<string, unknown>;
	} catch {
		throw new NomenTokenError('malformed token');
	}
	if (header.alg !== 'RS256') {
		throw new NomenTokenError('unsupported alg');
	}
	const jwk = selectKey(options.jwks, header.kid);
	const key = createPublicKey({ key: jwk as JsonWebKey, format: 'jwk' });
	const verifier = createVerify('RSA-SHA256');
	verifier.update(`${parts[0]}.${parts[1]}`);
	verifier.end();
	if (!verifier.verify(key, decodeBase64Url(parts[2]))) {
		throw new NomenTokenError('bad signature');
	}

	const now = options.now ?? Math.floor(Date.now() / 1000);
	const exp = asNumber(payload.exp);
	const nbf = payload.nbf === undefined ? undefined : asNumber(payload.nbf);
	if (exp === undefined || exp <= now) {
		throw new NomenTokenError('expired');
	}
	if (nbf !== undefined && nbf > now) {
		throw new NomenTokenError('not yet valid');
	}
	const issuer = asString(payload.iss);
	if (!issuer || !sameIssuer(issuer, options.issuer)) {
		throw new NomenTokenError('issuer');
	}
	const audience = asAudience(payload.aud);
	if (!audience.includes(options.audience)) {
		throw new NomenTokenError('audience');
	}
	const scope = asScope(payload);
	if (!scope.split(/\s+/).filter(Boolean).includes(options.scope)) {
		throw new NomenTokenError('scope');
	}
	const subject = asString(payload.sub);
	if (!subject) {
		throw new NomenTokenError('subject');
	}
	const workspace = asString(payload.workspace);
	return {
		subject,
		scope,
		audience,
		issuer,
		expiresAt: exp,
		...(workspace ? { workspace } : {})
	};
}

export async function resolveJwksUrl(issuer: string, fetchImpl: typeof fetch): Promise<string> {
	const base = issuer.replace(/\/+$/, '');
	try {
		const response = await fetchImpl(`${base}/.well-known/openid-configuration`);
		if (response.ok) {
			const document = await response.json() as { jwks_uri?: string };
			if (document.jwks_uri) {
				return document.jwks_uri;
			}
		}
	} catch {
		// Fall through to the conventional JWKS path when discovery is unreachable.
	}
	return `${base}/.well-known/jwks.json`;
}

export class JwksCache {
	private document: JwksDocument | undefined;
	private fetchedAt = 0;
	private readonly url: string;
	private readonly ttlMs: number;
	private readonly fetchImpl: typeof fetch;

	constructor(url: string, ttlMs: number, fetchImpl: typeof fetch) {
		this.url = url;
		this.ttlMs = ttlMs;
		this.fetchImpl = fetchImpl;
	}

	async get(): Promise<JwksDocument> {
		if (this.document && Date.now() - this.fetchedAt < this.ttlMs) {
			return this.document;
		}
		const response = await this.fetchImpl(this.url);
		if (!response.ok) {
			throw new NomenTokenError(`jwks fetch failed (${response.status})`);
		}
		const body = await response.json() as JwksDocument;
		if (!body || !Array.isArray(body.keys)) {
			throw new NomenTokenError('jwks document is invalid');
		}
		this.document = body;
		this.fetchedAt = Date.now();
		return body;
	}
}

function selectKey(document: JwksDocument, kid: string | undefined): JsonWebKey {
	const keys = document.keys.filter(key => key.kty === 'RSA' && (key.use === undefined || key.use === 'sig'));
	const chosen = kid ? keys.find(key => key.kid === kid) : keys.length === 1 ? keys[0] : undefined;
	if (!chosen || !chosen.n || !chosen.e) {
		throw new NomenTokenError('jwks key not found');
	}
	return chosen;
}

function decodeBase64Url(segment: string): Buffer {
	const padded = segment.replace(/-/g, '+').replace(/_/g, '/').padEnd(segment.length + (4 - segment.length % 4) % 4, '=');
	return Buffer.from(padded, 'base64');
}

function sameIssuer(left: string, right: string): boolean {
	return left.replace(/\/+$/, '') === right.replace(/\/+$/, '');
}

function asString(value: unknown): string | undefined {
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asAudience(value: unknown): string[] {
	if (typeof value === 'string') {
		return [value];
	}
	if (Array.isArray(value)) {
		return value.filter((item): item is string => typeof item === 'string');
	}
	return [];
}

function asScope(payload: Record<string, unknown>): string {
	if (typeof payload.scope === 'string') {
		return payload.scope;
	}
	if (Array.isArray(payload.scp)) {
		return payload.scp.filter((item): item is string => typeof item === 'string').join(' ');
	}
	return '';
}
