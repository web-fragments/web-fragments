/* global Zone */

/** Runs in a child zone, like an Angular app runs in NgZone. Call it once zone.js is loaded. */
export function startHostApp() {
	const hostZone = Zone.current.fork({ name: 'host-app' });
	window.hostZoneLog = [];
	window.listenFromHost = (target, label) => {
		const listener = () => window.hostZoneLog.push(`${label}: ${Zone.current.name}`);
		hostZone.run(() => target.addEventListener('click', listener));
		return () => target.removeEventListener('click', listener);
	};
}
