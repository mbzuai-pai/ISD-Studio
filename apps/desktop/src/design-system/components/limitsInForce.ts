// What a session's limits and its approvals say together (docs/design/workspace-interaction.md, section 4). Four places tell it: the
// limits' button, its menu, the Permissions list and the first message's notice. They take their words from here, so that no two of
// them can say different things of one session. So does what tells that an approval ends: one that was given under wider limits than
// the session has now does not come back when they are wider again (ADR 0017, point 4).

/** The presets of ADR 0002, section 7. */
export type LimitsId = "read-only" | "ask" | "project" | "full";

const several = (n: number, one: string, more: string) =>
	`${n} ${n === 1 ? one : more}`;
const together = (parts: readonly string[], last: string) =>
	parts.length > 1
		? `${parts.slice(0, -1).join(", ")} ${last} ${parts.at(-1)}`
		: (parts[0] ?? "");

/** What the person has allowed beyond the limits, of what is in force. */
export type Exceptions = {
	/** Commands that may run without the limits, for the session. */
	commands?: number;
	/** Addresses that may be reached, for the session. */
	addresses?: number;
	/** Files, tools and anything else, for the session: no command has more room by them. */
	others?: number;
	/** Folders that were opened for writing with a change. */
	folders?: number;
	/** Wider limits for every command until the turn ends, and whether they let it use the network. */
	turn?: { network: boolean };
};

/** What goes beyond the limits: after their label on the button, shorter where that is narrow, and the sentence that says it whole. */
export type BeyondLimits = { words: string; short: string; says: string };

export type LimitsInForce = {
	beyond?: BeyondLimits;
	/** The line on the network in the menu. */
	network: string;
	/** The sentence on the network that follows the limits' own string. With no limits that string covers it. */
	says?: string;
};

/**
 * Under Read only nothing asks, and no approval counts (ADR 0006, R7). A folder that was opened is told all the same: the runtime has
 * that, and Studio can neither take it back nor tell whether it still holds.
 */
export function limitsInForce(
	limits: LimitsId,
	beyond: Exceptions = {},
): LimitsInForce {
	if (limits === "full") return { network: "Network: on" };
	const {
		commands = 0,
		addresses = 0,
		others = 0,
		folders = 0,
		turn,
	} = limits === "read-only" ? { folders: beyond.folders } : beyond;
	const n = commands + addresses + others + folders + (turn ? 1 : 0);
	const says = [
		commands > 0 &&
			`${several(commands, "command", "commands")} may run without these limits`,
		addresses > 0 &&
			`${several(addresses, "address", "addresses")} may be reached`,
		others > 0 &&
			(commands + addresses > 0
				? `${others} more ${others === 1 ? "thing is" : "things are"} allowed`
				: `${several(others, "thing is", "things are")} allowed for this session`),
		folders > 0 &&
			`${several(folders, "folder was", "folders were")} opened for writing`,
		turn && "every command has wider limits until this turn ends",
	].filter((one) => typeof one === "string");
	/** What opens the network, and stands in the list. */
	const open = commands + addresses;
	return {
		beyond:
			n > 0
				? {
						words: several(n, "exception", "exceptions"),
						short: `+${n}`,
						says: `${says.join("; ").replace(/^./, (first) => first.toUpperCase())}.`,
					}
				: undefined,
		network: turn?.network
			? "Network: on until this turn ends"
			: `Network: off${
					open > 0
						? `, except ${together(
								[
									commands > 0
										? several(commands, "command", "commands")
										: undefined,
									addresses > 0
										? several(addresses, "address", "addresses")
										: undefined,
								].filter((one) => one !== undefined),
								"and",
							)}`
						: ""
				}`,
		says: turn?.network
			? "Its commands can use the network until this turn ends."
			: `Its commands cannot use the network${
					open === 0
						? ""
						: others + folders > 0
							? ", except as allowed below"
							: open === 1
								? ", except the one below"
								: `, except the ${open} below`
				}.`,
	};
}

/** All of them end together, so that no line has to count them: the words of the button that allowed them. */
const ALLOWED = "what you allowed for this session";

/** What comes with tighter limits that are chosen and that no turn has had yet: at the message box, and at an approval of the list. */
export const approvalsEnd = (chosen: string, now: string) => ({
	line: `With the next turn, ${ALLOWED} ends and does not come back.`,
	mark: `Ends with the next turn, as you chose ${chosen}, and does not come back. To keep it, choose ${now} again.`,
});

/** What came with them, from the turn on that had them first: in that turn, and at an approval of the list. */
export const approvalsEnded = (chosen: string) => ({
	line: `W${ALLOWED.slice(1)} has ended, as you chose ${chosen}. It does not come back.`,
	mark: `Not in force since you chose ${chosen}. It does not come back.`,
});
