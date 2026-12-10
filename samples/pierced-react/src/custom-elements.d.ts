import type { DetailedHTMLProps, HTMLAttributes } from 'react';

// Lets TSX use the <web-fragment> custom element that web-fragments defines.
declare module 'react' {
	namespace JSX {
		interface IntrinsicElements {
			'web-fragment': DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & {
				'fragment-id'?: string;
				src?: string;
			};
		}
	}
}
