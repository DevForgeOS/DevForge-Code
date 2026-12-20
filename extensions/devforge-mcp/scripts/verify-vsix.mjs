import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vsix = path.join(root, 'devforge-mcp.vsix');
assert.equal(fs.existsSync(vsix), true, `missing ${vsix}`);
const listing = execFileSync('unzip', ['-Z1', vsix], { encoding: 'utf8' });
const entries = new Set(listing.split(/\r?\n/).filter(Boolean));
for (const required of [
	'extension.vsixmanifest',
	'extension/package.json',
	'extension/dist/extension.js',
	'extension/dist/stdio.js',
	'extension/dist/standalone.js',
	'extension/media/devforge-mcp.svg',
]) {
	assert.equal(entries.has(required), true, `vsix missing ${required}`);
}
const manifest = execFileSync('unzip', ['-p', vsix, 'extension/package.json'], { encoding: 'utf8' });
const pkg = JSON.parse(manifest);
assert.equal(pkg.name, 'devforge-mcp');
assert.equal(pkg.displayName, 'DevForgeOS');
assert.equal(pkg.publisher, 'devforge');
assert.equal(pkg.main, './dist/extension.js');
assert.equal(pkg.contributes.viewsContainers.activitybar[0].id, 'devforge-mcp');
console.log(`vsix ok ${vsix} (${fs.statSync(vsix).size} bytes, ${entries.size} entries)`);
