// A file of sequences that Studio reads, some letters at a time.
import { useCallback, useLayoutEffect, useRef } from "react";
import { FilePane, Known, knownOf, useFile } from "../reading";
import { SequenceView, type Where } from "./SequenceView";
import type { FindInSequences, ReadSequences, SequencePage } from "./sequence";
import { ACROSS, ROWS } from "./sheet";

/** Of a name with a very long description the service gives the beginning. What is copied says so too. */
const marked = (page: SequencePage): SequencePage =>
	page.rows.some(({ cut }) => cut)
		? {
				...page,
				rows: page.rows.map((row) =>
					row.cut ? { ...row, about: `${row.about}…` } : row,
				),
			}
		: page;

export function SequenceFile({
	file,
	read: asks,
	find,
	onTell,
	onSay,
}: {
	file: { ref: string; name: string };
	/** They ask for sequences of this file, and for places in them. */
	read: ReadSequences;
	find: FindInSequences;
	onTell: (what: string) => void;
	onSay: (why: string) => void;
}) {
	const read: ReadSequences = useCallback(
		async (asked) => marked(await asks(asked)),
		[asks],
	);
	const reads = useCallback(
		() => read({ from: 0, limit: ROWS, left: 0, across: ACROSS }),
		[read],
	);
	const { reading, tries, again } = useFile(file.ref, "", reads);
	/** Where somebody is, in the next version of the file too. */
	const where = useRef<Where>({});
	/** The version that is known to be gone: several answers can say so, and the file is read anew once. */
	const gone = useRef<string>(undefined);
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
				<Of
					key={first.ref.uri}
					{...{ file, first, read, find, where, onTell, onSay }}
					onOther={() => {
						if (gone.current === first.ref.uri) return;
						gone.current = first.ref.uri;
						onSay("The file has changed: these are its sequences now.");
						onAgain();
					}}
				/>
			)}
		</FilePane>
	);
}

/** Whoever asked is told once what has become of the file, and not by each answer of another version. */
const CHANGED = "The file has changed meanwhile.";

/** All that is shown is of the version that was opened, or it is not shown. */
function Of({
	file,
	first,
	read,
	find,
	where,
	onOther,
	onTell,
	onSay,
}: {
	file: { ref: string; name: string };
	first: SequencePage;
	read: ReadSequences;
	find: FindInSequences;
	where: { current: Where };
	onOther: () => void;
	onTell: (what: string) => void;
	onSay: (why: string) => void;
}) {
	const { uri } = first.ref;
	const others = useRef(onOther);
	useLayoutEffect(() => {
		others.current = onOther;
	});
	const checks = useCallback(
		<Answer extends { ref: { uri: string } }>(answer: Answer) => {
			if (answer.ref.uri === uri) return answer;
			others.current();
			throw new Error(CHANGED);
		},
		[uri],
	);
	const reads: ReadSequences = useCallback(
		async (asked) => checks(await read(asked)),
		[read, checks],
	);
	const finds: FindInSequences = useCallback(
		async (asked) => checks(await find(asked)),
		[find, checks],
	);
	const says = useCallback(
		(why: string) => why !== CHANGED && onSay(why),
		[onSay],
	);
	const known = knownOf(first);
	return (
		<SequenceView
			name={file.name}
			first={first}
			read={reads}
			find={finds}
			where={where}
			title={known && <Known>{known}</Known>}
			onTell={onTell}
			onSay={says}
		/>
	);
}
