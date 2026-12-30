import { Link } from 'react-router';
import AppHeader from '../components/AppHeader';

function Root() {
	const goTo = (url: string) => {
		window.history.pushState({}, '', url);
	};

	return (
		<>
			<AppHeader />
			<div className="app-shell">
				<main className="app-main">
					<section className="hero-card">
						<span className="hero-pill">Web API Middleware</span>
						<h1>Pierced React Sample</h1>
						<p>
							This sample showcases independently built and deployed React Router and Qwik experiences, pierced inside
							this React host. Choose a framework to see web-fragments in action!
						</p>
						<div className="cta-group">
							<button
								onClick={() => {
									goTo('/rr-page');
								}}
							>
								React Router Page (window.history.pushState)
							</button>
							<p className="hint">Note: Clicking this button should update the URL but not the UI.</p>
							<div className="link-group">
								<Link className="link-button" to="/rr-page">
									Open React Router Fragment
								</Link>
								<Link className="link-button secondary" to="/qwik-v1-page">
									Open Qwik Fragment
								</Link>
								<Link className="link-button secondary" to="/qwik-v2-page">
									Open Qwik 2 Fragment
								</Link>
							</div>
						</div>
						<p className="runtime-note">This host runs in runtimes that support the Web Fetch API natively.</p>
						<web-fragment
							fragment-id="dev.web-fragments.demos.fragments.party-button"
							src="/__wf/dev.web-fragments.demos.fragments.party-button/"
						/>
					</section>
				</main>
				<footer className="app-footer">
					Sample built by the{' '}
					<a
						href="https://github.com/web-fragments/web-fragments/graphs/contributors"
						target="_blank"
						rel="noopener noreferrer"
					>
						web-fragments contributors
					</a>
					.
				</footer>
			</div>
		</>
	);
}

export default Root;
