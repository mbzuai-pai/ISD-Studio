// The window can be older than the service, which may send a kind that types.ts does not have.
// Ask here before reading by kind: what passes is a union that `switch (x.kind)` narrows, and
// what does not keeps the type it came with.
import {
	type ApprovalRequest,
	type BridgeEvent,
	EVENT_KINDS,
	REQUEST_KINDS,
	SCOPE_KINDS,
	type SessionScope,
} from "./types";

export function isKnownEvent(event: { kind: string }): event is BridgeEvent {
	return EVENT_KINDS.has(event.kind);
}

/** A request of a kind this window does not know still has its title and options. */
export function isKnownRequest(request: {
	kind: string;
}): request is ApprovalRequest {
	return REQUEST_KINDS.has(request.kind);
}

export function isKnownScope(scope: { kind: string }): scope is SessionScope {
	return SCOPE_KINDS.has(scope.kind);
}
