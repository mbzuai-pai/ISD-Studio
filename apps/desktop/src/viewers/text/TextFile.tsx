// A text that Studio reads from its file, some lines at a time.
import { useMemo, useState } from "react";
import { PAGE } from "../pages";
import { FilePane, Known, knownOf, useFile } from "../reading";
import { type Look, TextView } from "./TextView";
import type { ReadText } from "./text";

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
				<TextView
					name={file.name}
					first={first}
					start={start?.ref === file.ref ? start.look : undefined}
					read={read}
					title={knownOf(first) && <Known>{knownOf(first)}</Known>}
					isLive={isLive}
					onOther={(look) => {
						setStart({ ref: file.ref, look });
						onSay("The file has changed: this is its text now.");
						onAgain();
					}}
					onTell={onTell}
					onSay={onSay}
				/>
			)}
		</FilePane>
	);
}
