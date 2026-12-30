import path from 'path';
import { fileURLToPath } from 'url';

import { defineConfig } from 'astro/config';

import { unified } from '@astrojs/markdown-remark';

import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import mdx from '@astrojs/mdx';
import partytown from '@astrojs/partytown';
import icon from 'astro-icon';
import compress from 'astro-compress';
import type { AstroIntegration } from 'astro';
import astrowind from './vendor/integration';
import remarkMermaid from 'remark-mermaidjs';

import { readingTimeRemarkPlugin, responsiveTablesRehypePlugin, lazyImagesRehypePlugin } from './src/utils/frontmatter';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const hasExternalScripts = false;
const whenExternalScripts = (items: (() => AstroIntegration) | (() => AstroIntegration)[] = []) =>
	hasExternalScripts ? (Array.isArray(items) ? items.map((item) => item()) : [items()]) : [];

export default defineConfig({
	output: 'static',
	// for `astro dev` and `astro preview`
	server: { host: '127.0.0.1' },
	// Astro 7 defaults to JSX whitespace rules ('jsx'), which drop the spaces between
	// elements on separate source lines (e.g. "developed by<a>"). Keep the lossless
	// pre-v7 behavior.
	compressHTML: true,
	integrations: [
		sitemap(),
		mdx(),
		icon({
			include: {
				tabler: ['*'],
				'flat-color-icons': [
					'advertising',
					'approval',
					'bearish',
					'business-contact',
					'currency-exchange',
					'database',
					'document',
					'gallery',
					'org-unit',
					'template',
					'voice-presentation',
				],
			},
		}),

		...whenExternalScripts(() =>
			partytown({
				config: { forward: ['dataLayer.push'] },
			}),
		),

		compress({
			// csso off on purpose: its parser doesn't understand the media range
			// syntax Tailwind v4 emits for breakpoints (`@media (width>=48rem)`) and
			// silently drops every one of those blocks — the site then renders as if
			// all `md:`/`lg:` classes were missing. lightningcss parses it correctly.
			CSS: { csso: false, lightningcss: { minify: true } },
			HTML: {
				'html-minifier-terser': {
					removeAttributeQuotes: false,
				},
			},
			Image: false,
			JavaScript: true,
			SVG: false,
			Logger: 1,
		}),

		astrowind({
			config: './src/config.yaml',
		}),
	],

	image: {
		// Astro's default Sharp service handles local images.
		//
		// Most remote CDN images (Unsplash, Cloudinary, Imgix…) are routed by
		// src/components/common/Image.astro through `unpic`, which rewrites the
		// URL with CDN-side query parameters and serves it straight from the
		// provider — Astro never downloads it, so they don't need to be listed.
		//
		// `domains` only matters for remote URLs that fall through to Astro's
		// native <Image /> (i.e. providers Unpic can't detect, like Pixabay).
		// Listed entries are authorized to be processed by Sharp.
		domains: ['cdn.pixabay.com'],
	},
	markdown: {
		processor: unified({
			remarkPlugins: [readingTimeRemarkPlugin, remarkMermaid],
			rehypePlugins: [responsiveTablesRehypePlugin, lazyImagesRehypePlugin],
		}),
	},

	vite: {
		plugins: [tailwindcss()],
		resolve: {
			alias: {
				'~': path.resolve(__dirname, './src'),
			},
		},
	},
});
