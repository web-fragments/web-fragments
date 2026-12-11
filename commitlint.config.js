// Checks commit messages against the "Commit Message Guidelines" in CONTRIBUTING.md.
// Run it on your branch with `pnpm commitlint --from upstream/main`.
export default {
	extends: ['@commitlint/config-conventional'],
	// commitlint also skips `fixup!`, `squash!` and `amend!` commits by default. They are fine while
	// a pull request is in review, and a separate CI check makes sure that they don't land.
	ignores: [
		// The release commit that changesets generates.
		(message) => message.startsWith('Version Packages'),
	],
	rules: {
		'type-enum': [
			2,
			'always',
			['build', 'ci', 'style', 'dev', 'docs', 'feat', 'fix', 'perf', 'refactor', 'test', 'revert'],
		],
		// The summary starts lowercase, but names keep their own casing, as in `docs: README for the samples`.
		// commitlint can't tell a name from a word, so reviewers check the case.
		'subject-case': [0],
		// Commit messages often have long links, logs and trailers.
		'body-max-line-length': [0],
		'footer-max-line-length': [0],
	},
};
