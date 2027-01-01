// A text that Studio reads from its file, some lines at a time.
import { useMemo, useState } from "react";
import { PAGE } from "../pages";
import { FilePane, Known, knownOf, useFile } from "../reading";
import { TextView } from "./TextView";
import type { ReadText, TextPage } from "./text";

export function TextFile({
	file,
	read,
	isLive,
	onTell,
	onSay,
}: {
	file: { ref: string; name: string };
	/** It asks for lines of this file. */
	read: ReadText;
	/** It is being written, as the log of a job that runs is. */
	isLive?: boolean;
	onTell: (what: string) => void;
	onSay: (why: string) => void;
}) {
	/** What the file has become since it was opened. */
	const [other, setOther] = useState<{
		ref: string;
		page: Pick<TextPage, "state" | "notes">;
	}>();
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
			{(first) => {
				const { state, notes } = other?.ref === file.ref ? other.page : first;
				const known = knownOf({ state, notes });
				return (
					<TextView
						key={file.ref}
						name={file.name}
						first={first}
						read={read}
						title={known && <Known>{known}</Known>}
						isLive={isLive}
						onOther={(page) => setOther({ ref: file.ref, page })}
						onMore={({ notes }) =>
							setOther({ ref: file.ref, page: { state, notes } })
						}
						onTell={onTell}
						onSay={onSay}
					/>
				);
			}}
		</FilePane>
	);
}
