import { useState } from 'react';
import reactLogo from '../assets/react.svg';
import reactRouterLogo from '../assets/react-router.svg';
import AppHeader from '../components/AppHeader';
import '../App.css';
import { Link, Route, Routes } from 'react-router';

function App() {
	const [count, setCount] = useState(0);
	const [showHost, setShowHost] = useState(false);
	const toggleShowHost = () => {
		setShowHost(!showHost);
	};

	return (
		<>
			<AppHeader />
			<div className="page-shell fragment-page">
				<div className="fragment-page__logos">
					<a href="https://react.dev" target="_blank">
						<img src={reactLogo} className="logo react" alt="React logo" />
					</a>
					<a href="https://reactrouter.com" target="_blank">
						<img src={reactRouterLogo} className="logo" alt="React Router logo" />
					</a>
				</div>
				<h1>React + React Router</h1>
				<Routes>
					<Route
						index
						element={
							<Link
								to="/rr-page/details"
								style={{
									display: 'inline-block',
									padding: '0.5rem',
									margin: '1rem auto',
									backgroundColor: '#333',
									borderRadius: '5px',
									fontSize: '1rem',
									color: '#fff',
								}}
							>
								Go to /rr-page/details 👉
							</Link>
						}
					/>
					<Route
						path="/details"
						element={
							<Link
								to="/rr-page"
								style={{
									display: 'inline-block',
									padding: '0.5rem',
									margin: '1rem auto',
									backgroundColor: '#333',
									borderRadius: '5px',
									fontSize: '1rem',
									color: '#fff',
								}}
							>
								👈 Go to /rr-page
							</Link>
						}
					/>
				</Routes>

				<p
					style={{
						fontSize: '1rem',
						fontStyle: 'italic',
						margin: '0 auto',
						maxWidth: '760px',
					}}
				>
					Note: Clicking this button should update the fragment UI and the main window URL. However, the host
					application is still rendering the same page (there is only one route defined at /rr-page/*)
				</p>
				<div className="card">
					<button onClick={() => setCount((count) => count + 1)}>count is {count}</button>
				</div>

				<section className="fragment-showcase">
					<div className="fragment-container pierced">
						<h2>Pierced fragment</h2>
						<web-fragment fragment-id="dev.web-fragments.samples.react-router" />
					</div>
					<div className="fragment-container">
						<div style={{ width: '100%' }}>
							<h2>Fetched fragment</h2>
							<button
								onClick={toggleShowHost}
								style={{
									background: 'AliceBlue',
									padding: '0.5rem',
									color: 'black',
								}}
							>
								Toggle host
							</button>
						</div>
						{showHost && <web-fragment fragment-id="dev.web-fragments.samples.react-router-no-piercing" />}
					</div>
				</section>
			</div>
		</>
	);
}

export default App;
