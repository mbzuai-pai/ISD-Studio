// Where the person goes from one session to another: the sidebar's Sessions section, and the menu on the session's name in the
// panel's header (docs/design/workspace-interaction.md, section 8). Both are one list.
import { ChevronDown, Sparkles } from "lucide-react";
import {
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { growingButton } from "@/components/ui/button";
import { DropdownMenu, type MenuEntry } from "@/design-system/components";
import { useShell } from "../context";
import type { PaletteEntry } from "../Palette";
import { SidebarList } from "../SidebarList";
import { AgentPanel } from "./AgentPanel";
import { useShownSession } from "./AgentSessions";
import { type SessionRow, sessionRows } from "./sessionRows";
import type { Sessions } from "./sessions";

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

/** The sessions for the palette: found by what they are about, and by the agent's number. */
export function useSessionEntries(sessions: Sessions): PaletteEntry[] {
	const rows = useSessionRows(sessions);
	return useMemo(
		() =>
			rows.map((row) => ({
				// It is searched too.
				id: row.agent,
				group: "Sessions",
				label: row.about ?? row.agent,
				icon: Sparkles,
				value: row.state === "needs you" ? "Needs you" : row.told,
				onSelect: () => shows(sessions, row),
				leadsTo: spotOf(row),
			})),
		[sessions, rows],
	);
}

export function SessionsList({ sessions }: { sessions: Sessions }) {
	const rows = useSessionRows(sessions);
	const go = useGoToSession(sessions);
	const failure = useSyncExternalStore(
		sessions.subscribe,
		() => sessions.get().failure,
	);
	const isRead = useSyncExternalStore(
		sessions.subscribe,
		() => sessions.get().listed !== undefined,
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
				all.current?.querySelector<HTMLElement>("[tabindex='0']") ??
				all.current?.closest("section")?.querySelector("button")
			)?.focus();
	}, [failure]);
	return (
		<div ref={all}>
			<SidebarList
				label="Sessions"
				emptyText={
					isRead && !failure
						? "Nothing was asked in this project yet."
						: undefined
				}
				items={rows.map((row) => ({
					id: row.key,
					// What it is about has the room; which agent it was is said in the tip and in the description.
					name: row.about ?? row.agent,
					whole: row.name,
					icon: Sparkles,
					state: row.state,
					value: row.value,
					stays: row.stays,
					description: [row.about && row.agent, row.description]
						.filter(Boolean)
						.join(". "),
					current: row.shown ? "in the panel" : undefined,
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
	const { openAgentAt } = useShell();
	const session = useShownSession(sessions);
	const shown = useSyncExternalStore(
		sessions.subscribe,
		() => sessions.get().shown,
	);
	const waits = useSyncExternalStore(
		sessions.subscribe,
		sessions.waitsElsewhere,
	);
	const about = useSessionRows(sessions).find(
		({ key }) => key === waits,
	)?.about;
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
				{waits && (
					<p
						data-slot="other-session-waits"
						className="mb-1 flex min-h-9 items-center gap-2 rounded-md bg-ink-3 py-1 pr-1 pl-3 text-base forced-colors:border"
					>
						<span
							aria-hidden
							className="size-2 shrink-0 rounded-full bg-warning forced-colors:bg-[CanvasText]"
						/>
						<span className="min-w-0 flex-1 truncate">
							{sessions.nameOf(waits)} needs a decision
							{about && <span className="text-quiet">: {about}</span>}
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
				{session && <AgentPanel key={shown} session={session} />}
			</div>
		</div>
	);
}

/** The session's name in the panel's header, which opens the same list. */
export function SessionsMenu({ sessions }: { sessions: Sessions }) {
	const { openAgentAt } = useShell();
	const rows = useSessionRows(sessions);
	const shown = rows.find((row) => row.shown);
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
		...(rows.length > 0 ? ([{ type: "separator", id: "rows" }] as const) : []),
		...rows.map(
			(row): MenuEntry => ({
				type: "radio",
				id: row.key,
				label: row.name,
				mark: row.state === "needs you" ? "Needs you" : row.told,
				checked: row.shown,
				onSelect: () => {
					shows(sessions, row);
					leadsTo.current = spotOf(row);
				},
			}),
		),
	];
	return (
		<DropdownMenu
			label="Sessions"
			entries={entries}
			onCloseAutoFocus={(event) => {
				const spot = leadsTo.current;
				leadsTo.current = undefined;
				if (!spot) return;
				event.preventDefault();
				openAgentAt(spot);
			}}
		>
			<button
				type="button"
				className="focus-inside flex min-h-8 min-w-0 items-center gap-1 rounded-md px-2 text-base font-medium hover:bg-fill aria-expanded:bg-fill"
			>
				<span className="truncate">{shown?.name ?? "New session"}</span>
				<ChevronDown aria-hidden className="size-3.5 shrink-0 text-quiet" />
			</button>
		</DropdownMenu>
	);
}
