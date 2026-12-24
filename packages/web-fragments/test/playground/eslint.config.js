// @ts-check

import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import playwright from 'eslint-plugin-playwright';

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
			...playwright.configs['flat/recommended'].rules,
			// Playwright-specific customizations
			'playwright/expect-expect': 'error',
			'playwright/max-nested-describe': ['error', { max: 3 }],
			'playwright/no-conditional-in-test': 'error',
			'playwright/no-nested-step': 'error',
			'playwright/no-networkidle': 'warn',
			'playwright/no-page-pause': 'error',
			'playwright/no-skipped-test': 'warn',
			'playwright/no-useless-await': 'error',
			'playwright/prefer-web-first-assertions': 'error',
			// TODO: consider enabling this rule and restructuring the tests
			'playwright/require-top-level-describe': 'off',
			'playwright/valid-expect': 'error',
		},
	},
);
