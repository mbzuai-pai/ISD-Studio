// Development-only gallery of the version 2.0 shared components in both themes: `npm run dev`, then open /?components. Not in
// the production bundle. Each panel sets its own `data-theme`, so the two themes sit side by side whatever the page's theme is;
// overlays (menus, peeks, dialogs) are drawn in a container of the same theme, so an overlay opened in a panel looks like it
// belongs to that panel.
import { Download, FolderOpen, Pencil, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { SegmentedControl } from "@/components";
import {
	type ChangeVerb,
	type ConfirmContent,
	ConfirmDialog,
	ConfirmPanel,
	ContextMenu,
	DropdownMenu,
	HighlightBadge,
	hasUnseenMark,
	KindIcon,
	kindWord,
	ListRow,
	ListRows,
	type MenuEntry,
	PeekCard,
	PeekCardBody,
	type PeekContent,
	PortalContainerContext,
	RefChip,
	type RefChipProps,
	RefChipTray,
	refPeekNote,
	resourceKinds,
	type ShownActor,
	type ShownKind,
	type TabCloseRequest,
	type TabItem,
	TabStrip,
	tabFocusAfterClose,
	UnseenMark,
} from "./components";
import { removalCandidates } from "./focus";
import {
	readThemePreference,
	setThemePreference,
	type Theme,
	type ThemePreference,
} from "./theme";

const agent = { kind: "agent", number: 1 } as const;
const you = { kind: "user" } as const;
const tool = { kind: "tool", name: "isd CLI" } as const;
const job = { kind: "studio", detail: "job 14" } as const;
const outside = { kind: "outside" } as const;
const reported = { kind: "outside", reportedBy: 1 } as const;
const unknownActor = { kind: "unknown" } as const;

const peekRecord: PeekContent = {
	kind: "record",
	name: "RNA-008 · tRNA-Phe",
	version: "v3",
	path: "data/rfam-pilot.csv · row 1",
	lastChange: { when: "2 min ago", actor: agent },
	firstLines: [
		">RNA-008 tRNA-Phe",
		"GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA",
		"(((((((..((((........)))).(((((.......))))).....(((((.......))))))))))))....",
	],
};

/** The peek of the gallery's chip named RNA-001: its own name, its own first lines. */
const peekRna001: PeekContent = {
	kind: "record",
	name: "RNA-001 · tRNA-Phe",
	version: "v3",
	path: "data/rfam-pilot.csv · row 1",
	lastChange: { when: "2 min ago", actor: agent },
	firstLines: [
		">RNA-001 tRNA-Phe",
		"GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA",
		"(((((((..((((........)))).(((((.......))))).....(((((.......))))))))))))....",
	],
};

const peekSent: PeekContent = {
	kind: "region",
	name: "RNA-007:35–52",
	version: "v3",
	path: "data/rfam-pilot.csv · row 1",
	lastChange: { when: "yesterday", actor: you },
	firstLines: ["CUGAAGAUCUGGAGGUCC"],
};

/**
 * The peek of a chip in a state: the card says the state's one sentence itself (RefChip adds it). Its facts are true of what
 * the card is about: a row of a dataset has a path with a row in it, a file is its own path, a figure has none to show.
 */
const peekFor = (
	kind: PeekContent["kind"],
	name: string,
	version?: string,
): PeekContent => ({
	kind,
	name,
	version,
	path:
		kind === "file"
			? name
			: kind === "region" || kind === "record"
				? "data/rfam-pilot.csv · row 1"
				: kind === "dataset"
					? "data/rfam-pilot.csv"
					: undefined,
	lastChange: { when: "yesterday", actor: you },
});

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="grid gap-3" aria-label={title}>
			<h3 className="eyebrow">{title}</h3>
			{children}
		</section>
	);
}

/**
 * What is loading, mounted again each time the button is pressed, so that the first 200 ms can be looked at again: the room of
 * the placeholder is there from the first frame, and what follows it (the part marked `data-slot="after"`) does not move when
 * the skeleton is drawn.
 */
function LoadsAgain({ children }: { children: ReactNode }) {
	const [run, setRun] = useState(0);
	return (
		<div data-slot="loads-again" className="grid w-full gap-1.5">
			<button
				type="button"
				onClick={() => setRun((n) => n + 1)}
				className="inline-flex min-h-(--control-min-height-sm) w-fit items-center rounded-md border border-line-2 bg-ink-3 px-2.5 text-xs font-medium text-chalk hover:bg-ink-4"
			>
				Load again
			</button>
			<div key={run}>{children}</div>
		</div>
	);
}

function Row({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="grid gap-1.5">
			<div className="text-2xs text-quiet">{label}</div>
			<div className="flex flex-wrap items-center gap-2">{children}</div>
		</div>
	);
}

/**
 * The line that records the last action. It is a status that can take focus (`tabindex="-1"`) and does nothing on Enter: where
 * focus goes after a dialog is confirmed, so that a second Enter does no harm (design system, section 8).
 */
function Said({
	text,
	ref,
}: {
	text: string;
	ref?: React.Ref<HTMLParagraphElement>;
}) {
	return (
		<p
			ref={ref}
			role="status"
			aria-label="Last action"
			tabIndex={-1}
			className="w-fit text-xs text-quiet"
		>
			Last action: {text}
		</p>
	);
}

// --- Marks ---------------------------------------------------------------------------------------------------------

function Marks() {
	// Each mark stands on the name of an item, as it does in a tab and a row: bare between words, the dots read as separators.
	// A person's own change is never unseen to them, so there is no "You".
	const legend: [string, ShownActor, ChangeVerb, string][] = [
		["an agent's session changed it", agent, "changed", "Figure-2"],
		["an agent's session made it", agent, "created", "Figure-3"],
		["an agent's session opened it", agent, "opened", "Run 7"],
		[
			"its runtime reported a change",
			reported,
			"changed",
			"umap-embedding.csv",
		],
		["a local tool changed it", tool, "changed", "rfam-pilot.csv"],
		["a job of Studio changed it", job, "changed", "results.csv"],
		["it changed outside Studio", outside, "changed", "notes.md"],
		[
			"an actor this Studio does not know changed it",
			unknownActor,
			"changed",
			"counts.tsv",
		],
	];
	return (
		<Section title="Marks">
			<div className="grid gap-1.5">
				<div className="text-2xs text-quiet">
					Unseen mark before a name: an agent's session is the filled sparkle
					(12 px), a change its runtime reported the outlined sparkle. A change
					by anyone else has no mark: a row says it by its word ("changed",
					"new", "opened"), a tab shows nothing and its name and tooltip say it.
					A dot means unsaved edits and nothing else. Hover for the words.
				</div>
				<ul className="m-0 grid max-w-md list-none gap-1.5 p-0">
					{legend.map(([who, actor, verb, item]) => (
						<li
							key={item}
							className="flex min-w-0 items-center gap-2 rounded-sm border border-line bg-ink-2 px-2 py-1 text-sm"
						>
							{/* Where there is no mark its place stays empty, so that the names line up. */}
							{hasUnseenMark(actor) ? (
								<UnseenMark actor={actor} verb={verb} />
							) : (
								<span aria-hidden className="size-3 shrink-0" />
							)}
							<span className="min-w-0 truncate">{item}</span>
							<span className="ml-auto shrink-0 text-2xs text-quiet">
								{who}
								{hasUnseenMark(actor) ? "" : " · no mark"}
							</span>
						</li>
					))}
				</ul>
			</div>
			<Row label="The kinds of resource of ADR 0003, each with its glyph and its word (the project is the root); the last is a kind this Studio does not know, which the protocol accepts and keeps">
				{([...resourceKinds, "unknown"] as const).map((kind) => (
					<span
						key={kind}
						className="inline-flex items-center gap-1.5 text-sm text-chalk"
					>
						<KindIcon kind={kind} className="text-quiet" />
						{kindWord(kind)}
					</span>
				))}
			</Row>
			<Row label="Highlight badge: what an agent pointed at. It says what it does, because 'Agent 1' alone reads as 'the agent is working on this now'">
				<span className="inline-flex items-center gap-1.5 text-sm">
					umap-embedding.csv{" "}
					<HighlightBadge actor={agent} target="umap-embedding.csv" />
				</span>
				<span className="inline-flex items-center gap-1.5 text-sm">
					rfam-pilot.csv{" "}
					<HighlightBadge
						actor={{ kind: "agent", number: 2, external: true }}
						target="rfam-pilot.csv"
					/>
				</span>
			</Row>
		</Section>
	);
}

// --- Reference chips -----------------------------------------------------------------------------------------------

function Chips() {
	const [pinned, setPinned] = useState(false);
	const [said, setSaid] = useState("none");
	// What a chip that can be read does when it is activated: it opens what it points at, at the version it holds; a version
	// that is not the newest opens read-only.
	const opened =
		(label: string, version?: string, current = true) =>
		() =>
			setSaid(
				current
					? `opened ${label}`
					: `opened ${label} at version ${version?.replace(/^v/, "")}, read-only`,
			);
	const [trayChips, setTrayChips] = useState<(RefChipProps & { id: string })[]>(
		[
			{
				id: "a",
				kind: "record",
				label: "RNA-001",
				range: "35–52",
				// What the tray's chips will send is in their peek, as the readers asked.
				peek: {
					...peekFor("region", "RNA-001:35–52", "v3"),
					note: refPeekNote("current", {
						label: "RNA-001:35–52",
						version: "v3",
					}),
				},
				onActivate: opened("RNA-001:35–52"),
			},
			{
				id: "b",
				kind: "artifact",
				label: "Figure-2",
				state: "stale",
				version: "v2",
				latest: "v4",
				peek: peekFor("artifact", "Figure-2", "v2"),
				onActivate: opened("Figure-2", "v2", false),
			},
			{
				id: "c",
				kind: "dataset",
				label: "rfam-pilot.csv",
				peek: peekFor("dataset", "rfam-pilot.csv", "v2"),
				onActivate: opened("rfam-pilot.csv"),
			},
		],
	);
	return (
		<Section title="Reference chips">
			<Row
				label={
					'The five states of ADR 0003, in plain words: quiet and dashed while the agent can still read what was attached ("removed · v2 kept"), a warning when it cannot ("v2 not kept"). Point at a chip for its peek. Activating one that can be read opens what it points at, at the version it holds; activating one that cannot shows its peek and holds it until Escape, a press elsewhere or focus leaving.'
				}
			>
				<RefChip
					kind="record"
					label="RNA-001"
					range="35–52"
					version="v3"
					peek={peekFor("region", "RNA-001:35–52", "v3")}
					onActivate={opened("RNA-001:35–52")}
				/>
				<RefChip
					kind="artifact"
					label="Figure-2"
					state="stale"
					version="v2"
					latest="v4"
					peek={peekFor("artifact", "Figure-2", "v2")}
					onActivate={opened("Figure-2", "v2", false)}
				/>
				<RefChip
					kind="artifact"
					label="Figure-2"
					state="stale"
					version="v2"
					latest="deleted"
					peek={peekFor("artifact", "Figure-2", "v2")}
					onActivate={opened("Figure-2", "v2", false)}
				/>
				<RefChip
					kind="artifact"
					label="Figure-2"
					state="gone"
					version="v2"
					peek={{
						...peekFor("artifact", "Figure-2", "v2"),
						// The host knows why; the component shows its sentence as it is.
						note: "Version 2 was not kept: Studio copies a version into History only up to a size limit, and this file was over it. The agent cannot read it. Attach the current version, version 4.",
					}}
				/>
				<RefChip
					kind="file"
					label="notes.md"
					state="missing"
					peek={peekFor("file", "notes.md")}
					onRetry={() => setSaid("looked for notes.md again")}
				/>
				<RefChip
					kind="region"
					label="RNA-009"
					range="1–20"
					state="unresolved"
					peek={peekFor("region", "RNA-009:1–20")}
					onRetry={() => setSaid("looked for RNA-009:1–20 again")}
				/>
			</Row>
			<Said text={said} />
			<Row label="In a line of text">
				<p className="max-w-[60ch] text-sm leading-7">
					The stem in{" "}
					<RefChip
						inline
						kind="record"
						label="RNA-001"
						range="35–52"
						onActivate={opened("RNA-001:35–52")}
					/>{" "}
					matches{" "}
					<RefChip
						inline
						kind="pair"
						label="RNA-004"
						range="3–21"
						bases={["G", "C"]}
						onActivate={opened("RNA-004 pair G3·C21")}
					/>{" "}
					and the run{" "}
					<RefChip
						inline
						kind="run"
						label="Run 7"
						state="stale"
						version="v1"
						latest="v2"
						onActivate={opened("Run 7", "v1", false)}
					/>{" "}
					changed it.
				</p>
			</Row>
			<Row label="Selection that follows, with its pin (pinned, it is kept: an ordinary chip, the pin filled); a region that was frozen; an agent's mark, in its one form">
				<RefChip
					kind="selection"
					label="RNA-001"
					range="35–52"
					following
					pinned={pinned}
					onPinnedChange={setPinned}
					onActivate={opened("RNA-001:35–52")}
					onRemove={() => setSaid("removed the selection chip")}
				/>
				<RefChip
					kind="region"
					label="RNA-001 Stem 3 · v1"
					onActivate={opened("RNA-001 Stem 3 · v1")}
					onRemove={() => undefined}
				/>
				<RefChip
					kind="mark"
					label="RNA-001"
					range="35–52"
					actor={agent}
					onActivate={opened("RNA-001:35–52")}
					onRemove={() => undefined}
				/>
				<RefChip
					kind="mark"
					label="RNA-004"
					range="40–58"
					actor={{ kind: "agent", number: 2, external: true }}
					onActivate={opened("RNA-004:40–58")}
					onRemove={() => undefined}
				/>
			</Row>
			<Row label="Loading (a skeleton after 200 ms): its room is there from the first frame, so that what follows does not move">
				<LoadsAgain>
					<p className="max-w-[60ch] text-sm leading-7">
						The stem in <RefChip inline kind="record" label="RNA-001" loading />{" "}
						<span data-slot="after">matches RNA-004.</span>
					</p>
				</LoadsAgain>
			</Row>
			<Row label="With its peek: point at it, or move focus to it with Tab">
				<RefChip
					kind="record"
					label="RNA-007"
					range="35–52"
					peek={peekSent}
					onActivate={opened("RNA-007:35–52")}
				/>
				<RefChip
					kind="record"
					label="RNA-001"
					peek={peekRna001}
					onActivate={opened("RNA-001")}
					onRemove={() => undefined}
				/>
			</Row>
			<Row label="Tray: remove a chip and focus goes to the next, else the previous, else the add button (else the heading)">
				<div className="w-full max-w-[420px] rounded-md border border-line bg-ink-2 p-2">
					<RefChipTray
						heading="Attached to this message"
						chips={trayChips}
						onRemove={(id) =>
							setTrayChips((chips) => chips.filter((c) => c.id !== id))
						}
						emptyAction={
							<button
								type="button"
								className="inline-flex min-h-(--control-min-height-sm) w-fit items-center rounded-md border border-line-2 bg-ink-3 px-2.5 text-xs font-medium text-chalk hover:bg-ink-4"
								onClick={() =>
									setTrayChips([
										{
											id: "e",
											kind: "record",
											label: "RNA-001",
											range: "35–52",
											peek: peekFor("region", "RNA-001:35–52", "v3"),
											onActivate: opened("RNA-001:35–52"),
										},
										{
											id: "d",
											kind: "dataset",
											label: "rfam-pilot.csv",
											peek: peekFor("dataset", "rfam-pilot.csv", "v2"),
											onActivate: opened("rfam-pilot.csv"),
										},
									])
								}
							>
								Add references
							</button>
						}
					/>
				</div>
				{/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a stand-in for a row or a message that acts on a click; the point is that the peek's card is drawn elsewhere and still sits inside it in the component tree */}
				<div
					data-slot="acts-on-click"
					className="flex w-fit items-center gap-2 rounded-md border border-dashed border-line-2 px-2 py-1.5 text-xs text-quiet"
					onClick={() => setSaid("opened the message")}
					onDoubleClick={() => setSaid("opened the message")}
					onContextMenu={() => setSaid("opened the message")}
				>
					<span>A message that opens on a click:</span>
					<RefChip
						kind="record"
						label="RNA-009"
						range="5–12"
						peek={peekFor("region", "RNA-009:5–12", "v3")}
						onActivate={() => setSaid("opened RNA-009:5–12")}
					/>
				</div>
				<button
					type="button"
					// Not `disabled`: a button that is disabled while it has focus drops focus to the page, and the test of focus
					// that stays where it was put needs this button to keep it.
					aria-disabled={
						trayChips.some((chip) => chip.id === "b") ? undefined : true
					}
					onClick={() =>
						setTrayChips((chips) => chips.filter((chip) => chip.id !== "b"))
					}
					className="inline-flex min-h-(--control-min-height-sm) w-fit items-center rounded-md border border-line-2 bg-ink-3 px-2.5 text-xs font-medium text-chalk hover:bg-ink-4 aria-disabled:cursor-not-allowed aria-disabled:text-quiet"
				>
					Remove Figure-2 from outside the tray
				</button>
			</Row>
		</Section>
	);
}

// --- Peek ----------------------------------------------------------------------------------------------------------

/** A button that has a peek and opens a menu: the one place where focus handed back by a menu must not open the peek. */
function PeekMenuButton(props: React.ComponentProps<"button">) {
	return (
		<PeekCard content={peekRecord}>
			<button
				type="button"
				{...props}
				className="inline-flex min-h-(--control-min-height-sm) items-center rounded-md border border-line-2 bg-ink-3 px-2.5 text-xs font-medium text-chalk hover:bg-ink-4"
			/>
		</PeekCard>
	);
}

/**
 * A button whose peek is loading when it opens and ready 600 ms after the pointer or the focus arrived: the card grows when the
 * preview comes, and is placed again (a card above its anchor must not grow down over it).
 */
function LoadingPeekButton() {
	const [ready, setReady] = useState(false);
	const timer = useRef<number | undefined>(undefined);
	const load = () => {
		window.clearTimeout(timer.current);
		setReady(false);
		timer.current = window.setTimeout(() => setReady(true), 600);
	};
	return (
		<PeekCard
			content={{
				...peekRna001,
				status: ready ? "ready" : "loading",
			}}
		>
			<button
				type="button"
				onPointerEnter={load}
				onFocus={load}
				className="inline-flex min-h-(--control-min-height-sm) items-center rounded-md border border-line-2 bg-ink-3 px-2.5 text-xs font-medium text-chalk hover:bg-ink-4"
			>
				A peek that loads
			</button>
		</PeekCard>
	);
}

function Peeks() {
	const [said, setSaid] = useState("none");
	return (
		<Section title="Peek card">
			<p className="text-xs text-quiet">
				The cards as they look when open; the chips above and the buttons here
				open the real peek.
			</p>
			<div className="grid gap-3 sm:grid-cols-2">
				{[
					["Ready, first lines", peekRecord],
					[
						"Ready, for a chip in the tray",
						{
							...peekSent,
							note: refPeekNote("current", {
								label: "RNA-007:35–52",
								version: "v3",
							}),
						},
					],
					...(
						[
							["Older: a newer version exists", "stale", "v4"],
							["Older: removed since", "stale", "deleted"],
							["Version not kept", "gone", undefined],
							["File not found", "missing", undefined],
							["Not found in this project", "unresolved", undefined],
						] as const
					).map(([label, state, latest]) => [
						`Chip peek, ${label.toLowerCase()}`,
						// What each card is about: a figure, a file that is not there, a range that matches nothing (no facts at all).
						state === "missing"
							? {
									...peekFor("file", "notes.md"),
									note: refPeekNote(state, { label: "notes.md" }),
								}
							: state === "unresolved"
								? {
										kind: "region" as const,
										name: "RNA-009:1–20",
										unmatched: true,
										note: refPeekNote(state, { label: "RNA-009:1–20" }),
									}
								: {
										...peekFor("artifact", "Figure-2", "v2"),
										note: refPeekNote(state, {
											label: "Figure-2",
											version: "v2",
											latest,
										}),
									},
					]),
					["Loading", { ...peekRecord, status: "loading" as const }],
					["Empty", { ...peekRecord, status: "empty" as const }],
					[
						"Error",
						{
							...peekRecord,
							status: "error" as const,
						},
					],
					[
						"No preview: a file of a format Studio does not draw, changed by someone else",
						{
							kind: "file" as const,
							name: "plate-reader-export.xlsx",
							version: "v1",
							path: "exports/plate-reader-export.xlsx",
							lastChange: { when: "today", actor: outside },
						},
					],
				].map(([label, content]) => (
					<div key={label as string} className="grid min-w-0 gap-1">
						<div className="text-2xs text-quiet">{label as string}</div>
						<div className="rounded-lg border border-line-2 bg-ink-2 px-2.5 py-2 shadow-[var(--shadow-pop)]">
							<PeekCardBody content={content as PeekContent} />
						</div>
					</div>
				))}
			</div>
			<Row label="A peek on a button">
				<PeekCard content={peekRecord}>
					<button
						type="button"
						className="inline-flex min-h-(--control-min-height-sm) items-center rounded-md border border-line-2 bg-ink-3 px-2.5 text-xs font-medium text-chalk hover:bg-ink-4"
					>
						RNA-008 peek
					</button>
				</PeekCard>
			</Row>
			<Row label="A peek that loads: it opens loading, grows when the preview arrives, and is placed again">
				<LoadingPeekButton />
			</Row>
			<Row label="A peek and a menu on one button: closing the menu does not open the peek">
				<DropdownMenu
					label="Resource actions"
					entries={[
						{
							id: "open",
							label: "Open",
							onSelect: () => setSaid("opened the resource"),
						},
						{
							id: "copy",
							label: "Copy reference",
							onSelect: () => setSaid("copied the reference"),
						},
					]}
				>
					<PeekMenuButton>Resource with a peek and a menu</PeekMenuButton>
				</DropdownMenu>
			</Row>
			<Said text={said} />
		</Section>
	);
}

// --- Tabs ----------------------------------------------------------------------------------------------------------

const firstTabs: TabItem[] = [
	{ id: "t1", kind: "dataset", name: "rfam-pilot.csv" },
	{ id: "t2", kind: "record", name: "RNA-001", unsaved: true },
	{
		id: "t3",
		kind: "artifact",
		name: "Figure-2",
		unseen: { actor: agent, verb: "opened" },
		openedBy: agent,
	},
	{ id: "t4", kind: "run", name: "Run 7", pointed: agent },
];

const manyTabs: TabItem[] = [
	...firstTabs,
	{
		id: "t5",
		kind: "file",
		name: "notes.md",
		unseen: { actor: outside },
		openedBy: tool,
	},
	{ id: "t6", kind: "record", name: "RNA-002" },
	{ id: "t7", kind: "record", name: "RNA-003", unsaved: true },
	{ id: "t8", kind: "model", name: "Embedding model" },
	{
		id: "t9",
		kind: "experiment",
		name: "Probe on layer 12",
		unseen: { actor: agent },
	},
	{ id: "t10", kind: "job", name: "Job 14" },
];

function Strip({
	label,
	initial,
	width,
}: {
	label: string;
	initial: TabItem[];
	width?: number;
}) {
	const [tabs, setTabs] = useState(initial);
	const [selected, setSelected] = useState<string | null>(
		initial[0]?.id ?? null,
	);
	const [said, setSaid] = useState("none");
	// A close is a request, for one tab or for several. When any of the tabs has unsaved edits the host asks once for the lot, and
	// nothing closes until it is answered; otherwise they close at once.
	const [asking, setAsking] = useState<TabCloseRequest>({
		tabs: [initial[0]],
		unsaved: [],
	});
	const [open, setOpen] = useState(false);
	const askedAt = useRef(0);
	const box = useRef<HTMLDivElement>(null);
	const strip = () =>
		box.current?.querySelector<HTMLElement>('[data-slot="tab-strip"]') ?? null;
	const closeNow = (list: TabItem[], words: string) => {
		const ids = new Set(list.map((t) => t.id));
		setTabs((all) => {
			const first = all.findIndex((t) => ids.has(t.id));
			const rest = all.filter((t) => !ids.has(t.id));
			if (selected && ids.has(selected))
				setSelected(rest[Math.min(first, rest.length - 1)]?.id ?? null);
			return rest;
		});
		setSaid(
			list.length === 1
				? `${words} ${list[0].name}`
				: `${words} ${list.length} tabs`,
		);
	};
	const request = (asked: TabCloseRequest) => {
		// A request to close no tab is not a thing a person can ask for: Close other tabs, with no other, is unavailable. If one
		// arrives anyway the line says so, so that a menu item that ran when it should not have is seen.
		if (asked.tabs.length === 0) return setSaid("asked to close no tab");
		if (asked.unsaved.length === 0) return closeNow(asked.tabs, "closed");
		askedAt.current = tabs.indexOf(asked.tabs[0]);
		setAsking(asked);
		setOpen(true);
	};
	const one =
		asking.tabs.length === 1 && asking.unsaved.length === 1
			? asking.tabs[0]
			: null;
	return (
		<div ref={box} className="grid gap-1" style={{ width: width ?? "100%" }}>
			<TabStrip
				label={label}
				tabs={tabs}
				selectedId={selected}
				onSelect={(id) => {
					setSelected(id);
					setTabs((all) =>
						all.map((t) =>
							t.id === id ? { ...t, unseen: undefined, pointed: undefined } : t,
						),
					);
				}}
				onClose={request}
				onSplit={(id) =>
					setSaid(`split ${tabs.find((t) => t.id === id)?.name} to the right`)
				}
				onMoveToNewGroup={(id) =>
					setSaid(`moved ${tabs.find((t) => t.id === id)?.name} to a new group`)
				}
				emptyAction={
					<button
						type="button"
						className="inline-flex min-h-(--control-min-height-sm) items-center rounded-md border border-line-2 bg-ink-3 px-2.5 text-xs font-medium text-chalk hover:bg-ink-4"
						onClick={() => {
							setTabs(initial);
							setSelected(initial[0]?.id ?? null);
						}}
					>
						Open a dataset
					</button>
				}
				status={tabs.length === 0 ? "empty" : "ready"}
			/>
			<Said text={said} />
			<ConfirmDialog
				open={open}
				content={
					one
						? unsavedContentFor(one.name, one.kind)
						: unsavedManyContentFor(asking)
				}
				returnFocusTo={(how) => {
					const root = strip();
					if (!root) return null;
					// Kept: back to the first tab that was asked about. Closed (either way): where a closed tab sends focus, the tab
					// that took its place.
					if (how === "cancelled")
						return root.querySelector<HTMLElement>(
							`[data-tab-id="${CSS.escape(asking.tabs[0].id)}"] [role="tab"]`,
						);
					return tabFocusAfterClose(root, askedAt.current);
				}}
				onCancel={() => {
					setSaid(
						one
							? `kept ${one.name} open`
							: `kept ${asking.tabs.length} tabs open`,
					);
					setOpen(false);
				}}
				onExtra={() => {
					setOpen(false);
					closeNow(asking.tabs, "saved and closed");
				}}
				onConfirm={() => {
					setOpen(false);
					closeNow(asking.tabs, "closed without saving");
				}}
			/>
		</div>
	);
}

function Tabs() {
	return (
		<Section title="Tab strip">
			<Row label="Kind icon, unseen mark, name, close button; a filled dot while there are unsaved edits, and the tab’s name says so. Closing is a request, by the button, by Delete or by the tab’s menu: the strip only reports it and the host asks first when there are unsaved edits (RNA-001 here). Mod+W, which the menu lists, belongs to the shell and does nothing in this gallery.">
				<Strip label="Canvas tabs" initial={firstTabs} />
			</Row>
			<Row label="Too many for the width: it scrolls, and a menu lists them all">
				<Strip label="Narrow canvas tabs" initial={manyTabs} width={380} />
			</Row>
			<Row label="Loading, empty, error">
				<div className="grid w-full gap-2">
					<TabStrip
						label="Loading tabs"
						tabs={[]}
						selectedId={null}
						onSelect={() => undefined}
						onClose={() => undefined}
						status="loading"
					/>
					<TabStrip
						label="No tabs"
						tabs={[]}
						selectedId={null}
						onSelect={() => undefined}
						onClose={() => undefined}
						status="empty"
						emptyText="Nothing is open."
					/>
					<TabStrip
						label="Tabs that failed"
						tabs={[]}
						selectedId={null}
						onSelect={() => undefined}
						onClose={() => undefined}
						status="error"
						error="Your open tabs could not be restored."
						onRetry={() => undefined}
					/>
				</div>
			</Row>
		</Section>
	);
}

// --- Menus ---------------------------------------------------------------------------------------------------------

function Menus() {
	const [said, setSaid] = useState("none");
	const [wrap, setWrap] = useState(true);
	const [grid, setGrid] = useState(false);
	// "Remove…" asks first: the menu item opens the confirmation, and focus goes back to what opened the menu.
	const [removing, setRemoving] = useState(false);
	// A menu whose unavailable entries have actions of their own, as a host's would (its reason is what stops them): choosing
	// one does nothing, so the line and the choices below stay as they were.
	const [sort, setSort] = useState("name");
	const [pinned, setPinned] = useState(false);
	const dropdownTrigger = useRef<HTMLButtonElement>(null);
	const contextTrigger = useRef<HTMLButtonElement>(null);
	const returnTo = useRef<HTMLElement | null>(null);
	const menuSaid = useRef<HTMLParagraphElement>(null);
	const entriesFor = (
		from: React.RefObject<HTMLElement | null>,
	): MenuEntry[] => [
		{ type: "heading", id: "view", label: "Dataset" },
		{
			id: "open",
			label: "Open",
			icon: FolderOpen,
			shortcut: "Enter",
			onSelect: () => setSaid("Open"),
		},
		{
			id: "rename",
			label: "Rename…",
			icon: Pencil,
			shortcut: "F2",
			onSelect: () => setSaid("Rename"),
		},
		{ type: "separator", id: "s1" },
		{
			type: "check",
			id: "wrap",
			label: "Wrap long lines",
			checked: wrap,
			onCheckedChange: setWrap,
		},
		{
			type: "check",
			id: "grid",
			label: "Show gridlines",
			checked: grid,
			onCheckedChange: setGrid,
		},
		{ type: "separator", id: "s2" },
		{
			id: "export",
			label: "Export…",
			icon: Download,
			unavailable: "Nothing selected",
		},
		{
			id: "remove",
			label: "Remove…",
			icon: Trash2,
			danger: true,
			shortcut: "Mod+Backspace",
			onSelect: () => {
				returnTo.current = from.current;
				setRemoving(true);
			},
		},
	];
	const entries = entriesFor(dropdownTrigger);
	const trigger = (name: string, ref?: React.Ref<HTMLButtonElement>) => (
		<button
			ref={ref}
			type="button"
			className="inline-flex min-h-(--control-min-height) items-center rounded-md border border-line-2 bg-ink-3 px-3 text-sm font-medium text-chalk hover:bg-ink-4"
		>
			{name}
		</button>
	);
	return (
		<Section title="Menu">
			<Row label="Dropdown, and every state">
				<DropdownMenu entries={entries} label="Dataset actions">
					{trigger("Dataset actions", dropdownTrigger)}
				</DropdownMenu>
				<DropdownMenu
					label="Sort and share"
					entries={[
						{
							type: "radio",
							id: "name",
							label: "Sort by name",
							checked: sort === "name",
							onSelect: () => {
								setSort("name");
								setSaid("Sort by name");
							},
						},
						{
							type: "radio",
							id: "date",
							label: "Sort by date",
							checked: sort === "date",
							onSelect: () => {
								setSort("date");
								setSaid("Sort by date");
							},
						},
						{
							type: "radio",
							id: "size",
							label: "Sort by size",
							checked: sort === "size",
							unavailable: "Sizes are not known yet",
							onSelect: () => {
								setSort("size");
								setSaid("Sort by size");
							},
						},
						{ type: "separator", id: "s3" },
						{
							type: "check",
							id: "pin",
							label: "Pin to the top",
							checked: pinned,
							unavailable: "Nothing selected",
							onCheckedChange: (on) => {
								setPinned(on);
								setSaid(on ? "Pinned" : "Unpinned");
							},
						},
						{
							id: "share",
							label: "Share…",
							unavailable: "Not signed in",
							onSelect: () => setSaid("Share"),
						},
					]}
				>
					{trigger("Sort and share")}
				</DropdownMenu>
				<DropdownMenu entries={[]} status="loading" label="Loading menu">
					{trigger("Loading menu")}
				</DropdownMenu>
				<DropdownMenu
					entries={[]}
					status="empty"
					emptyText="No sessions yet."
					emptyAction={{
						id: "new",
						label: "New session",
						onSelect: () => setSaid("New session"),
					}}
					label="Empty menu"
				>
					{trigger("Empty menu")}
				</DropdownMenu>
				<DropdownMenu
					entries={[]}
					status="error"
					error="The session list could not be read."
					onRetry={() => setSaid("Retry")}
					label="Menu that failed"
				>
					{trigger("Menu that failed")}
				</DropdownMenu>
			</Row>
			<Row label="Context menu: secondary click, long press, the Menu key or Shift+F10 on the box; the box is a button that holds nothing else, so Enter and Space open it too">
				<ContextMenu
					entries={entriesFor(contextTrigger)}
					label="Row actions"
					opensOnActivation
				>
					<button
						ref={contextTrigger}
						type="button"
						className="flex min-h-(--row-min-height) w-64 items-center rounded-sm border border-dashed border-line-2 px-3 text-left text-sm text-quiet hover:bg-ink-3"
					>
						rfam-pilot.csv
					</button>
				</ContextMenu>
			</Row>
			<Said text={said} ref={menuSaid} />
			<ConfirmDialog
				open={removing}
				content={removeContent}
				returnFocusTo={(how) =>
					how === "confirmed" ? menuSaid.current : returnTo.current
				}
				onCancel={() => {
					setSaid("kept notes.md");
					setRemoving(false);
				}}
				onConfirm={() => {
					setSaid("removed notes.md from the project");
					setRemoving(false);
				}}
			/>
		</Section>
	);
}

// --- Confirm dialog ------------------------------------------------------------------------------------------------

// Both outcomes are written, the acting button is never the filled accent, and the object is a row, not a field. The default
// removal of ADR 0003 (section 6) archives and deletes no file: the resource leaves the project, its file stays in the project
// folder, and History brings it back. Replacing another actor's version is what a restore does.
const removeContentFor = (name: string, kind: ShownKind): ConfirmContent => ({
	title: `Remove ${name} from this project?`,
	subject: { kind, name },
	consequence: `${name} leaves the project. Its file stays in the project folder.`,
	safeConsequence: "Nothing changes.",
	undo: `You can bring ${name} back from History.`,
	undoable: true,
	confirmLabel: "Remove",
	cancelLabel: "Keep it",
});
const removeContent = removeContentFor("notes.md", "file");

const restoreContent: ConfirmContent = {
	title: "Restore Figure-2 to version 2?",
	subject: {
		kind: "artifact",
		name: "Figure-2",
		detail: "version 3 is the newest",
	},
	consequence: "A copy of version 2 becomes version 4, the newest.",
	safeConsequence: "Version 3 stays the newest.",
	undo: "Version 3, which Agent 1 made, stays in History.",
	undoable: true,
	confirmLabel: "Restore as version 4",
	cancelLabel: "Keep version 3",
};

const stopContent: ConfirmContent = {
	title: "Stop job 14?",
	subject: {
		kind: "job",
		name: "Job 14 · Train probe",
		detail: "running for 4 min",
	},
	consequence: "The job stops now. Results written so far are kept.",
	safeConsequence: "The job keeps running.",
	undo: "This cannot be undone: a stopped job cannot be resumed. To run it again, start a new job.",
	undoable: false,
	confirmLabel: "Stop job",
	workingLabel: "Stopping…",
	cancelLabel: "Keep running",
};

// A tab with unsaved edits is the one case with a third action: the choice has three outcomes and "Save and close" is neither
// of the other two.
const unsavedContentFor = (name: string, kind: ShownKind): ConfirmContent => ({
	title: `Close ${name} without saving?`,
	subject: { kind, name },
	consequence: `${name} has edits you have not saved. Closing without saving loses them.`,
	safeConsequence: "The tab stays open with your edits.",
	extra: {
		label: "Save and close",
		consequence: "Saves your edits as a new version, then closes the tab.",
	},
	undo: "This cannot be undone.",
	undoable: false,
	confirmLabel: "Close without saving",
	cancelLabel: "Keep editing",
});
const unsavedContent = unsavedContentFor("RNA-001", "record");

// Closing several tabs at once (Close other tabs): one question for the lot, with the tabs that have unsaved edits listed. The
// same three choices; the tabs without edits close with the rest.
const unsavedManyContentFor = ({
	tabs,
	unsaved,
}: TabCloseRequest): ConfirmContent => ({
	title: `Close ${tabs.length} tabs?`,
	subject: unsaved.map((tab) => ({
		kind: tab.kind,
		name: tab.name,
		detail: "unsaved edits",
	})),
	consequence:
		unsaved.length === 1
			? `${unsaved[0].name} has edits you have not saved. Closing without saving loses them.`
			: `${unsaved.length} of them have edits you have not saved. Closing without saving loses them.`,
	safeConsequence: "No tab closes, and your edits stay.",
	extra: {
		label: unsaved.length === 1 ? "Save and close" : "Save all and close",
		consequence:
			"Saves your edits as a new version of each, then closes the tabs.",
	},
	undo: "This cannot be undone.",
	undoable: false,
	confirmLabel: "Close without saving",
	cancelLabel: "Keep editing",
});

// A confirmation is for what cannot be undone, so removing a reference from a message has none: the chip goes at once, and the
// host offers Undo (the toast comes with the shell, B08). Sending a message does ask when a reference in it cannot be read, and
// its sentence holds that reference with its peek: Escape closes the peek first, and the dialog stays.
const sendContent: ConfirmContent = {
	title: "Send with a reference the agent cannot read?",
	subject: {
		kind: "artifact",
		name: "Figure-2",
		detail: "version 2 was not kept",
	},
	consequence: (
		<>
			The agent cannot read{" "}
			<RefChip
				inline
				kind="artifact"
				label="Figure-2"
				state="gone"
				version="v2"
				peek={peekFor("artifact", "Figure-2", "v2")}
				onActivate={() => undefined}
			/>{" "}
			and answers without it.
		</>
	),
	safeConsequence: "The message stays in the box, with its references.",
	undo: "A message that is sent cannot be taken back.",
	undoable: false,
	confirmLabel: "Send anyway",
	cancelLabel: "Keep editing",
};

const stopFailed =
	"Studio did not hear back from Job 14. It may still be running. Its row in Jobs shows its state.";

function Dialogs() {
	const [open, setOpen] = useState<
		"remove" | "restore" | "stop" | "send" | null
	>(null);
	const [attempts, setAttempts] = useState(0);
	const [busy, setBusy] = useState(false);
	const [said, setSaid] = useState("none");
	const shown = useRef(false);
	shown.current = open === "stop";
	const saidLine = useRef<HTMLParagraphElement>(null);
	const contents = {
		remove: removeContent,
		restore: restoreContent,
		stop: stopContent,
		send: sendContent,
	};
	// What each dialog's answer did, in the words of the thing, as the host would say it.
	const kept = {
		remove: "kept notes.md",
		restore: "kept version 3 as the newest",
		stop: "Job 14 keeps running",
		send: "kept editing the message",
	};
	const done = {
		remove: "removed notes.md from the project",
		restore: "restored Figure-2 as version 4",
		stop: "stopped Job 14",
		send: "sent the message",
	};
	const content: ConfirmContent | null = open
		? {
				...contents[open],
				busy: open === "stop" && busy,
				error:
					open === "stop" && attempts === 1 && !busy ? stopFailed : undefined,
			}
		: null;
	const launch = (
		kind: "remove" | "restore" | "stop" | "send",
		label: string,
	) => (
		<button
			type="button"
			onClick={() => {
				setAttempts(0);
				setOpen(kind);
			}}
			className="inline-flex min-h-(--control-min-height) items-center rounded-md border border-line-2 bg-ink-3 px-3 text-sm font-medium text-chalk hover:bg-ink-4"
		>
			{label}
		</button>
	);
	return (
		<Section title="Confirm dialog">
			<div className="grid gap-3 sm:grid-cols-2">
				{[
					["Removing an artifact: can be undone", removeContent],
					[
						"Replacing another actor's version, as a restore does",
						restoreContent,
					],
					["Stopping a job: cannot be undone", stopContent],
					[
						"Closing a tab with unsaved edits: one third action",
						unsavedContent,
					],
					[
						"Working: Close stays usable, and closing does not cancel",
						{ ...stopContent, busy: true },
					],
					[
						"Failed: what is known and where to look",
						{ ...stopContent, error: stopFailed },
					],
					[
						"A long name with no hyphen or space to break at wraps and is never cut",
						removeContentFor(
							"rfam_pilot_umap_embedding_all_samples_final_review_copy_for_the_whole_group.csv",
							"dataset",
						),
					],
				].map(([label, c]) => (
					<div key={label as string} className="grid min-w-0 gap-1">
						<div className="text-2xs text-quiet">{label as string}</div>
						<ConfirmPanel content={c as ConfirmContent} />
					</div>
				))}
			</div>
			<Row label="The real dialog: the safe choice has focus; Escape is the safe choice. “Send with a reference…” stays as the example that the test of layers needs (a peek inside a dialog, which closes first); whether sending asks at all is B08’s to decide, since the chip in the tray already warns and a dialog at every send may be one question too many.">
				{launch("remove", "Remove an artifact…")}
				{launch("restore", "Restore a version…")}
				{launch("stop", "Stop a job…")}
				{launch("send", "Send with a reference…")}
			</Row>
			<Said text={said} ref={saidLine} />
			{content && (
				<ConfirmDialog
					open
					content={content}
					// After the action, focus goes to the line that records it (it does nothing on Enter); after a cancel, to the opener.
					returnFocusTo={(how) =>
						how === "confirmed" ? saidLine.current : null
					}
					onCancel={() => {
						// Closing while the stop runs does not cancel it: the timer below carries on.
						setSaid(
							busy
								? "closed the window; Job 14 is still being stopped"
								: kept[open ?? "remove"],
						);
						setOpen(null);
					}}
					onConfirm={() => {
						if (open !== "stop") {
							setSaid(done[open ?? "remove"]);
							setOpen(null);
							return;
						}
						// The first try fails, to show the error state; the second goes through.
						setBusy(true);
						setTimeout(() => {
							setBusy(false);
							if (attempts === 0) {
								if (shown.current) setAttempts(1);
								else
									setSaid("Job 14 did not answer, and the window was closed");
							} else {
								setSaid(done.stop);
								setOpen(null);
							}
						}, 500);
					}}
				/>
			)}
		</Section>
	);
}

// --- List rows -----------------------------------------------------------------------------------------------------

type RowSpec = {
	id: string;
	name: string;
	kind: ListRowKind;
	meta?: string;
	unseen?: { actor: ShownActor; verb?: ChangeVerb };
	pointed?: Extract<ShownActor, { kind: "agent" }>;
};
type ListRowKind = NonNullable<React.ComponentProps<typeof ListRow>["kind"]>;

const rowSpecs: RowSpec[] = [
	{ id: "r1", name: "rfam-pilot.csv", kind: "dataset", meta: "v2" },
	{ id: "r2", name: "RNA-001 · tRNA-Phe", kind: "record", meta: "v3" },
	{
		id: "r3",
		name: "Figure-2",
		kind: "artifact",
		meta: "v4",
		unseen: { actor: agent },
	},
	// What an agent made: "new", not "changed".
	{
		id: "r7",
		name: "Figure-3",
		kind: "artifact",
		meta: "v1",
		unseen: { actor: agent, verb: "created" },
	},
	{
		id: "r4",
		name: "umap-embedding.csv",
		kind: "dataset",
		meta: "v1",
		pointed: agent,
	},
	{
		id: "r5",
		name: "notes.md",
		kind: "file",
		// Changed, so it is past its first version: "changed" beside "v1" was read as edits that are not saved yet.
		meta: "v2",
		unseen: { actor: outside },
	},
	{ id: "r6", name: "Job 14", kind: "job", meta: "running" },
];

function Rows() {
	const [rows, setRows] = useState(rowSpecs);
	const [selected, setSelected] = useState<string | null>("r2");
	const [inView, setInView] = useState<string | null>("r1");
	const [said, setSaid] = useState("none");
	// Delete on a row asks: the row goes only on "Remove", and focus then goes to the row that took its place.
	const [asking, setAsking] = useState<RowSpec>(rowSpecs[0]);
	const [open, setOpen] = useState(false);
	const removedAt = useRef(0);
	const explorer = useRef<HTMLDivElement>(null);
	const explorerSaid = useRef<HTMLParagraphElement>(null);
	return (
		<Section title="List row">
			<div className="grid gap-3 sm:grid-cols-2">
				<div className="grid gap-1">
					<div className="text-2xs text-quiet">
						The four cases: neither, selected (the wash and the full-height
						bar), in view (the words "in view", nothing else), and both.
					</div>
					<div className="grid gap-1 rounded-md border border-line bg-ink-2 py-1">
						<ListRows label="Neither selected nor in view">
							<ListRow id="case-neither" name="alpha.csv" kind="dataset" />
						</ListRows>
						<ListRows label="Selected only">
							<ListRow
								id="case-selected"
								name="beta.csv"
								kind="dataset"
								selected
							/>
						</ListRows>
						<ListRows label="In view only">
							<ListRow
								id="case-in-view"
								name="gamma.csv"
								kind="dataset"
								inView
							/>
						</ListRows>
						<ListRows label="Selected and in view">
							<ListRow
								id="case-both"
								name="delta.csv"
								kind="dataset"
								selected
								inView
							/>
						</ListRows>
					</div>
					<div className="text-2xs text-quiet">
						A change nobody has looked at has the mark before the name and one
						word after it ("changed", "new", "opened"); the row in view has
						neither, because it is being looked at. A badge says "Agent 1 points
						here". Arrows move, Enter opens, Delete (Command+Backspace on a Mac)
						asks to remove.
					</div>
					<div
						ref={explorer}
						className="rounded-md border border-line bg-ink-2 py-1"
					>
						<ListRows
							label="Explorer"
							onRemove={(id) => {
								const at = rows.findIndex((r) => r.id === id);
								if (at === -1) return;
								removedAt.current = at;
								setAsking(rows[at]);
								setOpen(true);
							}}
							emptyText="Nothing is open here."
							status={rows.length === 0 ? "empty" : "ready"}
							emptyAction={
								<button
									type="button"
									className="inline-flex min-h-(--control-min-height-sm) w-fit items-center rounded-md border border-line-2 bg-ink-3 px-2.5 text-xs font-medium text-chalk hover:bg-ink-4"
									onClick={() => setRows(rowSpecs)}
								>
									Show the files
								</button>
							}
						>
							{rows.map((r) => (
								<ListRow
									key={r.id}
									{...r}
									selected={selected === r.id}
									inView={inView === r.id}
									onActivate={() => {
										setSelected(r.id);
										setInView(r.id);
										setSaid(`opened ${r.name}`);
									}}
								/>
							))}
						</ListRows>
					</div>
					<Said text={said} ref={explorerSaid} />
					<div className="grid gap-1">
						<div className="text-2xs text-quiet">
							A count after the name: a count of 0 is a count, drawn and named
						</div>
						<div className="rounded-md border border-line bg-ink-2 py-1">
							<ListRows label="Counts">
								<ListRow
									id="count-open"
									name="Open comments"
									kind="file"
									trailing={3}
								/>
								<ListRow
									id="count-none"
									name="Resolved comments"
									kind="file"
									trailing={0}
								/>
							</ListRows>
						</div>
					</div>
					<div className="grid gap-1">
						<div className="text-2xs text-quiet">
							The same resources in a second list (History): each row has its
							own id on the page
						</div>
						<div className="rounded-md border border-line bg-ink-2 py-1">
							<ListRows label="History">
								<ListRow
									id="r1"
									name="rfam-pilot.csv"
									kind="dataset"
									meta="v1"
								/>
								<ListRow
									id="r2"
									name="RNA-001 · tRNA-Phe"
									kind="record"
									meta="v2"
								/>
							</ListRows>
						</div>
					</div>
					<button
						type="button"
						className="inline-flex min-h-(--control-min-height-sm) w-fit items-center rounded-md border border-line-2 bg-ink-3 px-2.5 text-xs font-medium text-chalk hover:bg-ink-4"
						onClick={() =>
							// The host removes a row without anybody having asked here, as when a file is deleted outside Studio.
							window.setTimeout(() => {
								setRows((all) => all.filter((r) => r.id !== "r2"));
								setSaid("RNA-001 was removed outside Studio");
							}, 150)
						}
					>
						Remove RNA-001 from outside Studio
					</button>
					<ConfirmDialog
						open={open}
						content={removeContentFor(asking.name, asking.kind)}
						returnFocusTo={(how) => {
							if (how === "cancelled") return null;
							const box = explorer.current;
							const list = box?.firstElementChild as HTMLElement | null;
							if (!box || !list) return explorerSaid.current;
							return removalCandidates(
								Array.from(
									list.querySelectorAll<HTMLElement>('[role="option"]'),
								),
								removedAt.current,
								list,
							)[0];
						}}
						onCancel={() => {
							setSaid(`kept ${asking.name}`);
							setOpen(false);
						}}
						onConfirm={() => {
							setRows((all) => all.filter((r) => r.id !== asking.id));
							setSaid(`removed ${asking.name}`);
							setOpen(false);
						}}
					/>
				</div>
				<div className="grid content-start gap-3">
					<div className="grid gap-1">
						<div className="text-2xs text-quiet">Loading</div>
						<LoadsAgain>
							<ListRows label="Loading list" status="loading" />
							<p data-slot="after" className="pt-1 text-2xs text-quiet">
								Under the list
							</p>
						</LoadsAgain>
					</div>
					<div className="grid gap-1">
						<div className="text-2xs text-quiet">Empty</div>
						<ListRows
							label="Empty list"
							status="empty"
							emptyText="No history yet. Changes appear here when somebody makes one."
						/>
					</div>
					<div className="grid gap-1">
						<div className="text-2xs text-quiet">Error</div>
						<ListRows
							label="List that failed"
							status="error"
							error="History could not be read: another program is using the project folder."
							onRetry={() => undefined}
						/>
					</div>
				</div>
			</div>
		</Section>
	);
}

// --- Page ----------------------------------------------------------------------------------------------------------

function Panel({ theme }: { theme: Theme }) {
	const [overlay, setOverlay] = useState<HTMLElement | null>(null);
	// Overlays go in an element of their own under the body, with this panel's theme, so that they are not clipped by the panel
	// and take the panel's tokens.
	useEffect(() => {
		const element = document.createElement("div");
		element.dataset.theme = theme;
		element.dataset.overlay = theme;
		element.style.display = "contents";
		document.body.append(element);
		setOverlay(element);
		return () => element.remove();
	}, [theme]);
	return (
		<section
			aria-label={theme === "dark" ? "Dark theme" : "Light theme"}
			data-theme={theme}
			className="grid min-w-0 content-start gap-7 rounded-xl border border-line bg-ink p-4 text-chalk"
		>
			<h2 className="title-section">
				{theme === "dark" ? "Dark theme" : "Light theme"}
			</h2>
			{overlay && (
				<PortalContainerContext value={overlay}>
					<Marks />
					<Chips />
					<Peeks />
					<Tabs />
					<Menus />
					<Dialogs />
					<Rows />
				</PortalContainerContext>
			)}
		</section>
	);
}

export function ComponentGallery() {
	const [preference, setPreference] = useState<ThemePreference>(
		readThemePreference(),
	);
	return (
		<div className="mx-auto grid max-w-[1400px] gap-6 px-4 py-8">
			<header className="flex flex-wrap items-end justify-between gap-4">
				<div className="grid gap-1">
					<span className="eyebrow">Development</span>
					<h1 className="title-page">Components</h1>
					<p className="text-sm text-quiet">
						docs/design/design-system.md, section 6. Each panel sets its own
						theme; the page's theme follows this switch.
					</p>
				</div>
				<SegmentedControl
					aria-label="Page theme"
					value={preference}
					onValueChange={(v) => {
						setPreference(v);
						setThemePreference(v);
					}}
					items={[
						{ value: "system", label: "System" },
						{ value: "dark", label: "Dark" },
						{ value: "light", label: "Light" },
					]}
				/>
			</header>
			<div className="grid gap-6 lg:grid-cols-2">
				<Panel theme="dark" />
				<Panel theme="light" />
			</div>
		</div>
	);
}
