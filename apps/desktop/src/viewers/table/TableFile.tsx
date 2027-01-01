// A table that Studio reads from its file, some rows at a time.
import { useMemo, useState } from "react";
import { FilePane, Known, knownOf, useFile } from "../reading";
import { PAGE } from "./pages";
import { type Look, TableView } from "./TableView";
import type { ReadTable, TablePage } from "./table";

const known = (page: TablePage) =>
	knownOf(page) && <Known>{knownOf(page)}</Known>;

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
	/** How somebody had the file before them as it was before. */
	const [start, setStart] = useState<{ ref: string; look: Look }>();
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
			{(first, onAgain) => (
				<TableView
					name={file.name}
					first={first}
					start={start?.ref === file.ref ? start.look : undefined}
					read={read}
					title={known(first)}
					onOther={(look) => {
						setStart({ ref: file.ref, look });
						onSay("The file has changed: these are its rows now.");
						onAgain();
					}}
					onTell={onTell}
					onSay={onSay}
				/>
			)}
		</FilePane>
	);
}
