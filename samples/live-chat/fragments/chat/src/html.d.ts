// wrangler bundles .html files as strings
declare module '*.html' {
	const html: string;
	export default html;
}
