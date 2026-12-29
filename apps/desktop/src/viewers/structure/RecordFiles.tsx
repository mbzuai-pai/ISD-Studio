// A record with the structure files that it has: they are read by Studio, and what a person must know of a file is said where it is drawn
// (docs/design/workspace-interaction.md, section 13, "Files").
import { FileText, TriangleAlert } from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { useAnnouncer } from "@/design-system/components";
import { focusWithRing } from "@/design-system/focus";
import { cn } from "@/lib/utils";
import type {
	ModelStructure,
	SecondaryStructure,
} from "../../workspace-protocol/types";
import { listed } from "../model/file";
import { drawnOf, linkedOf, type Told, toldOf } from "../model/read";
import type { Track } from "./paint";
import {
	drawingsIn,
	type InFile,
	RecordView,
	type ViewName,
} from "./RecordView";

export type StructureFile = {
	/** Studio's reference of it. */
	ref: string;
	/** "hairpin.pdb" */
	name: string;
};
export type StructureAnswer = SecondaryStructure | ModelStructure;
/** Asks Studio for a structure file, compared with a record. It rejects with an error whose message is a sentence for a person. */
export type ReadStructure = (
	file: string,
	record: string,
) => Promise<StructureAnswer>;

/** What is read sooner is not said to be read, in ms. */
const SOON = 300;
/** So long a person waits without wondering, in ms. */
const LONG = 8000;

type Reading =
	| { state: "reading" }
	| { state: "read"; answer: StructureAnswer }
	| { state: "failed"; why: string };
const READING: Reading = { state: "reading" };

/** What has come of a file, and how to ask for it again. */
function useFile(
	file: StructureFile | undefined,
	record: string,
	read: ReadStructure,
) {
	const ref = file?.ref;
	/** How often this one was asked for again. */
	const [asked, setAsked] = useState<{
		ref?: string;
		record?: string;
		again: number;
	}>({ again: 0 });
	const again = asked.ref === ref && asked.record === record ? asked.again : 0;
	const key = file && [file.ref, record, again].join("\n");
	const [found, setFound] = useState<{ key?: string; reading: Reading }>({
		reading: READING,
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: `key` has the reference, the record and how often it was asked for
	useEffect(() => {
		if (!ref) return;
		let isWanted = true;
		const comes = (reading: Reading) => {
			// Something else is asked for by now.
			if (isWanted) setFound({ key, reading });
		};
		read(ref, record).then(
			(answer) => comes({ state: "read", answer }),
			(error: unknown) =>
				comes({
					state: "failed",
					why:
						(error instanceof Error ? error.message : String(error)) ||
						"No reason was given.",
				}),
		);
		return () => {
			isWanted = false;
		};
	}, [key, read]);
	return {
		reading: found.key === key ? found.reading : READING,
		tries: again + 1,
		again: () => setAsked({ ref, record, again: again + 1 }),
	};
}

/** What is to be known of a file that was read: it is found out once, and not whenever the pointer moves. Nothing of one that is of another kind. */
function useTold(
	kind: StructureAnswer["kind"],
	reading: Reading,
	file: string | undefined,
	name: string,
	sequence: string,
) {
	return useMemo(
		() =>
			reading.state === "read" && reading.answer.kind === kind && file
				? toldOf(reading.answer, file, { name, sequence })
				: [],
		[kind, reading, file, name, sequence],
	);
}
/** With what the view has found in the model: first what has to be checked, then what the file lacks, and how it came about last. */
const withThose = (
	told: readonly Told[],
	{ facts, unlinked }: Pick<InFile, "facts" | "unlinked">,
): readonly Told[] => [
	...told.filter(({ isDoubt }) => isDoubt),
	...unlinked.map(({ text, those }) => ({ text, those, isDoubt: true })),
	...facts
		.filter(({ isWell }) => !isWell)
		.map(({ text, those, ranges, chain }) => ({
			text,
			those: those ?? (ranges && { ranges, chain }),
		})),
	...told.filter(({ isDoubt, isWell }) => !isDoubt && !isWell),
	...facts.filter(({ isWell }) => isWell),
	...told.filter(({ isDoubt, isWell }) => !isDoubt && isWell),
];
/** A file that is of another kind than its place: nobody has to correct it, but to choose another one. */
const ANOTHER = "Another file has to be chosen for this view.";

export function RecordFiles({
	record,
	secondary,
	model,
	tracks,
	read,
}: {
	record: { ref: string; name: string; sequence: string };
	/** The file of its secondary structure, and of its 3D model. */
	secondary?: StructureFile;
	model?: StructureFile;
	tracks?: readonly Track[];
	read: ReadStructure;
}) {
	const { name, sequence } = record;
	const flat = useFile(secondary, record.ref, read);
	const solid = useFile(model, record.ref, read);
	const drawn = useMemo(() => {
		if (flat.reading.state !== "read") return undefined;
		const { answer } = flat.reading;
		return answer.kind === "secondary"
			? drawnOf(answer, { name, sequence })
			: { why: "It is a 3D model, and not a secondary structure." };
	}, [flat.reading, name, sequence]);
	const pairs =
		drawn && "structure" in drawn ? drawn.structure.pairs : undefined;
	const linked = useMemo(() => {
		if (solid.reading.state !== "read") return undefined;
		const { answer } = solid.reading;
		return answer.kind === "model" ? linkedOf(answer) : undefined;
	}, [solid.reading]);
	const structured = useMemo(
		() => ({ name, sequence, pairs }),
		[name, sequence, pairs],
	);
	const whys = {
		"2D":
			flat.reading.state === "failed"
				? flat.reading.why
				: drawn && "why" in drawn
					? drawn.why
					: undefined,
		"3D":
			solid.reading.state === "failed"
				? solid.reading.why
				: solid.reading.state === "read" && !linked
					? "It is a secondary structure, and not a 3D model."
					: undefined,
	};
	const told = {
		"2D": useTold("secondary", flat.reading, secondary?.name, name, sequence),
		"3D": useTold("model", solid.reading, model?.name, name, sequence),
	};
	const files = [
		{ view: "2D" as const, file: secondary, ...flat },
		{ view: "3D" as const, file: model, ...solid },
	].flatMap(({ file, ...one }) => (file ? [{ ...one, file }] : []));
	const instead: Partial<{ [view in ViewName]: ReactNode }> = {};
	for (const { view, file, reading, tries, again } of files) {
		const why = whys[view];
		if (reading.state === "reading")
			instead[view] = <Waits key={file.ref} name={file.name} />;
		else if (why)
			instead[view] = (
				<Fails
					name={file.name}
					isRead={reading.state === "read"}
					hint={
						reading.state !== "read"
							? undefined
							: (reading.answer.kind === "model") === (view === "3D")
								? "Once the file is corrected, it can be read again."
								: ANOTHER
					}
					tries={tries}
					why={why}
					onAgain={() => asksAgain(view, again)}
				/>
			);
	}
	/** What nobody can go to yet. */
	const coming = files
		.filter(({ reading }) => reading.state === "reading")
		.map(({ file }) => file.name);
	// Not that nobody has given the pairs: a file of them is there.
	const noPairs =
		secondary && flat.reading.state === "reading"
			? `${secondary.name} is still being read`
			: secondary && whys["2D"]
				? becameOf(secondary.name, flat.reading.state === "read")
				: undefined;

	const root = useRef<HTMLDivElement>(null);
	const placeOf = useCallback(
		(view: ViewName) =>
			root.current?.querySelector<HTMLElement>(`[data-view="${view}"]`),
		[],
	);
	const [announcer, say] = useAnnouncer();
	/** The view whose file is read, or read again, while the person was in it: what they were on is gone while it is. */
	const goesOn = useRef<ViewName>(undefined);
	/** The view that has the keyboard, or had it until what they were on was gone. */
	const within = useRef<ViewName>(undefined);
	const asksAgain = (view: ViewName, again: () => void) => {
		goesOn.current = view;
		placeOf(view)?.focus({ preventScroll: true });
		again();
	};
	const states = files.map(({ view, file, reading, tries }) => {
		const why = whys[view];
		if (reading.state === "reading") return `${file.name} is being read`;
		if (!why) return `${file.name} is shown`;
		return tries > 1
			? `${becameOf(file.name, reading.state === "read", tries)}, tried ${tries} times. ${why}`
			: `${file.name}: ${why}`;
	});
	const heard = useRef<readonly string[]>([]);
	// A person who sees nothing of it hears what became of each file, and is where they were when they asked for one again.
	const tells = useEffectEvent(() => {
		const news = states.filter((one, i) => one !== heard.current[i]);
		heard.current = states;
		if (news.length > 0) say(news.join(". "));
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever something has become of a file
	useEffect(() => {
		// What comes at once is told once, with the others.
		const timer = setTimeout(tells, SOON);
		return () => clearTimeout(timer);
	}, [states.join()]);
	const waiting = files
		.filter(({ reading }) => reading.state === "reading")
		.map(({ view }) => view)
		.join();
	useLayoutEffect(() => {
		const view = within.current;
		if (!view || !waiting.includes(view)) return;
		if (document.activeElement !== document.body) return;
		goesOn.current = view;
		placeOf(view)?.focus({ preventScroll: true });
	}, [waiting, placeOf]);
	const settled = files
		.filter(({ reading }) => reading.state !== "reading")
		.map(({ view }) => view)
		.join();
	useEffect(() => {
		const view = goesOn.current;
		if (!view || !settled.includes(view)) return;
		goesOn.current = undefined;
		const at = document.activeElement;
		const place = placeOf(view);
		// They have gone elsewhere meanwhile.
		if (at !== document.body && at !== place) return;
		if (!place) return;
		const [first] = [
			...place.querySelectorAll<HTMLElement>("[data-slot=again]"),
			...drawingsIn(place),
		];
		first?.focus({ preventScroll: true });
	}, [settled, placeOf]);
	return (
		<div
			ref={root}
			className="contents"
			onFocusCapture={({ target }) => {
				within.current = viewOf(target);
			}}
			onBlurCapture={({ target, relatedTarget }) => {
				// They have left it, and it is neither gone nor has another window come to the front.
				if (
					!relatedTarget &&
					target.isConnected &&
					document.activeElement !== target
				)
					within.current = undefined;
			}}
		>
			{announcer}
			<RecordView
				record={structured}
				tracks={tracks}
				noPairs={noPairs}
				coming={coming.length > 0 ? listed(coming) : undefined}
				linked={linked}
				instead={instead}
				about={({ summary, onLead, ...has }) => (
					<Files
						files={files.map(({ view, file, reading }) => ({
							view,
							name: file.name,
							summary: view === "3D" ? summary : undefined,
							isReading: reading.state === "reading",
							told: view === "3D" ? withThose(told[view], has) : told[view],
							why: whys[view],
						}))}
						onLead={onLead}
					/>
				)}
			/>
		</div>
	);
}

/** The view that this is in. A menu that is open over a view is of the one that its button is in. */
const viewOf = (at: Element | null): ViewName | undefined => {
	const menu = at?.closest("[role=menu]")?.id;
	return menu
		? viewOf(document.querySelector(`[aria-controls="${CSS.escape(menu)}"]`))
		: ((at?.closest("[data-view]")?.getAttribute("data-view") ?? undefined) as
				| ViewName
				| undefined);
};

/** "hairpin.pdb was still not read" */
const becameOf = (name: string, isRead: boolean, tries = 1) =>
	`${name} ${isRead ? "is" : "was"} ${tries > 1 ? "still " : ""}not ${isRead ? "drawn" : "read"}`;

/** While a file is read: nothing at first, or each quick answer would flash. */
function Waits({ name }: { name: string }) {
	const [passed, setPassed] = useState<0 | 1 | 2>(0);
	useEffect(() => {
		const timers = [
			setTimeout(() => setPassed(1), SOON),
			setTimeout(() => setPassed(2), LONG),
		];
		return () => timers.forEach(clearTimeout);
	}, []);
	return (
		<div className="grid flex-1 place-content-center p-6 text-center text-sm">
			<p className="text-quiet">
				{passed > 0 && `Reading ${name}…`}
				{passed > 1 && (
					<span className="block pt-1">A large file can take a minute.</span>
				)}
			</p>
		</div>
	);
}

function Fails({
	name,
	isRead,
	hint,
	tries,
	why,
	onAgain,
}: {
	name: string;
	/** The file is whole, and still it cannot be drawn. */
	isRead: boolean;
	/** What helps. */
	hint?: string;
	tries: number;
	why: string;
	onAgain: () => void;
}) {
	return (
		<div className="grid min-h-0 flex-1 content-center justify-items-center gap-3 overflow-y-auto p-6 text-center text-sm">
			<div className="grid max-w-prose gap-1">
				<p>{becameOf(name, isRead, tries)}</p>
				<p className="text-quiet">{why}</p>
				{/* The same file would only give the same answer. */}
				{hint && <p className="text-quiet">{hint}</p>}
			</div>
			<Button size="sm" variant="secondary" data-slot="again" onClick={onAgain}>
				Read it again
			</Button>
			{/* It can fail as fast as before: then this is what shows that something was done. */}
			{tries > 1 && <p className="text-quiet">Tried {tries} times</p>}
		</div>
	);
}

type About = {
	view: ViewName;
	name: string;
	/** "Chains A and B are RNA-001. …" */
	summary?: string;
	isReading: boolean;
	told: readonly Told[];
	why?: string;
};
type Lead = InFile["onLead"];

/** Which files the views are of, and what is to be known of each: behind a button that says whether something is. */
function Files({ files, onLead }: { files: readonly About[]; onLead: Lead }) {
	const [isOpen, setOpen] = useState(false);
	/** Where the person goes once this is closed. */
	const leads = useRef<Parameters<Lead>>(undefined);
	const told = files.flatMap(({ told }) => told);
	const failed = files.filter(({ why }) => why).length;
	const isDoubtful = failed > 0 || told.some(({ isDoubt }) => isDoubt);
	// As many as whoever opens it finds.
	const count = told.length + failed;
	if (files.length === 0) return null;
	const names = listed(files.map(({ name }) => name));
	const isOne = files.length === 1;
	const many = count > 0 && `${count} ${count === 1 ? "note" : "notes"}`;
	const isOther = told.some(({ isOther }) => isOther) && "another version";
	return (
		<Popover open={isOpen} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					data-slot="files"
					// It gives way before the record's name does, down to what is never cut.
					className="min-w-auto shrink-[99999] text-quiet"
					title={[names, many, isOther].filter(Boolean).join(" · ")}
				>
					{isDoubtful ? (
						<TriangleAlert aria-hidden className="text-warning" />
					) : (
						<FileText aria-hidden />
					)}
					{/* Where there is no room the names give way, then that it is another version, and how much there is to know never. */}
					<span
						className={cn(
							"grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,auto)]",
							isOne
								? "@sm/record:grid-cols-[minmax(3rem,1fr)_auto_minmax(0,auto)]"
								: "@4xl/record:grid-cols-[minmax(3rem,1fr)_auto_minmax(0,auto)]",
						)}
					>
						<span
							className={cn(
								"col-start-1 truncate",
								!isOne && "hidden @4xl/record:inline",
								isOne && many && "@max-sm/record:hidden",
							)}
						>
							{names}
						</span>
						{!isOne && (
							<span
								className={cn(
									"col-start-1 truncate @4xl/record:hidden",
									many && "@max-lg/record:hidden",
								)}
							>{`${files.length} files`}</span>
						)}
						{many && (
							<span className="col-start-2">
								<span
									className={cn(
										"pl-1",
										isOne ? "@max-sm/record:hidden" : "@max-lg/record:hidden",
									)}
								>
									·{" "}
								</span>
								{many}
							</span>
						)}
						{isOther && (
							<span className="col-start-3 truncate pl-1">· {isOther}</span>
						)}
					</span>
					{isDoubtful && <span className="sr-only">(something to check)</span>}
				</Button>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				collisionPadding={8}
				aria-label="Files"
				tabIndex={0}
				className="[:root:not([data-pointer])_&:focus]:outline-solid max-h-(--radix-popover-content-available-height) w-96 max-w-(--radix-popover-content-available-width) overflow-y-auto p-4"
				// Not on the first thing in it: a second press of the key that opened this would lead away.
				onOpenAutoFocus={(event) => {
					event.preventDefault();
					focusWithRing(event.currentTarget as HTMLElement);
				}}
				onCloseAutoFocus={(event) => {
					if (!leads.current) return;
					// They go on where the bases are, and not on the button.
					event.preventDefault();
					onLead(...leads.current);
					leads.current = undefined;
				}}
			>
				<div className="grid gap-4 text-sm">
					{files.map(({ view, name, summary, isReading, told, why }) => {
						const notes = why ? [{ text: why, isDoubt: true }, ...told] : told;
						return (
							<section key={view} aria-label={name} className="grid gap-1.5">
								<h3 className="flex gap-2 font-semibold">
									<span className="min-w-0 break-all">{name}</span>
									<span className="font-normal text-quiet">{view}</span>
								</h3>
								{summary && <p>{summary}.</p>}
								<ul className="grid gap-1.5 empty:hidden">
									{notes.map((one) => (
										<FileNote
											key={one.text}
											note={one}
											onLead={(...where) => {
												leads.current = where;
												setOpen(false);
											}}
										/>
									))}
								</ul>
								{!summary && notes.length === 0 && (
									<p className="text-quiet">
										{isReading ? "Being read…" : "Nothing to note"}
									</p>
								)}
							</section>
						);
					})}
				</div>
			</PopoverContent>
		</Popover>
	);
}

/** One thing to know of a file; where it is about some bases, a press goes to them. */
function FileNote({ note, onLead }: { note: Told; onLead: Lead }) {
	const { text, isDoubt, isWell, those } = note;
	return (
		<li className="flex gap-2">
			{isDoubt ? (
				<TriangleAlert
					aria-label="Check this"
					className="mt-0.5 size-4 shrink-0 text-warning"
				/>
			) : (
				<span
					aria-hidden
					className="mx-1.5 mt-2 size-1 shrink-0 rounded-full bg-quiet"
				/>
			)}
			{those && those.ranges.length > 0 ? (
				<button
					type="button"
					className="group -mx-1 flex min-w-0 flex-1 items-start gap-2 rounded-sm px-1 text-left hover:bg-fill"
					onClick={({ detail }) => onLead(those, detail === 0)}
				>
					<span className="flex-1">{text}</span>
					<span className="shrink-0 text-quiet group-hover:text-chalk">
						Show
					</span>
				</button>
			) : (
				<span className={cn(isWell && "text-quiet")}>{text}</span>
			)}
		</li>
	);
}
