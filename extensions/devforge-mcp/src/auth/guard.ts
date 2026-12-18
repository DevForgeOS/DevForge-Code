/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { bearerToken, sessionTokensMatch } from './sessionToken.ts';
import { JwksCache, NomenTokenError, verifyNomenAccessToken, type JwksDocument } from './nomenJwt.ts';

export interface AuthDecision {
	readonly ok: boolean;
	readonly subject?: string;
	readonly workspace?: string;
	readonly status: number;
	readonly message: string;
}

export interface LocalAuth {
	readonly mode: 'local';
	readonly token: string;
}

export interface DevSpaceAuth {
	readonly mode: 'devspace';
	readonly issuer: string;
	readonly audience: string;
	readonly scope: string;
	readonly jwks: JwksDocument | JwksCache;
}

export type AuthConfig = LocalAuth | DevSpaceAuth;

export async function authorizeRequest(config: AuthConfig, authorization: string | undefined): Promise<AuthDecision> {
	const token = bearerToken(authorization);
	if (!token) {
		return { ok: false, status: 401, message: 'missing bearer token' };
	}
	if (config.mode === 'local') {
		if (!sessionTokensMatch(config.token, token)) {
			return { ok: false, status: 401, message: 'invalid session token' };
		}
		return { ok: true, subject: 'local-session', status: 200, message: 'ok' };
	}
	try {
		const jwks = 'get' in config.jwks ? await config.jwks.get() : config.jwks;
		const claims = verifyNomenAccessToken(token, {
			issuer: config.issuer,
			audience: config.audience,
			scope: config.scope,
			jwks
		});
		return {
			ok: true,
			subject: claims.subject,
			status: 200,
			message: 'ok',
			...(claims.workspace ? { workspace: claims.workspace } : {})
		};
	} catch (err) {
		const message = err instanceof NomenTokenError ? err.message : 'invalid token';
		return { ok: false, status: 401, message };
	}
}
