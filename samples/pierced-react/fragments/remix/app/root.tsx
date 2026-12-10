import { Links, Meta, Outlet, Scripts, ScrollRestoration } from 'react-router';
import './tailwind.css';

// The fragment always renders a whole document. When the gateway embeds it in the host page, it turns
// <html>, <head> and <body> into <wf-html>, <wf-head> and <wf-body>, which web-fragments presents to the
// fragment's code as the document's html, head and body. React 19 needs those to hydrate the document
// and to hoist <title>, <meta> and <link> elements into the head.
export function Layout({ children }: { children: React.ReactNode }) {
	return (
		<html lang="en">
			<head>
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<Meta />
				<Links />
			</head>
			<body>
				{children}
				<ScrollRestoration />
				<Scripts />
			</body>
		</html>
	);
}

export default function App() {
	return <Outlet />;
}
