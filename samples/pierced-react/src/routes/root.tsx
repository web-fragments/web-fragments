import { Link } from 'react-router';

function App() {
	const goTo = (url: string) => {
		window.history.pushState({}, '', url);
	};

	return (
		<div className="index-page">
			<button
				onClick={() => {
					goTo('/rr-page');
				}}
			>
				React Router Page (window.history.pushState)
			</button>
			<p style={{ fontSize: '1rem', fontStyle: 'italic', marginTop: '-1rem' }}>
				Note: Clicking this button should update the URL but not the UI.
			</p>
			<Link to="/rr-page">React Router Page</Link>
			<Link to="/qwik-v1-page">Qwik Page</Link>
			<Link to="/qwik-v2-page">Qwik 2 Page</Link>
			<web-fragment fragment-id="party-button" src="/__wf/dev.web-fragments.demos.fragments.party-button/" />
		</div>
	);
}

export default App;
