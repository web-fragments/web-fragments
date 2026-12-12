import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dev-with-fragments.mjs');

function isAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

test(
	'force-kills fragments that ignore SIGINT when the server exits',
	{ skip: process.platform === 'win32', timeout: 15_000 },
	async (t) => {
		const dir = mkdtempSync(path.join(tmpdir(), 'dev-with-fragments-'));
		const fakePnpm = path.join(dir, 'pnpm');
		writeFileSync(
			fakePnpm,
			[
				'#!/bin/sh',
				'if [ "$1" = "exec" ]; then sleep 1; exit 0; fi',
				'trap "" INT',
				`echo $$ > "${dir}/fragment-$$.pid"`,
				'echo "Local: http://localhost:1/"',
				'while true; do sleep 1; done',
				'',
			].join('\n'),
		);
		chmodSync(fakePnpm, 0o755);

		try {
			const child = spawn(process.execPath, [script], {
				env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` },
				stdio: 'ignore',
				signal: t.signal,
			});
			await once(child, 'exit');

			const pids = readdirSync(dir)
				.filter((name) => name.endsWith('.pid'))
				.map((name) => Number(readFileSync(path.join(dir, name), 'utf8')));
			assert.equal(pids.length, 2);

			await new Promise((resolve) => setTimeout(resolve, 200));
			const survivors = pids.filter(isAlive);
			for (const pid of survivors) {
				process.kill(pid, 'SIGKILL');
			}
			assert.deepEqual(survivors, []);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	},
);
