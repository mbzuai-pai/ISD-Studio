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

// A guard narrows to less than the closed union, so that "not known" is not `never` for a
// value that types.ts already types as one of the union's members.
declare const asked: unique symbol;
type Known = { readonly [asked]: true };

export function isKnownEvent(event: {
	kind: string;
}): event is BridgeEvent & Known {
	return EVENT_KINDS.has(event.kind);
}

/** A request of a kind this window does not know still has its title and options. */
export function isKnownRequest(request: {
	kind: string;
}): request is ApprovalRequest & Known {
	return REQUEST_KINDS.has(request.kind);
}

export function isKnownScope(scope: {
	kind: string;
}): scope is SessionScope & Known {
	return SCOPE_KINDS.has(scope.kind);
}
