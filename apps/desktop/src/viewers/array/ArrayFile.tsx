// A file of arrays: what is in it, and the one that somebody looks at. Where there is room both stand beside each other.
import {
	type RefObject,
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { isMod } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { FilePane, Known, knownOf, useFile } from "../reading";
import { ArrayList } from "./ArrayList";
import { ArrayView, Back, type Where } from "./ArrayView";
import {
	type ArrayFile as Arrays,
	hasValues,
	isDrawnFirst,
	layOf,
	type ReadArray,
	shapeText,
} from "./array";
import { Names, namesOf } from "./names";
import { cutOf } from "./tiles";
import type { Seen } from "./Values";

/** With less room than this the list and an array take turns. */
const BOTH = 640;

export function ArrayFile({
	file,
	readAll,
	read,
	onTell,
	onSay,
}: {
	file: { ref: string; name: string };
	readAll: () => Promise<Arrays>;
	/** It asks for values of this file. */
	read: ReadArray;
	onTell: (what: string) => void;
	onSay: (why: string) => void;
}) {
	const { reading, tries, again } = useFile(file.ref, "", readAll);
	/** The version that is known to be gone: several answers can say so, and the file is read anew once. */
	const gone = useRef<string>(undefined);
	/** Where somebody is, in arrays of the same things and in the next version of the file, but not in another file. */
	const from = useRef<Where>({});
	const was = useRef<Was>({});
	const of = useRef(file.ref);
	if (of.current !== file.ref) {
		of.current = file.ref;
		from.current = {};
		was.current = {};
	}
	return (
		<FilePane
			name={file.name}
			reading={reading}
			tries={tries}
			onAgain={again}
			known={knownOf}
			onTell={onTell}
		>
			{(arrays, onAgain) => (
				<Both
					key={arrays.ref.uri}
					{...{ file, arrays, read, from, was, onTell, onSay }}
					onOther={() => {
						if (gone.current === arrays.ref.uri) return;
						gone.current = arrays.ref.uri;
						onSay("The file has changed: these are its arrays now.");
						onAgain();
					}}
				/>
			)}
		</FilePane>
	);
}

/** What somebody had picked. */
type Was = {
	picked?: string;
	/** Whether lines and pictures are wanted, or the numbers, once they have said so. */
	line?: boolean;
	picture?: boolean;
};

function Both({
	file,
	arrays: { arrays, more, metadata, ...rest },
	read: reads,
	from,
	was,
	onOther,
	onTell,
	onSay,
}: {
	file: { ref: string; name: string };
	arrays: Arrays;
	read: ReadArray;
	from: RefObject<Where>;
	was: RefObject<Was>;
	onOther: () => void;
	onTell: (what: string) => void;
	onSay: (why: string) => void;
}) {
	const { uri } = rest.ref;
	const others = useRef(onOther);
	useLayoutEffect(() => {
		others.current = onOther;
	});
	/** Values, names and what they come to are all of the version whose arrays are listed here, or they are not shown. */
	const read: ReadArray = useCallback(
		async (asked) => {
			const page = await reads(asked);
			if (page.ref.uri === uri) return page;
			others.current();
			throw new Error("The file has changed meanwhile.");
		},
		[reads, uri],
	);
	const pane = useRef<HTMLDivElement>(null);
	const [hasRoom, setRoom] = useState(true);
	const had = useRef(false);
	const narrows = useEffectEvent(() => {
		// What somebody looks at stays when the pane becomes narrow, and the keyboard with it.
		setPicked((one) => one ?? arrays[0]?.name);
		if (list.current?.contains(document.activeElement))
			leads.current = "detail";
	});
	useLayoutEffect(() => {
		const at = pane.current;
		if (!at) return;
		const measures = () => {
			const has = at.clientWidth >= BOTH;
			if (had.current && !has) narrows();
			had.current = has;
			setRoom(has);
		};
		measures();
		const watches = new ResizeObserver(measures);
		watches.observe(at);
		return () => watches.disconnect();
	}, []);
	const about = Object.entries(metadata);
	const isOne = arrays.length + more === 1 && about.length === 0;
	const [picked, setPicked] = useState(() => {
		const { picked } = was.current;
		return arrays.some(({ name }) => name === picked) ? picked : undefined;
	});
	/** Which of them was looked at last, where the list has come back. */
	const [before, setBefore] = useState<string>();
	const [drawn, setDrawn] = useState<Pick<Was, "line" | "picture">>(() => ({
		line: was.current.line,
		picture: was.current.picture,
	}));
	useEffect(() => {
		was.current = { picked, ...drawn };
	}, [was, picked, drawn]);
	const seen = useRef(new Map<string, Seen>());
	const shown = picked ?? (hasRoom || isOne ? arrays[0]?.name : undefined);
	const hasList = !isOne && (hasRoom || shown === undefined);
	const known = knownOf(rest);
	const entry = arrays.find(({ name }) => name === shown);
	/** Where one of the two goes, the keyboard goes with it. */
	const [isFound, setFound] = useState(true);
	const named = entry && namesOf(arrays, entry);
	const names = useMemo(
		() => named && new Names(named.name, named.size, read),
		[named, read],
	);
	// A list of names is looked through by its names too.
	const isList = entry?.dtype === "text" && entry.shape.length === 1;
	const finds = useMemo(
		() => (isList ? new Names(entry.name, entry.size, read) : names),
		[isList, entry, read, names],
	);
	const lay = useMemo(
		() => entry && layOf(entry, named !== undefined),
		[entry, named],
	);
	const kind = lay?.isWrapped ? "line" : "picture";
	const detail = useRef<HTMLDivElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const leads = useRef<"list" | "detail">(undefined);
	const enters = () => {
		const at = detail.current;
		// While it is being read its pane has the keyboard, and gives it to the values.
		(
			at?.querySelector<HTMLElement>("[data-takes-keys]") ??
			at?.querySelector<HTMLElement>("[tabindex='-1']")
		)?.focus({ preventScroll: true });
	};
	const leaves = () =>
		list.current?.querySelector<HTMLElement>("[role=listbox]")?.focus();
	// biome-ignore lint/correctness/useExhaustiveDependencies: once the other one stands there
	useLayoutEffect(() => {
		if (leads.current === "detail") enters();
		if (leads.current === "list") leaves();
		leads.current = undefined;
	}, [shown, hasList]);
	const goesBack = () => {
		leads.current = "list";
		setBefore(shown);
		setPicked(undefined);
	};
	/** What the longest of them takes with its shape, in letters. */
	const longest = Math.max(
		0,
		...arrays.map((one) => one.name.length + shapeText(one).length),
	);
	if (arrays.length === 0)
		return (
			<p className="grid flex-1 place-content-center p-6 text-center text-quiet text-sm">
				No arrays in it. {known}
			</p>
		);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: what has the keyboard in it takes the others
		<div
			ref={pane}
			className="flex min-h-0 flex-1"
			onKeyDown={(event) => {
				if (!isMod(event) || event.key.toLowerCase() !== "f") return;
				const own = list.current?.contains(event.target as Node)
					? list.current.querySelector("input")
					: undefined;
				const field = own ?? detail.current?.querySelector("input[type=text]");
				if (!(field instanceof HTMLElement)) return;
				event.preventDefault();
				field.focus();
			}}
		>
			{hasList && (
				<div
					ref={list}
					className={cn(
						"flex min-h-0 flex-col",
						hasRoom ? "shrink-0 border-line border-r" : "flex-1",
					)}
					style={
						hasRoom
							? { width: `clamp(200px, ${longest * 7 + 52}px, 40%)` }
							: undefined
					}
				>
					{known && !hasRoom && (
						<div className="px-2 pt-2">
							<Known>{known}</Known>
						</div>
					)}
					<ArrayList
						name={file.name}
						arrays={arrays}
						more={more}
						hasAbout={about.length > 0}
						shown={shown ?? before}
						isBeside={hasRoom}
						onShow={(name) => {
							if (!hasRoom) leads.current = "detail";
							setPicked(name);
						}}
						onEnter={enters}
						onFound={setFound}
						onTell={onTell}
					/>
				</div>
			)}
			{shown !== undefined && (
				<div ref={detail} className="flex min-h-0 min-w-0 flex-1 flex-col">
					{entry && lay ? (
						<One
							key={entry.name}
							name={entry.name || file.name}
							of={entry.name}
							dtype={entry.dtype}
							isPicture={drawn[kind] ?? isDrawnFirst(entry.dtype, lay)}
							onPicture={(is) => setDrawn((all) => ({ ...all, [kind]: is }))}
							isApart={hasList && !isFound}
							{...{ read, known, names, finds, from, seen, lay }}
							{...{ onTell, onSay, ref: file.ref }}
							onBack={hasList || isOne ? undefined : goesBack}
							onLeave={isOne ? undefined : hasList ? leaves : goesBack}
						/>
					) : (
						<About all={about} onBack={hasList ? undefined : goesBack} />
					)}
				</div>
			)}
		</div>
	);
}

/** Of one array with some of its values, which come before all of them have been looked at. */
function One({
	name,
	of,
	dtype,
	ref: file,
	lay,
	names,
	finds,
	from,
	seen,
	isApart,
	read,
	known,
	isPicture,
	onPicture,
	onBack,
	onLeave,
	onTell,
	onSay,
}: {
	name: string;
	of: string;
	dtype: string;
	ref: string;
	lay: ReturnType<typeof layOf>;
	names?: Names;
	finds?: Names;
	from: RefObject<Where>;
	seen: RefObject<Map<string, Seen>>;
	isApart: boolean;
	read: ReadArray;
	known: string;
	isPicture: boolean;
	onPicture: (isPicture: boolean) => void;
	onBack?: () => void;
	onLeave?: () => void;
	onTell: (what: string) => void;
	onSay: (why: string) => void;
}) {
	const { rows, columns } = cutOf(dtype, lay);
	const reads = useCallback(
		() =>
			read({
				name: of,
				at: [],
				from: 0,
				limit: rows,
				left: 0,
				across: columns,
				summary: false,
			}),
		[read, of, rows, columns],
	);
	const { reading, tries, again } = useFile(file, of, reads);
	const quiet = useMemo(() => () => {}, []);
	return (
		<>
			{/* An array that takes long, or that is refused, keeps nobody: once it is read its own head has the way back. */}
			{onBack && reading.state !== "read" && (
				<div className="flex min-h-11 items-center px-3 py-1">
					<Back name={name} onBack={onBack} />
				</div>
			)}
			<FilePane
				name={name}
				reading={reading}
				tries={tries}
				// Nothing that is done here makes them another thing.
				onAgain={hasValues(dtype) || dtype === "record" ? again : undefined}
				known={() => ""}
				onTell={reading.state === "failed" ? onTell : quiet}
			>
				{(first) => {
					const notes = first.notes.filter((note) => !known.includes(note));
					const all = [known, ...notes].join(" ").trim();
					return (
						<ArrayView
							name={name}
							first={first}
							read={read}
							title={all && <Known>{all}</Known>}
							names={names}
							finds={finds}
							from={from}
							seen={seen}
							isApart={isApart}
							isPicture={isPicture}
							onPicture={onPicture}
							onBack={onBack}
							onLeave={onLeave}
							onTell={onTell}
							onSay={onSay}
						/>
					);
				}}
			</FilePane>
		</>
	);
}

/** What the file says of itself, in pairs of texts. */
const About = ({
	all,
	onBack,
}: {
	all: readonly (readonly [string, string])[];
	onBack?: () => void;
}) => (
	<>
		{onBack && (
			<div className="flex min-h-11 items-center px-3 py-1">
				<Back name="Metadata" onBack={onBack} />
			</div>
		)}
		<dl
			data-takes-keys
			tabIndex={0}
			className="focus-line grid min-h-0 flex-1 select-text auto-rows-min grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 overflow-y-auto p-4 text-sm"
		>
			{all.map(([name, text]) => (
				<div key={name} className="contents">
					<dt className="text-quiet">{name}</dt>
					<dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">
						{text}
					</dd>
				</div>
			))}
		</dl>
	</>
);
