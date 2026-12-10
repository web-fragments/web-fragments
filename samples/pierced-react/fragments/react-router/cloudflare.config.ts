import { defineConfig } from 'cf/config';

// Configures the fragment's Worker for `vite dev`, `vite preview` and `cf deploy`.
export default defineConfig({
	worker: {
		name: 'pierced-react-react-router-fragment',
		compatibilityDate: '2026-12-01',
		entrypoint: './workers/app.ts',
	},
});
