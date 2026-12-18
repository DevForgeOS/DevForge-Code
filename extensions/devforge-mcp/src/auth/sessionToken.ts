/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { randomBytes, timingSafeEqual } from 'node:crypto';

export function generateSessionToken(): string {
	return randomBytes(32).toString('base64url');
}

export function sessionTokensMatch(expected: string, presented: string): boolean {
	const left = Buffer.from(expected);
	const right = Buffer.from(presented);
	if (left.length === 0 || left.length !== right.length) {
		return false;
	}
	return timingSafeEqual(left, right);
}

export function bearerToken(authorization: string | undefined): string | undefined {
	if (!authorization) {
		return undefined;
	}
	const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
	return match?.[1];
}
