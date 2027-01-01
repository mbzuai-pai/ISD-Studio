// A table that Studio reads from its file, some rows at a time.
import { useMemo } from "react";
import { FilePane, Known, useFile } from "../reading";
import { PAGE } from "./pages";
import { TableView } from "./TableView";
import type { ReadTable, TablePage } from "./table";

const knownOf = ({ state, notes }: TablePage) =>
	[
		...(state === "gone" ? ["Newer than the version asked for."] : []),
		...notes,
	].join(" ");

export function TableFile({
	file,
	read,
	onTell,
	onSay,
}: {
	file: { ref: string; name: string };
	/** It asks for rows of this file. */
	read: ReadTable;
	onTell: (what: string) => void;
	onSay: (why: string) => void;
}) {
	const reads = useMemo(() => () => read({ from: 0, limit: PAGE }), [read]);
	const { reading, tries, again } = useFile(file.ref, "", reads);
	return (
		<FilePane
			name={file.name}
			reading={reading}
			tries={tries}
			onAgain={again}
			known={knownOf}
			onTell={onTell}
		>
			{(first, onOther) => (
				<TableView
					name={file.name}
					first={first}
					read={read}
					title={<Known>{knownOf(first)}</Known>}
					onOther={onOther}
					onTell={onTell}
					onSay={onSay}
				/>
			)}
		</FilePane>
	);
}
