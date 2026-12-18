import * as esbuild from 'esbuild';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

await esbuild.build({
	absWorkingDir: root,
	entryPoints: {
		extension: 'src/extension.ts',
		standalone: 'src/standalone.ts',
		stdio: 'src/stdioBridge.ts',
	},
	outdir: path.join(root, 'dist'),
	bundle: true,
	format: 'esm',
	platform: 'node',
	target: 'node22',
	external: ['vscode'],
	sourcemap: true,
	logLevel: 'info',
});
