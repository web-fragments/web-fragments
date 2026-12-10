import { Suspense } from 'react';
import { Await, Link, useLoaderData } from 'react-router';

export const meta = () => {
	return [
		{ title: 'React Router Counter Details' },
		{ name: 'description', content: 'React Router Counter Details Page' },
	];
};

export const loader = async () => {
	const pendingStatus = () =>
		new Promise<string>((resolve) => {
			setTimeout(() => {
				resolve('ok');
			}, 500);
		});

	// returning a promise without awaiting it streams its value to the page when it resolves
	return {
		status: pendingStatus(),
	};
};

export default function RRPageDetails() {
	const data = useLoaderData<typeof loader>();

	return (
		<>
			<div className="rr-counter-page">
				<style>{`
        .rr-counter-page {
          background: #e74c3c;
          padding: 0.5rem;
          margin: 1rem;
          width: fit-content;
          color: white;

          p {
            margin-bottom: 0.5rem;
            text-align: center;
          }
        }
  `}</style>
				<Link
					to="/rr-page"
					style={{
						display: 'block',
						padding: '0.5rem',
						margin: '1rem 0',
						backgroundColor: '#333',
						borderRadius: '5px',
						fontSize: '1rem',
						color: '#fff',
					}}
				>
					👈 Go to /rr-page
				</Link>
				<p>Current Route: /rr-page/details</p>
				<Suspense fallback={<p>Pending status...</p>}>
					<Await resolve={data.status}>{(status) => <p>Success status: {status}</p>}</Await>
				</Suspense>
			</div>
		</>
	);
}
