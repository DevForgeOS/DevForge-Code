/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { generateKeyPairSync, sign, type JsonWebKey, type KeyObject } from 'node:crypto';

export function rsaIssuer(): { jwks: { keys: JsonWebKey[] }; token: (claims: Record<string, unknown>) => string; privateKey: KeyObject } {
	const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
	const jwk = publicKey.export({ format: 'jwk' }) as JsonWebKey;
	jwk.kid = 'test';
	jwk.alg = 'RS256';
	jwk.use = 'sig';
	const token = (claims: Record<string, unknown>) => {
		const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test' })).toString('base64url');
		const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
		const data = `${header}.${payload}`;
		const signature = sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url');
		return `${data}.${signature}`;
	};
	return { jwks: { keys: [jwk] }, token, privateKey };
}
