// A project's sessions as its list has them: what each is called, and what there is to know of it from outside. The most recent first.
import type { ListedSession } from "@/agent-bridge/types";
import type { Naming, NotKept } from "../NameField";
import type { AgentSession } from "./session";
import { isHeld, type Opened, type Sessions, type Unseen } from "./sessions";

export type SessionRow = {
	key: string;
	/** Left out while it has not begun. */
	id?: string;
	/** "Agent 2 · Is this stem conserved?" */
	name: string;
	/** "Agent 2" */
	agent: string;
	/** "Is this stem conserved?": left out while nothing was said in it. */
	about?: string;
	state?: "needs you" | "working" | Unseen;
	/** One quiet word at the end of its row: "failed", "not sent", "3 d". */
	value?: string;
	/** It counts more than the end of its name: what became of the session, or when it was used, which tells apart what is called alike. */
	stays?: boolean;
	/** It is not when the session was used, but what became of it. */
	isState?: boolean;
	/** What the value stands for. */
	description?: string;
	/** What a menu says beside its name. */
	told?: string;
	/** What it was called before the person gave it a name. It is found by that too. */
	before?: string;
	/** Its runtime holds it and nobody closes it yet, so it can be closed. */
	isOpen: boolean;
	/** Nothing holds it. */
	isClosed: boolean;
	/** A turn runs or waits, and is stopped where the session is closed. */
	isBusy: boolean;
	/** The project has it, so the person can give it another name. */
	naming?: Pick<Naming, "was" | "otherwise" | "isOtherwise">;
	/** Why they cannot, where that is so. */
	unnamable?: "not begun" | "not read" | "unreadable" | "removed";
	shown: boolean;
};

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** "now", "12 min", "3 h", "2 d", "24 Dec", "24 Dec 2025": how long ago that was, or when. */
export function sinceThen(then: number, now: number): string {
	const ms = now - then;
	if (ms < MINUTE) return "now";
	if (ms < 60 * MINUTE) return `${Math.floor(ms / MINUTE)} min`;
	if (ms < DAY) return `${Math.floor(ms / (60 * MINUTE))} h`;
	if (ms < 7 * DAY) return `${Math.floor(ms / DAY)} d`;
	const at = new Date(then);
	return at.toLocaleDateString("en-GB", {
		day: "numeric",
		month: "short",
		...(at.getFullYear() !== new Date(now).getFullYear() && {
			year: "numeric",
		}),
	});
}
const inFull = (then: number) =>
	`Last used on ${new Date(then).toLocaleDateString("en-GB", {
		day: "numeric",
		month: "long",
		year: "numeric",
	})} at ${new Date(then).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;

const oneLine = (text?: string | null) =>
	text?.trim().split("\n")[0].replace(/\s+/g, " ").slice(0, 200) || undefined;
/** What it is about: its own name, or else what the person said first. */
const aboutOf = (row?: ListedSession, drawn?: AgentSession) =>
	oneLine(row?.title) ?? oneLine(drawn?.turns[0]?.words.text);

/** What it does: what this window sees of it, or else what the list said. */
function stateOf(
	row: ListedSession | undefined,
	drawn: AgentSession | undefined,
	unseen: Unseen | undefined,
	/** The list is as the service has it now. */
	isRead: boolean,
	closes: { isClosing: boolean; not?: NotKept },
): Pick<
	SessionRow,
	"state" | "value" | "stays" | "isState" | "told" | "description"
> {
	const waits = drawn
		? drawn.requests.length > 0
		: row?.state === "awaiting-approval";
	if (waits) return { state: "needs you" };
	const works = drawn
		? drawn.busy
		: row?.state === "running" || row?.state === "starting";
	if (works) return { state: "working", told: "Working" };
	if (closes.isClosing)
		return { value: "closing…", stays: true, isState: true, told: "Closing…" };
	if (closes.not)
		return {
			value: closes.not.isUnsure ? "may be open" : "not closed",
			stays: true,
			isState: true,
			told: closes.not.isUnsure ? "May be open" : "Not closed",
			description: closes.not.why,
		};
	if (unseen)
		return {
			state: unseen,
			told: unseen[0].toUpperCase() + unseen.slice(1),
			description: row && inFull(Date.parse(row.updated_at)),
		};
	if (row && drawn?.isRead)
		return {
			value: "ended",
			stays: true,
			isState: true,
			told: "Ended",
			description: `${drawn.runtime.name} does not have this conversation any more`,
		};
	if (!row && drawn && drawn.turns.length > 0) {
		if (!drawn.untold)
			return {
				value: "now",
				stays: true,
				told: "now",
				description: "Last used now",
			};
		return isRead
			? {
					value: "removed",
					stays: true,
					isState: true,
					told: "Removed",
					description: "It is not in this project any more",
				}
			: {};
	}
	if (!row)
		return {
			value: "not sent",
			stays: true,
			isState: true,
			told: "Not sent",
			description: "Its first message was not sent",
		};
	if (row.state === "failed")
		return {
			value: "failed",
			stays: true,
			isState: true,
			told: "Failed",
			description: "The agent could not go on",
		};
	const used = Date.parse(row.updated_at);
	const ago = sinceThen(used, Date.now());
	return { value: ago, stays: true, told: ago, description: inFull(used) };
}

export function sessionRows(
	sessions: Pick<
		Sessions,
		"get" | "drawn" | "nameOf" | "isDraft" | "unseenIn" | "closedAs"
	>,
): SessionRow[] {
	const { listed = [], failure, opened, shown } = sessions.get();
	const isRead = sessions.get().listed !== undefined && !failure;
	const openedAs = (id: string) => opened.find(({ live }) => live.id === id);
	const rowOf = (one: Opened | undefined, row?: ListedSession): SessionRow => {
		const key = one?.key ?? row?.session_id ?? "";
		const drawn = one && sessions.drawn(one.key);
		// Until its past has been read, the list knows more of it.
		const seen = drawn?.opening ? undefined : drawn;
		const agent = sessions.nameOf(key);
		const about = aboutOf(row, seen);
		const id = row?.session_id ?? one?.live.id;
		const closing = id && sessions.get().closing[id];
		const state = stateOf(row, seen, sessions.unseenIn(key), isRead, {
			isClosing: closing === "for long",
			not: sessions.closedAs(id)?.not,
		});
		/** The project does not have it any more, whatever else there is to say of it. */
		const isGone =
			!row && isRead && !!seen && seen.turns.length > 0 && !!seen.untold;
		const isHeldNow =
			seen || !row ? !!one?.live.id && !one.live.isClosed() : isHeld(row);
		return {
			key,
			id,
			name: [agent, about].filter(Boolean).join(" · "),
			agent,
			about,
			before: oneLine(row?.title_without_name),
			isOpen: !isGone && !closing && isHeldNow,
			isClosed: !!row && !isHeldNow,
			isBusy: seen
				? seen.busy
				: ["running", "starting", "awaiting-approval"].includes(
						row?.state ?? "",
					),
			naming: row && {
				was: about ?? "",
				otherwise:
					oneLine(row.named ? row.title_without_name : about) ??
					"Its first message names it",
				isOtherwise: !row.named,
			},
			unnamable: row
				? undefined
				: !id
					? "not begun"
					: isGone
						? "removed"
						: failure
							? "unreadable"
							: "not read",
			...state,
			shown: key === shown,
		};
	};
	const begun = listed.map((row) => rowOf(openedAs(row.session_id), row));
	const at = new Map(
		listed.map((row) => [row.session_id, Date.parse(row.updated_at)]),
	);
	begun.sort((a, b) => (at.get(b.id ?? "") ?? 0) - (at.get(a.id ?? "") ?? 0));
	// One that begins now is the most recent, and so is one that did not get so far.
	const beginning = opened.filter((one) => {
		if (one.live.id) return !at.has(one.live.id);
		const isEmpty = !sessions.drawn(one.key)?.draft.trim();
		return !sessions.isDraft(one) || (one.key !== shown && !isEmpty);
	});
	return [...beginning.reverse().map((one) => rowOf(one)), ...begun];
}
