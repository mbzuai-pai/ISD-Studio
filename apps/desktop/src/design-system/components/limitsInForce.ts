// What a session's limits and its approvals say together (docs/design/workspace-interaction.md, section 4). Four places tell it: the
// limits' button, its menu, the Permissions list and the first message's notice. They take their words from here, so that no two of
// them can say different things of one session.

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
	/** What stands at each approval of the list while it does not count. */
	approvalMark?: string;
};

/**
 * `approvals` is how many commands the person has allowed for the session to run without its limits. Under Read only nothing asks
 * and none of them is in force (ADR 0006, R7); it is kept, and counts again when the limits are wider.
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
		approvalMark:
			limits === "read-only" && approvals > 0
				? "Not in force under Read only"
				: undefined,
	};
}
