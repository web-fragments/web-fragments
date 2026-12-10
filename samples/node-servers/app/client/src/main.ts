import { initializeWebFragments } from 'web-fragments';

initializeWebFragments();

type NavKey = 'home' | 'qwik-v1' | 'react-router';

const navTargets: Record<NavKey, string> = {
	home: '/',
	'qwik-v1': '/qwik-v1-page',
	'react-router': '/rr-page',
};

const normalizePath = (path: string) => {
	if (path === '/') {
		return '/';
	}
	return path.replace(/\/$/, '');
};

const updateActiveNav = (path: string = window.location.pathname) => {
	const current = normalizePath(path);
	const links = document.querySelectorAll<HTMLAnchorElement>('.nav-links a[data-nav]');
	links.forEach((link) => {
		const navKey = link.getAttribute('data-nav') as NavKey | null;
		if (!navKey) {
			return;
		}
		const targetPath = normalizePath(navTargets[navKey]);
		const isActive = current === targetPath || (targetPath !== '/' && current.startsWith(`${targetPath}/`));
		link.classList.toggle('active', isActive);
		if (isActive) {
			link.setAttribute('aria-current', 'page');
		} else {
			link.removeAttribute('aria-current');
		}
	});
};

const preloadReactRouterButton = document.getElementById('preload-react-router');

if (preloadReactRouterButton instanceof HTMLButtonElement) {
	preloadReactRouterButton.addEventListener('click', () => {
		const targetPath = navTargets['react-router'];
		window.history.pushState({}, '', targetPath);
		updateActiveNav(targetPath);
	});
}

window.addEventListener('popstate', () => updateActiveNav());

updateActiveNav();
