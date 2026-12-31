import { defineConfig } from 'vite';
import path from 'path';

export default defineConfig({
	root: './src',
	server: { host: '127.0.0.1' },
	preview: { host: '127.0.0.1' },
	publicDir: path.resolve(__dirname, 'public'),
	build: {
		outDir: '../../../dist',
		minify: false,
		rollupOptions: {
			input: {
				main: path.resolve(__dirname, 'src/index.html'),
				qwikV1Page: path.resolve(__dirname, 'src/qwik-v1-page.html'),
				rrPage: path.resolve(__dirname, 'src/rr-page.html'),
			},
		},
	},
});
