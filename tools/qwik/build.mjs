// Spike: what `qwik build` does (client build, then server build), without shelling out to pnpm.
import { execFileSync } from 'node:child_process';

const vite = 'node_modules/vite/bin/vite.js';
for (const args of [['build'], ['build', '-c', 'adapters/cloudflare-pages/vite.config.ts']]) {
	execFileSync(process.execPath, [vite, ...args], { stdio: 'inherit' });
}
