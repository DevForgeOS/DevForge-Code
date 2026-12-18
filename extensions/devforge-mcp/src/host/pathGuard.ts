/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import fs from 'node:fs';
import path from 'node:path';

export class PathEscapeError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'PathEscapeError';
	}
}

export function resolveInsideRoots(candidate: string, roots: readonly string[]): string {
	if (!candidate || candidate.includes('\0')) {
		throw new PathEscapeError('invalid path');
	}
	if (roots.length === 0) {
		throw new PathEscapeError('no workspace root');
	}
	const absolute = path.isAbsolute(candidate) ? path.resolve(candidate) : path.resolve(roots[0], candidate);
	const real = canonicalize(absolute);
	for (const root of roots) {
		if (isInside(canonicalize(root), real)) {
			return real;
		}
	}
	throw new PathEscapeError('path is outside the workspace');
}

export function narrowRoots(workspaceRoots: readonly string[], claim: string | undefined): string[] {
	const roots = workspaceRoots.map(root => canonicalize(root));
	if (!claim) {
		return roots;
	}
	const claimed = canonicalize(claim);
	const allowed = roots.filter(root => isInside(root, claimed) || isInside(claimed, root));
	if (allowed.length === 0) {
		throw new PathEscapeError('token workspace is outside the DevSpace projects root');
	}
	return allowed.filter(root => isInside(claimed, root) || root === claimed).length > 0
		? allowed.filter(root => isInside(claimed, root) || claimed === root)
		: [claimed];
}

function canonicalize(target: string): string {
	const resolved = path.resolve(target);
	if (fs.existsSync(resolved)) {
		return fs.realpathSync(resolved);
	}
	let cursor = resolved;
	const missing: string[] = [];
	while (!fs.existsSync(cursor)) {
		const parent = path.dirname(cursor);
		if (parent === cursor) {
			return resolved;
		}
		missing.push(path.basename(cursor));
		cursor = parent;
	}
	return path.join(fs.realpathSync(cursor), ...missing.reverse());
}

function isInside(root: string, candidate: string): boolean {
	const base = root.replace(/[\\/]+$/, '');
	const target = candidate.replace(/[\\/]+$/, '');
	if (base === target) {
		return true;
	}
	const prefix = base + path.sep;
	return target.startsWith(prefix);
}
