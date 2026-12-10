import { component$ } from '@qwik.dev/core';
import { DocumentHeadTags, RouterOutlet, useQwikRouter } from '@qwik.dev/router';

import './global.css';

export default component$(() => {
	useQwikRouter();

	// Qwik Router 2 manages the document's <head> and <body>, so the fragment renders a whole document.
	// The gateway turns <html>, <head> and <body> into <wf-html>, <wf-head> and <wf-body> when it embeds the
	// fragment, and inside the fragment they still behave like the document's html, head and body.
	return (
		<>
			<head>
				<meta charset="utf-8" />
				<DocumentHeadTags />
			</head>
			<body>
				<RouterOutlet />
			</body>
		</>
	);
});
