import { defineConfig } from 'vite';

// Library mode bundles the HTML rewriter's WebAssembly so the Edge Function needs no filesystem access.
export default defineConfig({
	envPrefix: 'REACT_ROUTER_ENDPOINT',
	build: {
		lib: { entry: 'gateway.ts', formats: ['es'], fileName: 'gateway' },
		outDir: 'dist-ssr',
	},
});
