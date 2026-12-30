// The agent panel of the development page with all the sessions of a project, as the window will have it: what a pretended service
// has (`sessionsStandIn.ts`), through what follows the real one (`../agent/sessions.ts`, `../agent/AgentSessions.tsx`).
import { type ReactNode, useMemo, useSyncExternalStore } from "react";
import { AgentSessions, useShownSession } from "../agent/AgentSessions";
import { useSessionEntries } from "../agent/SessionViews";
import type { AgentSession } from "../agent/session";
import { sessionRows } from "../agent/sessionRows";
import { Sessions } from "../agent/sessions";
import type { LiveSessionProps } from "../agent/useLiveSession";
import type { PaletteEntry } from "../Palette";
import type { AgentStatus } from "../TitleRow";
import { PROJECT_FOLDER } from "./serviceStandIn";
import { OFFERS, SessionsStandIn } from "./sessionsStandIn";

const PROJECT = 1;
const HOUR = 3_600_000;
/** What was asked in the sessions that there are at the start, the oldest first, and how long ago. */
const BEFORE = [
	["Is this stem conserved?", 30 * 24 * HOUR],
	[
		"Fold rna-7 at 25 °C and compare the two structures with the one in the paper",
		3 * 24 * HOUR,
	],
	["Why did job 14 fail?", 2 * HOUR],
] as const;

export function useSessionsStandIn(
	asked: { offers: string | null; has: number } | null,
	say: (words: string) => void,
	look?: LiveSessionProps["look"],
): {
	service: SessionsStandIn;
	sessions: Sessions | null;
	session: AgentSession | undefined;
	status: AgentStatus | null;
	hosts: ReactNode;
	/** For the palette. */
	entries: readonly PaletteEntry[];
} {
	const offers = asked?.offers;
	const has = asked?.has ?? 0;
	const { service, sessions } = useMemo(() => {
		const service = new SessionsStandIn();
		service.offers = [OFFERS[offers ?? "ready"] ?? OFFERS.ready];
		if (offers === "slow") service.looks = 3000;
		if (offers === "unreachable")
			service.unreachable = {
				status: 503,
				code: null,
				detail: "Studio is stopping.",
				record: null,
			};
		for (const [text, ago] of BEFORE.slice(0, has))
			void service.has(text, ago, [text]);
		return { service, sessions: new Sessions(service.routes, PROJECT) };
	}, [offers, has]);
	const session = useShownSession(sessions);
	const entries = useSessionEntries(sessions);
	const status = useSyncExternalStore(sessions.subscribe, () => {
		const states = sessionRows(sessions).map(({ state }) => state);
		return states.includes("needs you")
			? "needs-you"
			: states.includes("working")
				? "working"
				: null;
	});
	if (!asked)
		return {
			service,
			sessions: null,
			session: undefined,
			status: null,
			hosts: null,
			entries: [],
		};
	return {
		service,
		sessions,
		session,
		status,
		entries,
		hosts: (
			<AgentSessions
				sessions={sessions}
				folder={PROJECT_FOLDER}
				fullAllowed={false}
				look={look}
				say={say}
			/>
		),
	};
}
