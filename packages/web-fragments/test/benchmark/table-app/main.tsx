import { memo, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

/**
 * An app that does a lot of DOM work: a table with the operations of js-framework-benchmark
 * (https://github.com/krausest/js-framework-benchmark). The benchmark clicks its buttons.
 */

type Row = { id: number; label: string };

const words = ['pretty', 'large', 'small', 'tall', 'red', 'green', 'table', 'chair', 'house', 'desk', 'mouse', 'car'];
let nextId = 1;

function createRows(count: number): Row[] {
	return Array.from({ length: count }, () => {
		const id = nextId++;
		return { id, label: `${words[id % 12]} ${words[(id * 5) % 11]} ${words[(id * 7) % 10]}` };
	});
}

const TableRow = memo(function TableRow(props: {
	row: Row;
	selected: boolean;
	onSelect(id: number): void;
	onRemove(id: number): void;
}) {
	const { row, selected, onSelect, onRemove } = props;
	return (
		<tr className={selected ? 'selected' : undefined}>
			<td>{row.id}</td>
			<td>
				<a onClick={() => onSelect(row.id)}>{row.label}</a>
			</td>
			<td>
				<button onClick={() => onRemove(row.id)} aria-label="Remove">
					x
				</button>
			</td>
			<td />
		</tr>
	);
});

function App() {
	const [rows, setRows] = useState<Row[]>(() => createRows(1000));
	const [selected, setSelected] = useState<number>();
	const [ready, setReady] = useState(false);
	useEffect(() => setReady(true), []);
	const remove = useCallback((id: number) => setRows((rows) => rows.filter((row) => row.id !== id)), []);

	const operations: Record<string, () => void> = {
		replace: () => setRows(createRows(1000)),
		update: () => setRows(rows.map((row, i) => (i % 10 ? row : { ...row, label: `${row.label} !!!` }))),
		select: () => setSelected(rows[1].id),
		swap: () => setRows([rows[0], rows[998], ...rows.slice(2, 998), rows[1], ...rows.slice(999)]),
		remove: () => remove(rows[1].id),
		append: () => setRows([...rows, ...createRows(1000)]),
		clear: () => setRows([]),
	};

	return (
		<main data-ready={ready || undefined}>
			{Object.entries(operations).map(([name, run]) => (
				<button key={name} id={name} onClick={run}>
					{name}
				</button>
			))}
			<table>
				<tbody>
					{rows.map((row) => (
						<TableRow key={row.id} row={row} selected={row.id === selected} onSelect={setSelected} onRemove={remove} />
					))}
				</tbody>
			</table>
		</main>
	);
}

createRoot(document.getElementById('root')!).render(<App />);
