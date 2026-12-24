// @ts-check

import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import playwright from 'eslint-plugin-playwright';

// Nobody reads warnings in CI, so a rule is either an error or off.
const playwrightRules = Object.fromEntries(
	Object.entries(playwright.configs['flat/recommended'].rules).map(([rule, level]) => [
		rule,
		level === 'warn' ? 'error' : level,
	]),
);

export default tseslint.config(
	// Base configuration for all files
	eslint.configs.recommended,
	tseslint.configs.recommended,

	// Browser environment for JavaScript files
	// TODO: is this the best way to go about this? should this be defined in tsconfig instead?
	{
		files: ['**/*.js'],
		languageOptions: {
			globals: {
				document: 'readonly',
				window: 'readonly',
			},
		},
	},

	// Scripts that run in Node.js
	{
		files: ['**/*.mjs'],
		languageOptions: {
			globals: {
				URL: 'readonly',
				console: 'readonly',
				process: 'readonly',
				setTimeout: 'readonly',
			},
		},
	},

	// Playwright-specific configuration for test files
	{
		files: ['**/spec.ts'],
		plugins: {
			playwright,
		},
		rules: {
			'playwright/missing-playwright-await': 'error',
			...playwrightRules,
			// Playwright-specific customizations
			'playwright/expect-expect': 'error',
			'playwright/max-nested-describe': ['error', { max: 3 }],
			'playwright/no-conditional-in-test': 'error',
			'playwright/no-nested-step': 'error',
			// Two hooks are deliberate: a shared one (failOnBrowserErrors), and one that opens the scenario's page
			'playwright/no-duplicate-hooks': 'off',
			'playwright/no-networkidle': 'error',
			'playwright/no-page-pause': 'error',
			'playwright/no-skipped-test': ['error', { allowConditional: true }],
			'playwright/no-useless-await': 'error',
			'playwright/prefer-web-first-assertions': 'error',
			// TODO: consider enabling this rule and restructuring the tests
			'playwright/require-top-level-describe': 'off',
			'playwright/valid-expect': 'error',
		},
	},
);
