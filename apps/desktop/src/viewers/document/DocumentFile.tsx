// A Markdown file, as a document or as the text that it is.
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { FilePane, Known, knownOf, SOON, useFile } from "../reading";
import { TextFile } from "../text/TextFile";
import type { ReadText, TextPage } from "../text/text";
import { useGrowing } from "../text/useGrowing";
import { DocumentView, type Look } from "./DocumentView";
import { picturesOf, type ReadPicture } from "./pictures";
import { isTooLong } from "./reading";

/** As many as Studio gives at once. */
const LINES = 10_000;
/** All of it as one text, unless it is too long for a document. */
const wholeOf = ({ lines, lines_in_file }: TextPage) => {
	if (lines.length < lines_in_file || lines.some(({ cut }) => cut))
		return undefined;
	const text = lines.map(({ text }) => text).join("\n");
	return isTooLong(text) ? undefined : text;
};

const LONG = "It is too long to be shown as a page.";

export function DocumentFile({
	file,
	read,
	readPicture,
	onTell,
	onSay,
}: {
	file: { ref: string; name: string };
	/** It asks for lines of this file. */
	read: ReadText;
	/** And for a picture that it names. */
	readPicture?: ReadPicture;
	onTell: (what: string) => void;
	onSay: (why: string) => void;
}) {
	const pictures = useMemo(
		() => readPicture && picturesOf(readPicture),
		[readPicture],
	);
	useEffect(() => pictures?.opens(), [pictures]);
	/** A picture can be another one by now: whoever comes back to the window sees it as it is. */
	const [back, setBack] = useState(0);
	useEffect(() => {
		const comes = () => setBack((back) => back + 1);
		window.addEventListener("focus", comes);
		return () => window.removeEventListener("focus", comes);
	}, []);
	const [isText, setText] = useState(false);
	const [look, setLook] = useState<Look>();
	const reads = useMemo(
		() => async () => {
			const page = await read({ from: 0, limit: LINES, whole: true });
			return { page, text: wholeOf(page) };
		},
		[read],
	);
	const { reading, tries, again } = useFile(file.ref, "", reads);
	/** What the file has become since. */
	const [newer, setNewer] = useState<{
		ref: string;
		page: TextPage;
		text: string | undefined;
		turn: number;
	}>();
	const first = reading.state === "read" ? reading.answer : undefined;
	const now = newer?.ref === file.ref ? newer : first;
	/** Where somebody is in the document. */
	const where = useRef<() => Look>(undefined);
	/** All of the viewer, whichever way the file is shown. */
	const pane = useRef<HTMLDivElement>(null);
	/** Which version the text has shown last. */
	const inText = useRef<string>(undefined);
	const readsText = useMemo<ReadText>(
		() => async (asked) => {
			const page = await read(asked);
			inText.current = page.ref.uri;
			return page;
		},
		[read],
	);
	/** The page is wanted, and the newest of the file is not here yet. */
	const [isComing, setComing] = useState(false);
	const looksAgain = async (isAsked = false) => {
		// The text has its own way to go on. One that is too long may be short by now.
		if (!now || (isText && !isAsked)) return false;
		try {
			const { ref } = await read({ from: 0, limit: 1 });
			if (ref.uri === now.page.ref.uri) return false;
			const other = await reads();
			if (other.text === undefined && where.current) {
				setLook(where.current());
				onTell(LONG);
			} else if (!isText && now.text === undefined) {
				// The keys stay in it where somebody has them there, and are taken from nobody who has gone elsewhere since.
				const hasKeys = pane.current?.contains(document.activeElement);
				setLook((was) => ({
					line: was?.line ?? 0,
					words: was?.words ?? "",
					by: hasKeys ? "pointer" : undefined,
				}));
			}
			// It is drawn at once: who asks then where somebody is has the lines of this one.
			flushSync(() =>
				setNewer((was) => ({
					ref: file.ref,
					...other,
					turn: (was?.turn ?? 0) + 1,
				})),
			);
			return true;
		} catch {
			// What is here stays, and it is looked at again later.
			return false;
		}
	};
	useGrowing(() => looksAgain(), { isLive: false, hasMore: false });
	const isLong = now !== undefined && now.text === undefined;
	const isDocument = !isText && !isLong;
	return (
		<div ref={pane} className="contents">
			{isDocument ? page() : asText()}
		</div>
	);
	/** From the text to the page, and to the same line of it. */
	async function toPage(look: Look) {
		const newest = looksAgain(true);
		// The page has what the text has just shown: the line is the same there, and what comes now leaves them at it. An older page has
		// other words in that line, and nobody is shown one.
		if (inText.current === now?.page.ref.uri) setLook(look);
		else {
			const isLate = await Promise.race([
				newest.then(() => false),
				new Promise<boolean>((done) => setTimeout(() => done(true), SOON)),
			]);
			if (isLate) {
				// The press is not lost: it is said that the file is read.
				setText(false);
				setComing(true);
				await newest;
				setComing(false);
			}
			// Who has gone elsewhere meanwhile keeps the keys there.
			const at = document.activeElement;
			const isElsewhere = at !== document.body && !pane.current?.contains(at);
			setLook(isElsewhere ? { ...look, by: undefined } : look);
		}
		setText(false);
	}
	/** And from the page to the text, which is always the newest: to the line that they are at in that. */
	async function toText(look: Look) {
		await Promise.race([
			looksAgain(),
			new Promise((done) => setTimeout(done, SOON)),
		]);
		setLook({ ...look, ...where.current?.(), by: look.by });
		setText(true);
	}
	function asText() {
		return (
			<TextFile
				file={file}
				read={readsText}
				start={look}
				says={isLong ? LONG : undefined}
				onDocument={isLong ? undefined : toPage}
				onTell={onTell}
				onSay={onSay}
			/>
		);
	}
	function page() {
		return (
			<FilePane
				name={file.name}
				reading={isComing ? { state: "reading" } : reading}
				tries={tries}
				onAgain={again}
				known={() => (now ? knownOf(now.page) : "")}
				onTell={onTell}
			>
				{() => (
					<DocumentView
						key={file.ref}
						name={file.name}
						text={now?.text ?? ""}
						pictures={pictures}
						turn={back + (newer?.turn ?? 0)}
						start={look}
						where={where}
						title={now && <Known>{knownOf(now.page)}</Known>}
						onText={toText}
						onTell={onTell}
						onSay={onSay}
					/>
				)}
			</FilePane>
		);
	}
}
