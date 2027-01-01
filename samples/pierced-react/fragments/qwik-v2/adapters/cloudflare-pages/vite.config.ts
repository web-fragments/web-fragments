import { cloudflarePagesAdapter } from '@qwik.dev/router/adapters/cloudflare-pages/vite';
import { extendConfig } from '@qwik.dev/router/vite';
import baseConfig from '../../vite.config';

export default extendConfig(baseConfig, () => {
	return {
		build: {
			ssr: true,
			rollupOptions: {
				input: ['src/entry.cloudflare-pages.tsx'],
			},
		},
		// Qwik's SSR prefixes the preloader's bundle graph URL with Vite's base, `/`, which ignores the
		// client.outDir set in ../../vite.config.ts. Point it at where the client build really is.
		define: {
			'import.meta.env.BASE_URL': JSON.stringify('/__wf/dev.web-fragments.samples.qwik-v2/assets/'),
		},
		plugins: [cloudflarePagesAdapter()],
	};
});
