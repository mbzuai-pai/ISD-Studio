import { expect, type Page, test } from "@playwright/test";
import { installFixture } from "../src/fixture/runtime";
import { MODULES } from "./components-page";

// The window's client of the agent (src/agent-bridge/client.ts) against a stand-in for the
// shell. What the shell does with each operation is tested in src-tauri/src/agent.rs and
// stream.rs.

/** The fixture's window, where `agent_request` is noted, and rejected with `rejection`. */
async function open(page: Page, rejection: unknown = null) {
	await page.addInitScript(installFixture, {});
	await page.addInitScript((rejection) => {
		const w = window as unknown as {
			asked: unknown[];
			__TAURI_INTERNALS__: {
				invoke: (command: string, args?: unknown) => Promise<unknown>;
			};
		};
		w.asked = [];
		const shell = w.__TAURI_INTERNALS__;
		const invoke = shell.invoke.bind(shell);
		shell.invoke = (command, args) => {
			if (command !== "agent_request") return invoke(command, args);
			w.asked.push(args);
			return rejection === null
				? Promise.resolve(null)
				: Promise.reject(rejection);
		};
	}, rejection);
	await page.goto(`${MODULES}/`);
}

test("each function asks the shell for its own operation, by name and IDs", async ({
	page,
}) => {
	await open(page);
	const asked = await page.evaluate(async (path) => {
		const agent = (await import(
			/* @vite-ignore */ path
		)) as typeof import("../src/agent-bridge/client");
		await agent.listProviders();
		await agent.listProviders(true);
		await agent.listSessions(3);
		await agent.startSession(3, { request_id: "r1", provider: "codex" });
		await agent.withdrawStart(3, "r1");
		await agent.resumeSession(3, "s1", { request_id: "r2" });
		await agent.openSession(3, "s1");
		await agent.renameSession(3, "s1", "Probe run");
		await agent.readSession("s1");
		await agent.sessionApprovals("s1");
		await agent.sendMessage("s1", { message_id: "m1", text: "Hi" });
		await agent.withdrawMessage("s1", "m1");
		await agent.interruptSession("s1");
		await agent.replyToRequest("s1", "a1", { option: "allow" });
		await agent.revokeApproval("s1", "g1");
		await agent.configureSession("s1", { model: "large" });
		await agent.forkSession("s1", { request_id: "r3" });
		await agent.closeSession("s1");
		return (window as unknown as { asked: Record<string, unknown>[] }).asked;
	}, "/src/agent-bridge/client.ts");
	const project = { projectId: 3 };
	const session = { sessionId: "s1" };
	expect(asked).toEqual([
		{ action: "providers" },
		{ action: "providers", fresh: true },
		{ action: "list", ...project },
		{
			action: "start",
			...project,
			body: { request_id: "r1", provider: "codex" },
		},
		{ action: "withdraw_start", ...project, body: { request_id: "r1" } },
		{
			action: "resume",
			...project,
			...session,
			body: { request_id: "r2" },
		},
		{ action: "open", ...project, ...session },
		{
			action: "rename",
			...project,
			...session,
			body: { name: "Probe run" },
		},
		{ action: "session", ...session },
		{ action: "session_approvals", ...session },
		{
			action: "send",
			...session,
			body: { message_id: "m1", text: "Hi" },
		},
		{ action: "withdraw", ...session, itemId: "m1" },
		{ action: "interrupt", ...session },
		{
			action: "reply",
			...session,
			itemId: "a1",
			body: { option: "allow" },
		},
		{ action: "revoke", ...session, itemId: "g1" },
		{ action: "configure", ...session, body: { model: "large" } },
		{ action: "fork", ...session, body: { request_id: "r3" } },
		{ action: "close", ...session },
	]);
});

const refused = {
	status: 409,
	code: "approval_refused",
	detail: "That cannot be allowed here",
	record: { state: "waiting" },
};
for (const [what, rejection, expected] of [
	["the service's", refused, refused],
	[
		"Tauri's own",
		"command agent_request not found",
		{
			status: null,
			code: null,
			detail: "command agent_request not found",
			record: null,
		},
	],
] as const)
	test(`${what} refusal reaches the caller as data`, async ({ page }) => {
		await open(page, rejection);
		const got = await page.evaluate(async (path) => {
			const agent = (await import(
				/* @vite-ignore */ path
			)) as typeof import("../src/agent-bridge/client");
			try {
				await agent.replyToRequest("s1", "a1", { option: "allow" });
				return "done";
			} catch (error) {
				if (!(error instanceof agent.AgentRefusal)) return String(error);
				const { status, code, detail, record, message } = error;
				return { status, code, detail, record, message };
			}
		}, "/src/agent-bridge/client.ts");
		expect(got).toEqual({ ...expected, message: expected.detail });
		// Once: the client does not ask a second time.
		expect(
			await page.evaluate(
				() => (window as unknown as { asked: unknown[] }).asked.length,
			),
		).toBe(1);
	});

test("each session's stream gives its own events until it is closed", async ({
	page,
}) => {
	await open(page);
	const heard = await page.evaluate(async (path) => {
		const agent = (await import(
			/* @vite-ignore */ path
		)) as typeof import("../src/agent-bridge/client");
		const shell = (
			window as unknown as {
				__isdStreams: {
					opened(): { stream: number; name: string; sessionId: string }[];
					send(
						stream: number,
						event: string,
						data: unknown,
						id: string | null,
					): void;
				};
			}
		).__isdStreams;
		const first: unknown[] = [];
		const second: unknown[] = [];
		const closeFirst = await agent.followSession("s1", 4, (event) =>
			first.push(event),
		);
		const closeSecond = await agent.followSession("s2", 0, (event) =>
			second.push(event),
		);
		const opened = shell.opened();
		const [one, two] = opened.map((stream) => stream.stream);
		shell.send(one, "agent", { seq: 5 }, "5");
		shell.send(two, "closed", { status: 404 }, null);
		shell.send(one, "end", { state: "closed" }, "5");
		await closeFirst();
		shell.send(one, "agent", { seq: 6 }, "6");
		await closeSecond();
		return { opened, first, second, left: shell.opened() };
	}, "/src/agent-bridge/client.ts");
	expect(heard.opened).toEqual([
		expect.objectContaining({
			name: "agent",
			sessionId: "s1",
			query: { after: 4 },
		}),
		expect.objectContaining({
			name: "agent",
			sessionId: "s2",
			query: { after: 0 },
		}),
	]);
	expect(heard.first).toEqual([
		{ event: "agent", id: "5", data: { seq: 5 } },
		{ event: "end", id: "5", data: { state: "closed" } },
	]);
	expect(heard.second).toEqual([
		{ event: "closed", id: null, data: { status: 404 } },
	]);
	expect(heard.left).toEqual([]);
});
