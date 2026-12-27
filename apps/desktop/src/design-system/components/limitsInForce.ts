// What a session's limits and its approvals say together (docs/design/workspace-interaction.md, section 4). Four places tell it: the
// limits' button, its menu, the Permissions list and the first message's notice. They take their words from here, so that no two of
// them can say different things of one session. So does what tells that an approval ends: one that was given under wider limits than
// the session has now does not come back when they are wider again (ADR 0017, point 4).

/** The presets of ADR 0002, section 7. */
export type LimitsId = "read-only" | "ask" | "project" | "full";

const commands = (n: number) => `${n} ${n === 1 ? "command" : "commands"}`;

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
 * `approvals` is how many commands the person has allowed for the session to run without its limits, of those that are in force.
 * Under Read only nothing asks and none is (ADR 0006, R7).
 */
export function limitsInForce(
	limits: LimitsId,
	approvals: number,
): LimitsInForce {
	if (limits === "full") return { network: "Network: on" };
	const n = limits === "read-only" ? 0 : approvals;
	return {
		beyond:
			n > 0
				? {
						words: `${n} ${n === 1 ? "exception" : "exceptions"}`,
						short: `+${n}`,
						says: `${commands(n)} may run without these limits.`,
					}
				: undefined,
		network: `Network: off${n > 0 ? `, except ${commands(n)}` : ""}`,
		says: `Its commands cannot use the network${n === 0 ? "" : n === 1 ? ", except the one below" : `, except the ${n} below`}.`,
	};
}

const approvalsOf = (n: number) =>
	`${n} ${n === 1 ? "approval" : "approvals"} for this session`;

/** What comes with tighter limits that are chosen and that no turn has had yet: at the message box, and at an approval of the list. */
export const approvalsEnd = (n: number, chosen: string, now: string) => ({
	line: `With the next turn, ${approvalsOf(n)} ${n === 1 ? "ends" : "end"} for good.`,
	mark: `Ends for good with the next turn, as you chose ${chosen}. To keep it, choose ${now} again.`,
});

/** What came with them, from the turn on that had them first: in that turn, and at an approval of the list. */
export const approvalsEnded = (n: number, chosen: string) => ({
	line: `${approvalsOf(n)} ${n === 1 ? "is" : "are"} not in force since you chose ${chosen}. ${n === 1 ? "It does" : "They do"} not come back.`,
	mark: `Not in force since you chose ${chosen}. It does not come back: the agent asks again.`,
});
