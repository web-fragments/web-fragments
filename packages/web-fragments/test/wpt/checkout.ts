import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { areaNames, areas, supportDirectories, wptRoot } from './suite.ts';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const submodule = 'third_party/wpt';

const git = (cwd: string, ...args: string[]) =>
	execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

const getPinnedCommit = () => git(repoRoot, 'ls-files', '--stage', submodule).split(/\s/)[1];

/** Returns a warning when the checkout isn't at the commit that this repository pins, for example after a `git pull`. */
export function findVersionMismatch(): string | undefined {
	if (process.env.WPT_DIR) return undefined;
	const [commit, pinned] = [git(wptRoot, 'rev-parse', 'HEAD'), getPinnedCommit()];
	if (commit === pinned) return undefined;
	return `${submodule} is at ${commit}, but this repository pins ${pinned}. Unless you're updating it, run \`pnpm wpt setup\` first.`;
}

/**
 * Checks out the web-platform-tests submodule: only the directories that we use, and without history. That's about
 * 80 MB, while `git submodule update` would fetch more than 500 MB.
 *
 * @param latest get the newest commit of web-platform-tests, instead of the one that this repository pins
 */
export function checkOutTests({ latest = false } = {}) {
	if (process.env.WPT_DIR) throw new Error('WPT_DIR is set. Unset it to check out the submodule.');
	const url = git(repoRoot, 'config', '--file', '.gitmodules', `submodule.${submodule}.url`);
	const pinned = getPinnedCommit();

	if (!existsSync(path.join(wptRoot, '.git'))) {
		mkdirSync(wptRoot, { recursive: true });
		git(wptRoot, 'init', '--quiet');
		git(wptRoot, 'remote', 'add', 'origin', url);
	}
	git(wptRoot, 'config', 'remote.origin.promisor', 'true');
	git(wptRoot, 'config', 'remote.origin.partialclonefilter', 'blob:none');
	git(
		wptRoot,
		'sparse-checkout',
		'set',
		...new Set([...areaNames.flatMap((area) => [...areas[area]]), ...supportDirectories]),
	);
	git(wptRoot, 'fetch', '--quiet', '--depth=1', '--filter=blob:none', 'origin', latest ? 'master' : pinned);
	git(wptRoot, '-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', 'FETCH_HEAD');

	const commit = git(wptRoot, 'rev-parse', 'HEAD');
	console.log(`web-platform-tests is at ${commit}${commit === pinned ? '' : `, this repository pins ${pinned}`}.`);
}
