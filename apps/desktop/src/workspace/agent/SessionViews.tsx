// Where the person goes from one session to another: the sidebar's Sessions section, and the menu on the session's name in the
// panel's header (docs/design/workspace-interaction.md, section 8). Both are one list.
import { ChevronDown, Pencil, Power, Sparkles } from "lucide-react";
import {
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { growingButton } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { isCut, Tooltip } from "@/components/ui/tooltip";
import { DropdownMenu, type MenuEntry } from "@/design-system/components";
import { focusWithRing } from "@/design-system/focus";
import { cn } from "@/lib/utils";
import { useShell } from "../context";
import { NAME_KEY } from "../keys";
import { NameField, type Naming } from "../NameField";
import { COMMANDS, type PaletteEntry } from "../Palette";
import { SidebarList } from "../SidebarList";
import { AgentPanel, AgentStrip } from "./AgentPanel";
import { useShownSession } from "./AgentSessions";
import { type SessionRow, sessionRows } from "./sessionRows";
import type { Sessions, Unsaved } from "./sessions";

/** The rows as they are now. They are the same ones until a word in one of them changes. */
export function useSessionRows(sessions: Sessions): readonly SessionRow[] {
	const said = useSyncExternalStore(sessions.subscribe, () =>
		JSON.stringify(sessionRows(sessions)),
	);
	return useMemo(() => JSON.parse(said), [said]);
}

/**
 * Shows another session, and has it drawn when this returns: whoever puts the person into its panel next finds what is there, and
 * not what the one before it leaves behind.
 */
const switching = (to: () => void) => flushSync(to);

/** Leads to a session, with the person at what waits for them there, or else at the message box. */
export function useGoToSession(sessions: Sessions) {
	const { openAgentAt } = useShell();
	return (row: Row) => {
		shows(sessions, row);
		openAgentAt(spotOf(row));
	};
}
type Row = Pick<SessionRow, "key" | "id" | "state">;
const shows = (sessions: Sessions, { id, key }: Row) =>
	switching(() => {
		if (id) sessions.show(id);
		else sessions.showOpened(key);
	});
const spotOf = ({ state }: Row) =>
	state === "needs you" ? "request" : "composer";

/** For the frame's New session, which puts the person at the message box itself. */
export const newSessionIn = (sessions: Sessions) => () =>
	switching(sessions.startNew);

/** The most characters that the service keeps of a name. */
const LONGEST_NAME = 80;
const namingOf = (
	sessions: Sessions,
	{ id, agent, about, naming }: SessionRow,
): Naming | undefined =>
	id && naming
		? {
				...naming,
				// As it is when the field opens: the row need not have been drawn again since a name was not kept.
				get was() {
					return sessions.getsNamed(id) ?? naming.was;
				},
				get isOtherwise() {
					const next = sessions.getsNamed(id);
					return next === undefined ? naming.isOtherwise : !next;
				},
				label: `Name of ${agent}`,
				most: LONGEST_NAME,
				save: (name) => {
					// What is said of one before it is over, and so is trying that again.
					sessions.leavesUnnamed(id);
					return sessions.rename(id, name);
				},
				lost: (name, not) =>
					sessions.unnamed({ id, about: about ?? agent, name, ...not }),
			}
		: undefined;

/** What it is about, for that is how a person knows it again; the agent and its number while nothing was said in it. */
const titleOf = ({ about, agent }: SessionRow) => about ?? agent;
/** What closing does is in its name: what runs or waits ends with it. */
const closingOf = ({ isBusy }: SessionRow) =>
	isBusy ? "Stop and close" : "Close";
/** The notice about each session that did not close. */
const failedToClose = new Map<string, string | number>();
/** Closes it, and says what came of it where the line in the conversation is not on the screen. */
async function closes(sessions: Sessions, row: SessionRow) {
	const { id } = row;
	if (!id) return;
	const what = `“${shortened(titleOf(row))}”`;
	const not = await sessions.close(id);
	// Each is one of its own: pressing "Try again" takes the one before away, and would take the next one along.
	const before = failedToClose.get(id);
	if (before !== undefined) toast.dismiss(before);
	failedToClose.delete(id);
	const closed = sessions.closedAs(id);
	const line =
		row.key === sessions.get().shown &&
		document.querySelector("[data-slot=session-closed]:not(:empty)");
	// It goes on already, or says it itself.
	if (!closed || (line && (await isInSight(line)))) return;
	if (not) {
		const { why, isUnsure } = not;
		const notice = toast(
			`${what} ${isUnsure ? "may not have been" : "was not"} closed. ${why}`,
			{
				duration: 10_000,
				action: {
					label: "Try again",
					onClick: () => void closes(sessions, row),
				},
			},
		);
		failedToClose.set(id, notice);
	} else
		toast(
			`${what} is closed.${closed.hadAllowed ? " What you allowed has ended." : ""}`,
		);
}
/** Why a session cannot be renamed: in the menu, and where its key was pressed. */
const UNNAMABLE = {
	"not begun": [
		"Once its first message is sent",
		"This session can be renamed once its first message is sent",
	],
	"not read": [
		"Once the sessions have been read",
		"This session can be renamed once the sessions have been read",
	],
	unreadable: [
		"The sessions could not be read",
		"This session cannot be renamed now: the sessions could not be read",
	],
	removed: [
		"It is not in this project any more",
		"This session is not in this project any more, so it cannot be renamed",
	],
} as const;

const SHORT = 40;
const shortened = (text: string) =>
	text.length > SHORT ? `${text.slice(0, SHORT - 1).trimEnd()}…` : text;

/** The sessions for the palette: found by what they are about, and by the agent's number. The one in the panel can be renamed there. */
export function useSessionEntries(sessions: Sessions): PaletteEntry[] {
	const rows = useSessionRows(sessions);
	const shown = rows.find((row) => row.shown);
	const inPanel = shown?.naming && shown;
	return useMemo(
		() => [
			...rows.map((row) => ({
				// It is searched too.
				id: row.agent,
				group: "Sessions",
				label: titleOf(row),
				also: row.before,
				icon: Sparkles,
				value: row.state === "needs you" ? "Needs you" : row.told,
				onSelect: () => shows(sessions, row),
				leadsTo: spotOf(row),
			})),
			...(inPanel
				? [
						{
							id: "rename",
							group: COMMANDS,
							// Another row of the list can have the keyboard.
							label: `Rename “${shortened(titleOf(inPanel))}”`,
							icon: Pencil,
							shortcut: NAME_KEY,
							onSelect: () => sessions.names(true),
							leadsTo: "name",
						},
					]
				: []),
			...(shown?.isOpen
				? [
						{
							id: "close",
							group: COMMANDS,
							label: `${closingOf(shown)} “${shortened(titleOf(shown))}”`,
							icon: Power,
							onSelect: () => void closes(sessions, shown),
						},
					]
				: []),
		],
		[sessions, rows, shown, inPanel],
	);
}

/** A line that says something over the panel: a well, with the fills that show on one. */
const LINE =
	"mb-1 rounded-md bg-ink-3 pl-3 text-base [--fill-hover:var(--line-2)] [--fill:var(--ink-4)] forced-colors:border";

const notKept = ({ about, name, why, isGone, isUnsure }: Unsaved) => {
	const was = `“${shortened(about)}”`;
	if (isGone)
		return `${was} is not in this project any more, so it was not renamed.`;
	if (isUnsure)
		return name
			? `${was} may not have been renamed to “${name}”. ${why}`
			: `${was} may still have its name. ${why}`;
	return name
		? `${was} was not renamed to “${name}”. ${why}`
		: `${was} still has its name. ${why}`;
};

/** Whether it is on the screen: not folded away, and not where its list has been scrolled away from. */
const isInSight = (el: Element) =>
	new Promise<boolean>((tell) => {
		const looks = new IntersectionObserver(([{ intersectionRatio }]) => {
			looks.disconnect();
			tell(intersectionRatio > 0.5);
		});
		looks.observe(el);
	});

/** Names that were not kept, where the person has gone on from the field. */
function UnsavedNames({
	sessions,
	onNews,
	onGone,
	goesOn,
}: {
	sessions: Sessions;
	/** There is one more. */
	onNews?: (one: Unsaved) => void;
	/** There is none of this session any more. */
	onGone?: (id: string) => void;
	/** The person was at a line that has gone. */
	goesOn: () => void;
}) {
	const unsaved = useSyncExternalStore(
		sessions.subscribe,
		() => sessions.get().unsaved,
	);
	const [tried, setTried] = useState<readonly string[]>([]);
	const lines = useRef(unsaved);
	/** The line that the person is at. In WebKit a press on a button does not give it the focus. */
	const at = useRef<string>(undefined);
	useLayoutEffect(() => {
		const had = lines.current;
		lines.current = unsaved;
		if (at.current && !unsaved.some(({ id }) => id === at.current)) {
			at.current = undefined;
			if (document.activeElement === document.body) goesOn();
		}
		for (const { id } of had)
			if (!unsaved.some((one) => one.id === id)) onGone?.(id);
		for (const one of unsaved) if (!had.includes(one)) onNews?.(one);
	});
	return unsaved.map((one) => {
		const { id, name, isGone } = one;
		const isTried = tried.includes(id);
		const press = (does: () => void) => ({
			onFocus: () => {
				at.current = id;
			},
			onBlur: () => {
				at.current = undefined;
			},
			"aria-disabled": isTried || undefined,
			onClick: () => {
				at.current = id;
				if (!isTried) does();
			},
		});
		return (
			<div
				key={id}
				data-slot="unsaved-name"
				data-session={id}
				className={cn(LINE, "py-1.5 pr-1.5")}
			>
				<p className="break-words pr-1.5">{notKept(one)}</p>
				<div className="mt-1 flex justify-end gap-1.5">
					<button
						type="button"
						{...press(() => sessions.leavesUnnamed(id))}
						className={growingButton({ size: "sm", variant: "ghost" })}
					>
						{isGone ? "OK" : "Leave it"}
					</button>
					{!isGone && (
						<button
							type="button"
							{...press(async () => {
								setTried((all) => [...all, id]);
								const not = await sessions.rename(id, name);
								setTried((all) => all.filter((one) => one !== id));
								if (not) sessions.unnamed({ ...one, ...not });
							})}
							className={growingButton({ size: "sm" })}
						>
							{isTried ? "Trying…" : "Try again"}
						</button>
					)}
				</div>
			</div>
		);
	});
}

/** The row that Tab leads to. */
const rowIn = (list: HTMLElement | null) =>
	list?.querySelector<HTMLElement>("[data-sidebar-row][tabindex='0']") ?? null;

export function SessionsList({ sessions }: { sessions: Sessions }) {
	const rows = useSessionRows(sessions);
	const go = useGoToSession(sessions);
	const failure = useSyncExternalStore(
		sessions.subscribe,
		() => sessions.get().failure,
	);
	/** Whoever tries again is told, also where it is the same. */
	const [tries, setTries] = useState(0);
	const all = useRef<HTMLDivElement>(null);
	const failed = useRef(failure);
	useLayoutEffect(() => {
		const was = failed.current;
		failed.current = failure;
		// The button that was pressed has gone: what it was pressed for is there.
		if (was && !failure && document.activeElement === document.body)
			(
				rowIn(all.current) ??
				all.current?.closest("section")?.querySelector("button")
			)?.focus();
	}, [failure]);
	const { toggles } = useShell();
	return (
		<div ref={all}>
			{/* Over the panel it is in sight wherever the list has been scrolled to: it is here only while the panel is not shown. */}
			<div role="status" className="empty:sr-only">
				{!toggles.agent.pressed && (
					<UnsavedNames
						sessions={sessions}
						goesOn={() => {
							const to = rowIn(all.current);
							if (to) focusWithRing(to);
						}}
					/>
				)}
			</div>
			<SidebarList
				label="Sessions"
				items={rows.map((row) => ({
					id: row.key,
					// What it is about has the room; which agent it was is said in the tip and in the description.
					name: titleOf(row),
					whole: row.name,
					icon: Sparkles,
					state: row.state,
					value: row.value,
					stays: row.stays,
					isState: row.isState,
					isDim: row.isClosed,
					description: [
						row.about && row.agent,
						row.isClosed && "Closed",
						row.description,
					]
						.filter(Boolean)
						.join(". "),
					current: row.shown ? "in the panel" : undefined,
					naming: namingOf(sessions, row),
					menu: row.isOpen
						? [
								{
									id: "close",
									label: `${closingOf(row)} session`,
									icon: Power,
									onSelect: () => void closes(sessions, row),
								},
							]
						: undefined,
					onSelect: () => go(row),
				}))}
			/>
			<div className="px-2 py-1.5 text-sm text-quiet empty:p-0 has-[>:only-child]:p-0">
				<p role="status" className="empty:sr-only">
					{failure && (
						<span key={tries}>The sessions could not be read. {failure}</span>
					)}
				</p>
				{failure && (
					<button
						type="button"
						onClick={async () => {
							await sessions.load();
							setTries((n) => n + 1);
						}}
						className="underline underline-offset-3 hover:text-chalk"
					>
						Try again
					</button>
				)}
			</div>
		</div>
	);
}

/** The agent panel: the session that is shown, and over it a line where another one waits for the person. */
export function SessionsPanel({ sessions }: { sessions: Sessions }) {
	const { openAgentAt, toggles } = useShell();
	const session = useShownSession(sessions);
	const shown = useSyncExternalStore(
		sessions.subscribe,
		() => sessions.get().shown,
	);
	const waits = useSyncExternalStore(
		sessions.subscribe,
		sessions.waitsElsewhere,
	);
	const rows = useSessionRows(sessions);
	const about = rows.find(({ key }) => key === waits)?.about;
	const waiting = rows.filter(({ state }) => state === "needs you").length;
	const row = rows.find(({ key }) => key === shown);
	const id = row?.id;
	const closed = useSyncExternalStore(sessions.subscribe, () =>
		sessions.closedAs(id),
	);
	const closing = useSyncExternalStore(
		sessions.subscribe,
		() => sessions.get().closing[id ?? ""],
	);
	/** The notices about names that were not kept, by session. Each is one of its own: the end of the one before would take it along. */
	const notices = useRef(new Map<string, string | number>());
	const closesNotice = (id: string) => {
		const notice = notices.current.get(id);
		if (notice !== undefined) toast.dismiss(notice);
		notices.current.delete(id);
	};
	// The panel of the one before has gone, and whoever was in it goes on at the message box.
	const was = useRef(shown);
	useEffect(() => {
		if (was.current === shown) return;
		was.current = shown;
		if (document.activeElement === document.body) openAgentAt("composer");
	}, [shown, openAgentAt]);
	return (
		<div className="flex h-full flex-col">
			{/* It is there before it has something to say, so that a screen reader says what comes into it. */}
			<div role="status" className="shrink-0 px-3 empty:sr-only">
				<UnsavedNames
					sessions={sessions}
					onNews={async (one) => {
						// It stands here and in the list, and either can be out of sight.
						const lines = document.querySelectorAll(
							`[data-slot=unsaved-name][data-session="${CSS.escape(one.id)}"]`,
						);
						const seen = await Promise.all([...lines].map(isInSight));
						if (seen.includes(true) || !sessions.get().unsaved.includes(one))
							return;
						closesNotice(one.id);
						const notice = toast(notKept(one), {
							// Long enough to be read and pressed.
							duration: 10_000,
							action: {
								label: "Show",
								onClick: () => {
									// The notice takes the person back to where they were before it, as soon as they leave its button.
									(document.activeElement as HTMLElement | null)?.blur();
									openAgentAt("composer");
								},
							},
						});
						notices.current.set(one.id, notice);
					}}
					onGone={closesNotice}
					goesOn={() => {
						if (toggles.agent.pressed) openAgentAt("composer");
					}}
				/>
				{waits && (
					<p
						data-slot="other-session-waits"
						className={cn(LINE, "flex min-h-9 items-center gap-2 py-1 pr-1")}
					>
						<span className="min-w-0 flex-1 truncate">
							{waiting > 1
								? `${waiting} sessions`
								: (about ?? sessions.nameOf(waits))}
						</span>
						{/* As their rows say it: it is the same, in another place. */}
						<span className="inline-flex shrink-0 items-center gap-1.5 text-agent">
							<span
								aria-hidden
								className="size-1.75 rounded-full bg-agent forced-colors:bg-[CanvasText]"
							/>
							{waiting > 1 ? "Need you" : "Needs you"}
						</span>
						<button
							type="button"
							onClick={() => {
								switching(() => sessions.showOpened(waits));
								openAgentAt("request");
							}}
							className={growingButton({ size: "sm" })}
						>
							Show
						</button>
					</p>
				)}
			</div>
			<div className="min-h-0 flex-1">
				{/* Another session is another panel: where it was scrolled to and what was unfolded are not this one's. */}
				{session && (
					<AgentPanel
						key={shown}
						session={session}
						closing={closing === "for long"}
						closed={closed}
						onClose={row && (() => void closes(sessions, row))}
					/>
				)}
			</div>
		</div>
	);
}

/** The strip of the session that is shown, under the canvas below 868 px. */
export function SessionsStrip({ sessions }: { sessions: Sessions }) {
	const session = useShownSession(sessions);
	// One that has just been opened is drawn a moment later, before anything is painted. The one before stays until then: the box
	// is not made anew under whoever writes in it. Never one of another project: what is sent there would go to the wrong agent.
	const last = useRef({ sessions, session });
	if (session || last.current.sessions !== sessions)
		last.current = { sessions, session };
	const stays = last.current.session;
	return stays && <AgentStrip session={stays} />;
}

/** The session's name in the panel's header, which opens the same list. */
export function SessionsMenu({ sessions }: { sessions: Sessions }) {
	const { openAgentAt } = useShell();
	const rows = useSessionRows(sessions);
	const shown = rows.find((row) => row.shown);
	const naming = shown && namingOf(sessions, shown);
	const nth = useSyncExternalStore(
		sessions.subscribe,
		() => sessions.get().naming,
	);
	const isNaming = nth !== undefined;
	const button = useRef<HTMLButtonElement>(null);
	const whyNot = UNNAMABLE[shown?.unnamable ?? "not begun"];
	// Wherever the person is in the panel, the key is for the session that is in it.
	const onKey = useEffectEvent((event: KeyboardEvent) => {
		const { ctrlKey, metaKey, altKey, shiftKey, isComposing } = event;
		if (event.key !== NAME_KEY || event.defaultPrevented) return;
		if (ctrlKey || metaKey || altKey || shiftKey || isComposing) return;
		if (!(event.target as Element).closest?.('[data-region="agent"]')) return;
		event.preventDefault();
		// They are at it.
		if ((event.target as Element).matches("[data-slot=name-field]")) return;
		// Where the name before is still being kept, this is another field, for another name.
		if (naming) sessions.names(true);
		// Else a name that is typed now goes into the message.
		else toast(whyNot[1], { id: "unnamable" });
	});
	useEffect(() => {
		const hears = (event: KeyboardEvent) => onKey(event);
		window.addEventListener("keydown", hears);
		return () => window.removeEventListener("keydown", hears);
	}, []);
	// It does not come back by itself, under the hands of somebody who writes somewhere else.
	const hasLost = isNaming && !naming;
	useEffect(() => {
		if (hasLost) sessions.names(false);
	}, [hasLost, sessions]);
	/** The person goes there when the menu has gone, which would put them on its button. */
	const leadsTo = useRef<string>(undefined);
	const entries: MenuEntry[] = [
		{
			id: "new",
			label: "New session",
			onSelect: () => {
				newSessionIn(sessions)();
				leadsTo.current = "composer";
			},
		},
		// One that has not begun is nothing yet that could have a name.
		...(!shown || shown.unnamable === "not begun"
			? []
			: [
					{
						id: "rename",
						label: "Rename",
						shortcut: NAME_KEY,
						unavailable: naming ? undefined : whyNot[0],
						onSelect: () => {
							leadsTo.current = "name";
						},
					},
				]),
		...(shown?.isOpen
			? [
					{
						id: "close",
						label: `${closingOf(shown)} session`,
						onSelect: () => void closes(sessions, shown),
					},
				]
			: []),
		...(rows.length > 0 ? ([{ type: "separator", id: "rows" }] as const) : []),
		...rows.map(
			(row): MenuEntry => ({
				type: "radio",
				id: row.key,
				// Two with the same name are told apart by the number that their marks have. It stands first: a long name is cut.
				label: rows.some((one) => one !== row && titleOf(one) === titleOf(row))
					? `${row.agent} · ${titleOf(row)}`
					: titleOf(row),
				mark: row.state === "needs you" ? "Needs you" : row.told,
				checked: row.shown,
				onSelect: () => {
					shows(sessions, row);
					leadsTo.current = spotOf(row);
				},
			}),
		),
	];
	if (isNaming && naming)
		return (
			<NameField
				key={nth}
				naming={naming}
				floats
				onDone={() => flushSync(() => sessions.names(false))}
				leadsTo={() => button.current}
				className="max-w-90 flex-1"
			/>
		);
	// There is no other to go to, and this one is new already.
	if (entries.length === 1)
		return (
			<span
				data-slot="session-title"
				className="flex min-h-8 items-center px-2 text-base font-medium"
			>
				New session
			</span>
		);
	return (
		<DropdownMenu
			label="Sessions"
			entries={entries}
			onCloseAutoFocus={(event) => {
				const spot = leadsTo.current;
				leadsTo.current = undefined;
				if (!spot) return;
				event.preventDefault();
				if (spot === "name") sessions.names(true);
				else openAgentAt(spot);
			}}
		>
			<Tooltip content={shown?.name} side="bottom" align="start" when={isCut}>
				<button
					ref={button}
					type="button"
					data-slot="session-title"
					// The marks of what it changed have its number.
					aria-description={shown?.about && shown.agent}
					aria-keyshortcuts={naming && NAME_KEY}
					className="focus-inside flex min-h-8 min-w-0 items-center gap-1 rounded-md px-2 text-base font-medium hover:bg-fill aria-expanded:bg-fill"
				>
					<span data-name className="truncate">
						{shown ? titleOf(shown) : "New session"}
					</span>
					<ChevronDown aria-hidden className="size-3.5 shrink-0 text-quiet" />
				</button>
			</Tooltip>
		</DropdownMenu>
	);
}
