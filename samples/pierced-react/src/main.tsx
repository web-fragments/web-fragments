import { initializeWebFragments } from 'web-fragments';
import React from 'react';
import ReactDOM from 'react-dom/client';
// import App from "./App.tsx";
import Root from './routes/root';
import QwikV1Page from './routes/qwik-v1';
import QwikV2Page from './routes/qwik-v2';
import ReactRouterPage from './routes/react-router';
import './index.css';
import { createBrowserRouter, RouterProvider } from 'react-router';

initializeWebFragments();

const router = createBrowserRouter([
	{
		path: '/',
		element: <Root />,
	},
	{
		path: '/qwik-v1-page/*',
		element: <QwikV1Page />,
	},
	{
		path: '/qwik-v2-page/*',
		element: <QwikV2Page />,
	},
	{
		path: '/rr-page/*',
		element: <ReactRouterPage />,
	},
]);

ReactDOM.createRoot(document.getElementById('root')!).render(
	<React.StrictMode>
		<RouterProvider router={router} />
	</React.StrictMode>,
);
