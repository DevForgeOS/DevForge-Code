/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { generateKeyPairSync, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const INCLUDE_LINE = 'Include config.d/*.conf';
const MANAGED_BEGIN = '# >>> DevForgeOS managed';
const MANAGED_END = '# <<< DevForgeOS managed';

export interface SshKeyPair {
	readonly privateKeyPath: string;
	readonly publicKeyPath: string;
	readonly publicKey: string;
	readonly certificatePath: string;
}

export interface ManagedHostInput {
	readonly alias: string;
	readonly hostName: string;
	readonly user: string;
	readonly identityFile: string;
	readonly certificateFile: string;
	readonly proxyCommand?: string;
	readonly extraLines?: readonly string[];
}

export interface SshConfigManagerOptions {
	readonly homeDir?: string;
}

export class SshConfigManager {
	readonly homeDir: string;
	readonly sshDir: string;
	readonly configPath: string;
	readonly configDir: string;
	readonly managedConfigPath: string;
	readonly keyDir: string;

	constructor(options: SshConfigManagerOptions = {}) {
		this.homeDir = options.homeDir ?? os.homedir();
		this.sshDir = path.join(this.homeDir, '.ssh');
		this.configPath = path.join(this.sshDir, 'config');
		this.configDir = path.join(this.sshDir, 'config.d');
		this.managedConfigPath = path.join(this.configDir, 'devforge.conf');
		this.keyDir = path.join(this.homeDir, '.devforge', 'ssh');
	}

	ensureLayout(): void {
		fs.mkdirSync(this.sshDir, { recursive: true, mode: 0o700 });
		fs.mkdirSync(this.configDir, { recursive: true, mode: 0o700 });
		fs.mkdirSync(this.keyDir, { recursive: true, mode: 0o700 });
		this.ensureInclude();
	}

	ensureInclude(): void {
		const existing = fs.existsSync(this.configPath) ? fs.readFileSync(this.configPath, 'utf8') : '';
		if (hasConfigDirInclude(existing)) {
			return;
		}
		const block = `${MANAGED_BEGIN}\n${INCLUDE_LINE}\n${MANAGED_END}\n`;
		const next = existing.trim().length === 0 ? block : `${block}\n${existing.replace(/^\uFEFF/, '')}`;
		fs.writeFileSync(this.configPath, next, { mode: 0o600 });
		fs.chmodSync(this.configPath, 0o600);
	}

	writeKeyPair(devspaceId: string): SshKeyPair {
		this.ensureLayout();
		const safeId = sanitizeId(devspaceId);
		const privateKeyPath = path.join(this.keyDir, safeId);
		const publicKeyPath = `${privateKeyPath}.pub`;
		const certificatePath = `${privateKeyPath}-cert.pub`;
		const pair = generateEd25519OpenSsh(`devforge-${safeId}`);
		writeSecretFile(privateKeyPath, pair.privateKey);
		writeSecretFile(publicKeyPath, `${pair.publicKey}\n`);
		return { privateKeyPath, publicKeyPath, publicKey: pair.publicKey, certificatePath };
	}

	storeCertificate(certificatePath: string, certificate: string, hostCa?: string): void {
		this.ensureLayout();
		writeSecretFile(certificatePath, certificate.endsWith('\n') ? certificate : `${certificate}\n`);
		if (hostCa) {
			writeSecretFile(path.join(this.keyDir, 'host-ca.pub'), hostCa.endsWith('\n') ? hostCa : `${hostCa}\n`);
		}
	}

	writeManagedHost(input: ManagedHostInput): void {
		this.ensureLayout();
		const existing = fs.existsSync(this.managedConfigPath) ? fs.readFileSync(this.managedConfigPath, 'utf8') : '';
		const kept = stripHostBlock(existing, input.alias);
		const block = renderHostBlock(input);
		const next = `${kept.trim() ? `${kept.trim()}\n\n` : ''}${block}\n`;
		fs.writeFileSync(this.managedConfigPath, next, { mode: 0o600 });
		fs.chmodSync(this.managedConfigPath, 0o600);
	}

	aliasFor(name: string, devspaceId: string): string {
		const tail = sanitizeId(devspaceId).slice(-8) || 'space';
		const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'devspace';
		return `devforge-${slug}-${tail}`;
	}
}

export function generateEd25519OpenSsh(comment: string): { privateKey: string; publicKey: string } {
	const { publicKey, privateKey } = generateKeyPairSync('ed25519');
	const spki = publicKey.export({ type: 'spki', format: 'der' });
	const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' });
	const rawPub = Buffer.from(spki.subarray(spki.length - 32));
	const seed = Buffer.from(pkcs8.subarray(pkcs8.length - 32));
	const publicLine = `ssh-ed25519 ${encodePublicBlob(rawPub).toString('base64')} ${comment}`;
	return { privateKey: encodeOpenSshPrivate(seed, rawPub, comment), publicKey: publicLine };
}

function encodePublicBlob(rawPub: Buffer): Buffer {
	return Buffer.concat([sshString(Buffer.from('ssh-ed25519')), sshString(rawPub)]);
}

function encodeOpenSshPrivate(seed: Buffer, rawPub: Buffer, comment: string): string {
	const pubBlob = encodePublicBlob(rawPub);
	const check = randomBytes(4);
	const commentBuf = Buffer.from(comment);
	let inner = Buffer.concat([
		check,
		check,
		sshString(Buffer.from('ssh-ed25519')),
		sshString(rawPub),
		sshString(Buffer.concat([seed, rawPub])),
		sshString(commentBuf)
	]);
	let pad = 1;
	while (inner.length % 8 !== 0) {
		inner = Buffer.concat([inner, Buffer.from([pad])]);
		pad += 1;
	}
	const body = Buffer.concat([
		Buffer.from('openssh-key-v1\0'),
		sshString(Buffer.from('none')),
		sshString(Buffer.from('none')),
		sshString(Buffer.alloc(0)),
		u32(1),
		sshString(pubBlob),
		sshString(inner)
	]);
	const encoded = body.toString('base64').match(/.{1,70}/g) ?? [];
	return `-----BEGIN OPENSSH PRIVATE KEY-----\n${encoded.join('\n')}\n-----END OPENSSH PRIVATE KEY-----\n`;
}

function sshString(value: Buffer): Buffer {
	return Buffer.concat([u32(value.length), value]);
}

function u32(value: number): Buffer {
	const buf = Buffer.alloc(4);
	buf.writeUInt32BE(value);
	return buf;
}

function hasConfigDirInclude(config: string): boolean {
	return config.split(/\r?\n/).some(line => {
		const trimmed = line.trim();
		return /^Include\s+config\.d\/\*\.conf$/i.test(trimmed) || /^Include\s+~\/\.ssh\/config\.d\/\*\.conf$/i.test(trimmed);
	});
}

function renderHostBlock(input: ManagedHostInput): string {
	const lines = [
		`# >>> DevForgeOS ${input.alias}`,
		`Host ${input.alias}`,
		`  HostName ${input.hostName}`,
		`  User ${input.user}`,
		`  IdentityFile ${quotePath(input.identityFile)}`,
		`  CertificateFile ${quotePath(input.certificateFile)}`,
		'  IdentitiesOnly yes',
		'  StrictHostKeyChecking accept-new'
	];
	if (input.proxyCommand) {
		lines.push(`  ProxyCommand ${input.proxyCommand}`);
	}
	for (const extra of input.extraLines ?? []) {
		lines.push(extra.startsWith('  ') ? extra : `  ${extra}`);
	}
	lines.push(`# <<< DevForgeOS ${input.alias}`);
	return lines.join('\n');
}

function stripHostBlock(config: string, alias: string): string {
	const begin = `# >>> DevForgeOS ${alias}`;
	const end = `# <<< DevForgeOS ${alias}`;
	const start = config.indexOf(begin);
	const stop = config.indexOf(end);
	if (start === -1 || stop === -1 || stop < start) {
		return config;
	}
	return `${config.slice(0, start)}${config.slice(stop + end.length)}`.replace(/\n{3,}/g, '\n\n');
}

function quotePath(value: string): string {
	return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function writeSecretFile(filePath: string, contents: string): void {
	fs.writeFileSync(filePath, contents, { mode: 0o600 });
	fs.chmodSync(filePath, 0o600);
}

function sanitizeId(value: string): string {
	return value.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'devspace';
}
