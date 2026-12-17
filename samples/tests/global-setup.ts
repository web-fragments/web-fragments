/** Prints where the hosts run, so you can open them while the tests run. */
export default function globalSetup() {
	for (const variable of [
		'PIERCED_REACT_DEV_URL',
		'PIERCED_REACT_PREVIEW_URL',
		'NETLIFY_URL',
		'EXPRESS_URL',
		'CONNECT_URL',
		'ANGULAR_DEV_URL',
		'ANGULAR_URL',
	]) {
		console.log(`${variable}: ${process.env[variable]}`);
	}
}
