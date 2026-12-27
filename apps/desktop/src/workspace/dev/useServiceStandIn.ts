// The agent panel of the development page as the window will have it: fed by a service, which is a pretended one here
// (`serviceStandIn.ts`), through what follows a real session (`../agent/live.ts`, `../agent/useLiveSession.ts`).
import { useCallback, useEffect, useMemo } from "react";
import type { Capabilities } from "@/agent-bridge/types";
import { LiveSession } from "../agent/live";
import type { AgentSession } from "../agent/session";
import { useLiveSession } from "../agent/useLiveSession";
import { RUNTIME } from "./agentStandIn";
import { PROJECT_FOLDER, SESSION, ServiceStandIn } from "./serviceStandIn";

/** `takes`: what the runtime does with a message while a turn runs. Without it the service is there, and nobody follows it. */
export function useServiceStandIn(
	takes: Capabilities["mid_turn_input"] | null,
	say: (words: string) => void,
): { service: ServiceStandIn; session: AgentSession } {
	const { service, live } = useMemo(() => {
		const service = new ServiceStandIn({ takes: takes ?? "steer" });
		return {
			service,
			live: new LiveSession(service.routes, SESSION, service.load),
		};
	}, [takes]);
	useEffect(() => {
		if (!takes) return;
		live.open();
		return live.close;
	}, [live, takes]);
	const reopen = useCallback(async () => {
		service.resume();
		live.open();
		return SESSION;
	}, [service, live]);
	const session = useLiveSession({
		live,
		routes: service.routes,
		name: "Agent 1",
		folder: PROJECT_FOLDER,
		runtime: RUNTIME,
		fullAllowed: false,
		reopen,
		say,
	});
	return { service, session };
}
