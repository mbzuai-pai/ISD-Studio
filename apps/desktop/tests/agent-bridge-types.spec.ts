import { expect, test } from "@playwright/test";
import {
	isKnownEvent,
	isKnownRequest,
	isKnownScope,
} from "../src/agent-bridge/events";
import type {
	BridgeEvent,
	MessageRequest,
	RequestRecord,
} from "../src/agent-bridge/types";

// Events as the bridge made them when its Codex adapter replayed two of the recordings in
// tests/fixtures/agent/codex (approval-file and events-command), without their raw provider
// messages. tsc checks them against the generated types: `npm run build` runs it first.
const RECORDED = [
	{
		seq: 10,
		session_id: "codex-715e04de7640",
		turn_id: "00000000-0000-4000-8000-000000000003",
		item_id: null,
		at: "2026-12-27T12:00:00Z",
		kind: "session.state",
		data: {
			state: "running",
		},
		provider: "codex",
		raw: [],
	},
	{
		seq: 19,
		session_id: "codex-715e04de7640",
		turn_id: "00000000-0000-4000-8000-000000000003",
		item_id: "msg_00000001",
		at: "2026-12-27T12:00:00Z",
		kind: "message.delta",
		data: {
			text: "I",
		},
		provider: "codex",
		raw: [],
	},
	{
		seq: 42,
		session_id: "codex-715e04de7640",
		turn_id: "00000000-0000-4000-8000-000000000003",
		item_id: "exec-00000000-0000-4000-8000-000000000005",
		at: "2026-12-27T12:00:00Z",
		kind: "approval.requested",
		data: {
			approval_id: "codex-approval-24106bacf92b",
			session_id: "codex-715e04de7640",
			turn_id: "00000000-0000-4000-8000-000000000003",
			item_id: "exec-00000000-0000-4000-8000-000000000005",
			kind: "file-change",
			title: "Apply file changes",
			detail: {
				reason: null,
				grant_root: null,
				agent_signs: [],
			},
			options: [
				{
					id: "allow-once",
					label: "Allow once",
				},
				{
					id: "deny",
					label: "Deny",
				},
				{
					id: "deny-and-stop",
					label: "Deny and stop the turn",
				},
			],
			raw: {
				method: "item/fileChange/requestApproval",
				params: {
					threadId: "00000000-0000-4000-8000-000000000002",
					turnId: "00000000-0000-4000-8000-000000000003",
					itemId: "exec-00000000-0000-4000-8000-000000000005",
					startedAtMs: 1796956625800,
					reason: null,
					grantRoot: null,
				},
			},
			session_scope: null,
		},
		provider: "codex",
		raw: [],
	},
	{
		seq: 47,
		session_id: "codex-079ad900bc25",
		turn_id: "00000000-0000-4000-8000-000000000003",
		item_id: "exec-00000000-0000-4000-8000-000000000006",
		at: "2026-12-27T12:00:00Z",
		kind: "command.started",
		data: {
			command: "<shell> -lc 'for i in 1 2 3; do echo line $i; sleep 1; done'",
			cwd: "<project>",
			codex_process_id: "12662",
			source: "unifiedExecStartup",
			actions: [
				{
					type: "unknown",
					command: "for i in 1 2 3; do echo line $i; sleep 1; done",
				},
			],
		},
		provider: "codex",
		raw: [],
	},
	{
		seq: 50,
		session_id: "codex-079ad900bc25",
		turn_id: "00000000-0000-4000-8000-000000000003",
		item_id: "exec-00000000-0000-4000-8000-000000000006",
		at: "2026-12-27T12:00:00Z",
		kind: "command.ended",
		data: {
			status: "completed",
			exit_code: 0,
			duration_ms: 2905,
			output: "line 1\nline 2\nline 3\n",
			codex_process_id: "12662",
		},
		provider: "codex",
		raw: [],
	},
] satisfies BridgeEvent[];

// What a reader does with a stream: `switch` on the kind, and the data is that kind's own.
function says(event: BridgeEvent): string {
	switch (event.kind) {
		case "session.state":
			return event.data.state;
		case "message.delta":
			// @ts-expect-error a piece of a message has no exit code
			event.data.exit_code;
			return event.data.text;
		case "approval.requested": {
			const request = event.data;
			return request.kind === "file-change"
				? `${request.title}: ${request.detail.grant_root}`
				: request.title;
		}
		case "command.started":
			return `${event.data.cwd}`;
		case "command.ended":
			return `${event.data.status} ${event.data.exit_code}`;
		default:
			return event.kind;
	}
}

test("a recorded event is read by its kind", () => {
	expect(RECORDED.filter(isKnownEvent)).toHaveLength(RECORDED.length);
	expect(RECORDED.map(says)).toEqual([
		"running",
		"I",
		"Apply file changes: null",
		"<project>",
		"completed 0",
	]);
});

test("a kind this window does not know is told apart", () => {
	const later = { seq: 200, kind: "session.renamed", data: { title: "x" } };
	const stream: { seq: number; kind: string }[] = [...RECORDED, later];
	expect(stream.filter(isKnownEvent)).toHaveLength(RECORDED.length);
	// what is dropped keeps its number, from which the stream is read on
	expect(stream.filter((event) => !isKnownEvent(event))).toEqual([later]);
	expect(isKnownRequest({ kind: "file-change" })).toBe(true);
	expect(isKnownRequest({ kind: "payment" })).toBe(false);
	expect(isKnownScope({ kind: "tool" })).toBe(true);
	expect(isKnownScope({ kind: "host" })).toBe(false);
});

// Values that types.ts already types as the closed unions, as a parsed line or a record is:
// what is not known there is still readable, not `never`.
function seqOf(event: BridgeEvent): number {
	if (isKnownEvent(event)) return event.seq;
	return event.seq;
}

function inRecord(record: RequestRecord): string {
	const request = record.request;
	if (isKnownRequest(request)) return request.kind;
	const scope = request.session_scope;
	const covers = !scope || isKnownScope(scope) ? "" : scope.kind;
	return `${request.title}, ${request.options.length}, ${covers}`;
}

test("an unknown kind stays readable on a value that is already typed", () => {
	const event = JSON.parse('{"seq": 7, "kind": "session.renamed"}');
	expect(seqOf(event as BridgeEvent)).toBe(7);
	const record = {
		request: {
			kind: "payment",
			title: "Pay",
			options: [{ id: "deny", label: "Deny" }],
			session_scope: { kind: "host", items: [] },
		},
		state: "waiting",
	};
	expect(inRecord(record as unknown as RequestRecord)).toBe("Pay, 1, host");
});

test("the types hold a sender to what the service takes", () => {
	const sent: MessageRequest = {
		message_id: "m1",
		text: "look",
		attachments: [{ type: "reference", ref: { uri: "isd:dataset/1" } }],
	};
	const untagged: MessageRequest = {
		message_id: "m2",
		text: "look",
		// @ts-expect-error the service refuses an attachment that does not say what it is
		attachments: [{ ref: { uri: "isd:dataset/1" } }],
	};
	expect([sent, untagged]).toHaveLength(2);
});
