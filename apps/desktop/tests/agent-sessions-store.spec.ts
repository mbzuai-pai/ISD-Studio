// The sessions of a project as the window keeps them (`src/workspace/agent/sessions.ts`), against a service that is pretended
// (`src/workspace/dev/sessionsStandIn.ts`). What a person sees of them is in `agent-sessions.spec.ts`.
import { expect, test } from "@playwright/test";
import type { ListedSession, ProviderOffer } from "../src/agent-bridge/types";
import type { AgentSession, Turn } from "../src/workspace/agent/session";
import { sessionRows } from "../src/workspace/agent/sessionRows";
import { Sessions } from "../src/workspace/agent/sessions";
import {
	OFFERS,
	READY,
	SessionsStandIn,
} from "../src/workspace/dev/sessionsStandIn";

const HOUR = 60 * 60 * 1000;
/** Kept as the browser keeps it, for one test. */
function storage() {
	const kept = new Map<string, string>();
	return {
		getItem: (key: string) => kept.get(key) ?? null,
		setItem: (key: string, value: string) => void kept.set(key, value),
		removeItem: (key: string) => void kept.delete(key),
	};
}
function made(service = new SessionsStandIn(), kept = storage()) {
	return { service, kept, sessions: new Sessions(service.routes, 1, kept) };
}
/** What the panel would draw of a session, as far as the store looks at it. */
const drawn = (what: Partial<AgentSession> = {}) =>
	({
		busy: false,
		draft: "",
		requests: [],
		turns: [],
		...what,
	}) as unknown as AgentSession;
const ended = (state: Turn["state"]) =>
	drawn({ last: { state } as AgentSession["last"] });
const about = (sessions: Sessions) =>
	sessionRows(sessions).map(({ about, agent }) => about ?? agent);
/** A route whose answers come when the test says so, in the order that it says. */
function byHand<Answer>() {
	const asked: ((answer: Answer | Promise<Answer>) => void)[] = [];
	return {
		asked,
		route: () => new Promise<Answer>((answer) => asked.push(answer)),
	};
}
const until = (what: () => unknown, is: unknown) =>
	expect.poll(what, { intervals: [10], timeout: 3000 }).toEqual(is);

test("they are numbered as they were begun, whatever their IDs, and the most recent stands first", async () => {
	const { service, sessions } = made();
	await service.has("The second", HOUR, ["Hello"]);
	await service.has("The first", 5 * HOUR, ["Hello"]);
	await sessions.load();
	expect(sessions.nameOf("session-2")).toBe("Agent 1");
	expect(sessions.nameOf("session-1")).toBe("Agent 2");
	expect(about(sessions)).toEqual(["The second", "The first"]);
});

test("a number stays, also when an earlier one is gone, and nobody gets it again", async () => {
	const { service, sessions } = made();
	await service.has("The first", 5 * HOUR, ["Hello"]);
	await service.has("The second", HOUR, ["Hello"]);
	await sessions.load();
	sessions.show("session-1");
	service.remove("session-1");
	await sessions.load();
	expect(sessions.nameOf("session-1")).toBe("Agent 1");
	expect(sessions.nameOf("session-2")).toBe("Agent 2");
	await service.has("The third", 0, ["Hello"]);
	await sessions.load();
	expect(sessions.nameOf("session-3")).toBe("Agent 3");
});

test("until the list has come, the one that was opened last stands first", () => {
	const { sessions } = made();
	sessions.show("session-1");
	sessions.show("session-2");
	expect(sessionRows(sessions).map(({ id }) => id)).toEqual([
		"session-2",
		"session-1",
	]);
});

test("a list that comes late changes nothing that a later one said", async () => {
	const { service, sessions } = made();
	const { asked, route } = byHand<ListedSession[]>();
	await service.has("One", HOUR, ["Hello"]);
	const now = await service.routes.listSessions(1);
	Object.assign(service.routes, { listSessions: route });
	const [first, second] = [sessions.load(), sessions.load()];
	asked[1](now);
	await second;
	asked[0]([]);
	await first;
	expect(sessions.get().listed).toHaveLength(1);
	// And one that fails late is no failure of the later one.
	const [third, fourth] = [sessions.load(), sessions.load()];
	asked[3](now);
	await fourth;
	asked[2](Promise.reject({ detail: "Too late" }));
	await third;
	expect(sessions.get().failure).toBeUndefined();
});

test("a list that does not come says why, and what was known stays until one comes", async () => {
	const { service, sessions } = made();
	await service.has("One", HOUR, ["Hello"]);
	await sessions.load();
	service.breaks("listSessions", {
		status: 503,
		code: null,
		detail: "the service is stopping",
		record: null,
	});
	await sessions.load();
	expect(sessions.get().failure).toBe("The service is stopping.");
	expect(about(sessions)).toEqual(["One"]);
	await sessions.load();
	expect(sessions.get().failure).toBeUndefined();
});

test("what a runtime offers is the last thing it said, also where an earlier answer comes later", async () => {
	const { service, sessions } = made();
	const { asked, route } = byHand<ProviderOffer[]>();
	Object.assign(service.routes, { listProviders: route });
	const missing = () => sessions.get().offers.all?.[0].missing?.title;
	const [first, second] = [sessions.look(), sessions.look(true)];
	asked[1]([READY]);
	await second;
	asked[0]([OFFERS["not-installed"]]);
	await first;
	expect(sessions.get().offers).toMatchObject({ looking: false });
	expect(missing()).toBeUndefined();
	const [third, fourth] = [sessions.look(), sessions.look(true)];
	asked[3]([READY]);
	await fourth;
	asked[2](Promise.reject({ detail: "Too late" }));
	await third;
	expect(sessions.get().offers.failure).toBeUndefined();
});

test("one that works when the window opens is followed without being shown, for it can need the person", async () => {
	const { service, sessions } = made();
	await service.has("Quiet", HOUR, ["Hello"]);
	await service.has("At work", HOUR, ["Hello"]);
	const list = await service.routes.listSessions(1);
	const now = [list[0], { ...list[1], state: "awaiting-approval" as const }];
	Object.assign(service.routes, { listSessions: async () => now });
	await sessions.load();
	const opened = () => sessions.get().opened.map(({ live }) => live.id);
	expect(opened()).toEqual([undefined, "session-2"]);
	expect(sessions.get().shown).not.toBe("session-2");
	// Once is enough.
	await sessions.load();
	expect(opened()).toEqual([undefined, "session-2"]);
});

test("a new one that nobody wrote in is gone when the person goes elsewhere, and one with a draft stays", async () => {
	const { service, sessions } = made();
	await service.has("One", HOUR, ["Hello"]);
	await sessions.load();
	const first = sessions.get().shown;
	sessions.draws(first, drawn());
	sessions.show("session-1");
	expect(sessions.get().opened.map(({ key }) => key)).toEqual(["session-1"]);
	sessions.startNew();
	const second = sessions.get().shown;
	expect(second).not.toBe(first);
	sessions.draws(second, drawn({ draft: "Is it" }));
	sessions.show("session-1");
	expect(sessions.get().opened).toHaveLength(2);
	expect(sessionRows(sessions)[0]).toMatchObject({
		key: second,
		value: "not sent",
	});
	// New session leads back to it.
	sessions.startNew();
	expect(sessions.get().shown).toBe(second);
	expect(sessions.get().opened).toHaveLength(2);
});

test("until its past has been read, the list knows more of a session than the panel", async () => {
	const { service, sessions } = made();
	await service.has("At work", HOUR, ["Hello"]);
	const [row] = await service.routes.listSessions(1);
	Object.assign(service.routes, {
		listSessions: async () => [{ ...row, state: "running" }],
	});
	await sessions.load();
	const state = () => sessionRows(sessions)[1]?.state;
	sessions.draws(sessions.get().shown, drawn({ busy: true }));
	sessions.draws("session-1", drawn({ opening: true }));
	expect(state()).toBe("working");
	sessions.draws("session-1", drawn());
	expect(state()).toBeUndefined();
});

test("the one shown last that is not there any more gives way to a new one, but not what was seen or written in it", async () => {
	const lost = async (what?: AgentSession) => {
		const service = new SessionsStandIn();
		const kept = storage();
		kept.setItem("isd.agent.v2:1", "session-9");
		const { sessions } = made(service, kept);
		const [one] = sessions.get().opened;
		expect(one.live.id).toBe("session-9");
		one.live.open();
		await until(() => one.live.get().link, "lost");
		if (what) sessions.draws(one.key, what);
		await sessions.load();
		one.live.close();
		return sessions.get().shown;
	};
	expect(await lost()).not.toBe("session-9");
	expect(await lost(drawn())).not.toBe("session-9");
	expect(await lost(drawn({ draft: "Is it" }))).toBe("session-9");
	const turns = [{ n: 1 }] as unknown as AgentSession["turns"];
	expect(await lost(drawn({ turns }))).toBe("session-9");
});

test.describe("one that comes to an end", () => {
	async function two() {
		const all = made();
		await all.service.has("One", 2 * HOUR, ["Hello"]);
		await all.service.has("Two", HOUR, ["Hello"]);
		await all.sessions.load();
		all.sessions.show("session-2");
		all.sessions.show("session-1");
		const other = all.sessions
			.get()
			.opened.find(({ key }) => key === "session-2");
		return { ...all, other };
	}
	for (const [state, says] of [
		["done", "new answer"],
		["failed", "failed"],
		["interrupted", "interrupted"],
	] as const)
		test(`unseen says "${says}" until it is shown, or works again`, async () => {
			const { sessions, other } = await two();
			other?.live.open();
			await until(() => other?.live.get().link, "following");
			sessions.draws("session-2", drawn({ busy: true }));
			sessions.draws("session-2", ended(state));
			expect(sessions.unseenIn("session-2")).toBe(says);
			sessions.draws("session-2", drawn({ busy: true }));
			expect(sessions.unseenIn("session-2")).toBeUndefined();
			sessions.draws("session-2", ended(state));
			expect(sessions.unseenIn("session-2")).toBe(says);
			sessions.show("session-2");
			expect(sessions.unseenIn("session-2")).toBeUndefined();
			other?.live.close();
		});
	test("in the panel is seen", async () => {
		const { sessions, other } = await two();
		other?.live.open();
		await until(() => other?.live.get().link, "following");
		sessions.show("session-2");
		sessions.draws("session-2", drawn({ busy: true }));
		sessions.draws("session-2", ended("done"));
		sessions.show("session-1");
		sessions.draws("session-2", ended("done"));
		expect(sessions.unseenIn("session-2")).toBeUndefined();
		other?.live.close();
	});
	test("in what is read of its past is no news", async () => {
		const { sessions, other } = await two();
		expect(other?.live.get().link).toBe("opening");
		sessions.draws("session-2", drawn({ busy: true }));
		sessions.draws("session-2", ended("done"));
		expect(sessions.unseenIn("session-2")).toBeUndefined();
	});
});

test("the one that has waited longest is told of, and none while the panel shows one that waits", async () => {
	const { service, sessions } = made();
	for (const name of ["One", "Two", "Three"])
		await service.has(name, HOUR, ["Hello"]);
	await sessions.load();
	const waits = drawn({
		requests: [{ id: "r" }] as unknown as AgentSession["requests"],
	});
	for (const id of ["session-1", "session-3", "session-2"]) sessions.show(id);
	sessions.draws("session-3", waits);
	sessions.draws("session-1", waits);
	expect(sessions.waitsElsewhere()).toBe("session-3");
	sessions.draws("session-3", drawn());
	expect(sessions.waitsElsewhere()).toBe("session-1");
	sessions.show("session-1");
	expect(sessions.waitsElsewhere()).toBeUndefined();
});

test("one that has begun in the panel is the one that it opens on the next time", async () => {
	const { service, kept, sessions } = made();
	await service.has(null, 0, ["Hello"]);
	const [{ live }] = sessions.get().opened;
	live.goOn("session-1");
	sessions.changed();
	expect(new Sessions(service.routes, 1, kept).get().shown).toBe("session-1");
	live.close();
});

test("one that has a name is listed, also where nothing was said in it", async () => {
	const { service, sessions } = made();
	await service.has("Named", HOUR, []);
	await service.has("Not named", HOUR, []);
	const { listSessions } = service.routes;
	Object.assign(service.routes, {
		listSessions: async (project: number) =>
			(await listSessions(project)).map((row) => ({
				...row,
				unused: true,
				named: row.title === "Named",
			})),
	});
	await sessions.load();
	expect(about(sessions)).toEqual(["Named"]);
});

test("one that is closed is not opened again by the list, and one that somebody has opened is", async () => {
	const { service, sessions } = made();
	await service.has("One", HOUR, ["Hello"]);
	await sessions.load();
	sessions.show("session-1");
	const { live } = sessions.get().opened[0];
	live.open();
	await until(() => live.get().link, "following");
	service.of("session-1").end();
	await until(() => live.get().link, "over");
	await sessions.load();
	expect(live.get().link).toBe("over");
	await service.of("session-1").resume();
	await sessions.load();
	await until(() => live.get().link, "following");
	live.close();
});

test("one that was closed and then removed is gone, and one that the service does not know for a moment is not", async () => {
	const { service, sessions } = made();
	await service.has("One", HOUR, ["Hello"]);
	await service.has("Two", HOUR, ["Hello"]);
	await sessions.load();
	for (const id of ["session-1", "session-2"]) sessions.show(id);
	const [one, two] = sessions.get().opened.map(({ live }) => live);
	for (const live of [one, two]) {
		live.open();
		await until(() => live.get().link, "following");
	}
	service.of("session-1").end();
	await until(() => one.get().link, "over");
	await sessions.load();
	expect(one.get().isGone).toBeUndefined();
	service.remove("session-1");
	await sessions.load();
	expect(one.get()).toMatchObject({ link: "lost", isGone: true });
	// It has started again and has not read it yet: its list has it.
	service.breaks("openSession", {
		status: 404,
		code: "unknown_session",
		detail: "There is no such session.",
		record: null,
	});
	service.of("session-2").restart();
	await until(() => two.get().link, "lost");
	await sessions.load();
	expect(two.get().isGone).toBeUndefined();
	two.close();
});

test.describe("one that a list leaves out is not said to be removed", () => {
	const shown = async (is: "following" | "over", isListed: boolean) => {
		const { service, sessions } = made();
		await service.has("One", HOUR, ["Hello"]);
		if (isListed) await sessions.load();
		if (is === "over") service.of("session-1").end();
		sessions.show("session-1");
		const { live } = sessions.get().opened[0];
		live.open();
		await until(() => live.get().link, is);
		return { service, sessions, live };
	};
	const without = async (service: SessionsStandIn, sessions: Sessions) => {
		Object.assign(service.routes, { listSessions: async () => [] });
		await sessions.load();
		expect(sessions.get().listed).toEqual([]);
	};

	test("while it is followed: the service has it", async () => {
		const { service, sessions, live } = await shown("following", true);
		await without(service, sessions);
		expect(live.get()).toMatchObject({ link: "following" });
		expect(live.get().isGone).toBeUndefined();
		live.close();
	});

	test("where it is closed and no list has had it yet", async () => {
		const { service, sessions, live } = await shown("over", false);
		await without(service, sessions);
		expect(live.get()).toMatchObject({ link: "over" });
		expect(live.get().isGone).toBeUndefined();
	});

	test("where nothing was said in it, which the list tells", async () => {
		const { service, sessions } = made();
		await service.has(null, HOUR, []);
		sessions.show("session-1");
		const { live } = sessions.get().opened[0];
		live.open();
		await until(() => live.get().link, "following");
		service.of("session-1").breaks("followSession", {
			status: 404,
			code: null,
			detail: "It will not say.",
			record: null,
		});
		live.open();
		await until(() => live.get().link, "lost");
		// The person looks at another one: an empty one that is lost would give way in the panel.
		sessions.startNew();
		await sessions.load();
		expect(sessions.get().listed).toEqual([]);
		expect(live.get().isGone).toBeUndefined();
	});
});

test("one that is gone when it is opened again is known to be gone by then", async () => {
	const { service, sessions } = made();
	await service.has("One", HOUR, ["Hello"]);
	await sessions.load();
	sessions.show("session-1");
	const { live } = sessions.get().opened[0];
	live.open();
	await until(() => live.get().link, "following");
	service.of("session-1").end();
	await until(() => live.get().link, "over");
	service.remove("session-1");
	await expect(sessions.resume("session-1", "one")).rejects.toMatchObject({
		code: "unknown_session",
	});
	expect(live.get().isGone).toBe(true);
	// What the list has again is there again.
	Object.assign(service.routes, {
		listSessions: async () => [{ session_id: "session-1", created_at: "" }],
	});
	await sessions.load();
	expect(live.get().isGone).toBeUndefined();
	live.close();
});

test("one that is not in the list is not said to be removed while the list cannot be read", async () => {
	const { service, sessions } = made();
	await service.has("One", HOUR, ["Hello"]);
	await sessions.load();
	sessions.show("session-1");
	const turns = [
		{ n: 1, words: { text: "One" } },
	] as unknown as AgentSession["turns"];
	sessions.draws("session-1", drawn({ turns, untold: true }));
	service.remove("session-1");
	await sessions.load();
	expect(sessionRows(sessions)[0].value).toBe("removed");
	service.breaks("listSessions");
	await sessions.load();
	expect(sessions.get().failure).toBeDefined();
	expect(sessionRows(sessions)[0].value).toBeUndefined();
});

test("the panel opens on the one that was in it last, and by project", async () => {
	const { service, kept, sessions } = made();
	await service.has("One", HOUR, ["Hello"]);
	await sessions.load();
	sessions.show("session-1");
	const again = (project: number) =>
		new Sessions(service.routes, project, kept).get().shown;
	expect(again(1)).toBe("session-1");
	expect(again(2)).not.toBe("session-1");
	// A new one that was not begun is nothing to come back to.
	sessions.startNew();
	expect(again(1)).not.toBe("session-1");
});

test("a new one begins with the limits of the one before where these are tighter than the usual ones", () => {
	const { sessions } = made();
	const shown = () => {
		const { opened, shown } = sessions.get();
		return opened.find(({ key }) => key === shown);
	};
	const startsAfter = (preset?: "read-only" | "ask" | "project" | "full") => {
		// With words in it it stays, and so does what was chosen for it.
		if (preset) shown()?.live.choose({ preset });
		sessions.startNew();
		return shown()?.start;
	};
	// Of the first one nobody has chosen anything.
	expect(startsAfter()).toBe("project");
	expect(startsAfter("full")).toBe("project");
	// What was chosen for it is not undone while the person has it before them.
	expect(shown()?.live.kept().preset).toBe("full");
	expect(startsAfter("ask")).toBe("ask");
	expect(startsAfter("read-only")).toBe("read-only");
	// It is the one that is shown that counts, and there is only one empty one.
	expect(startsAfter("project")).toBe("project");
	expect(sessions.get().opened).toHaveLength(1);
});

test("of one that is still being read the list tells which limits it has", async () => {
	const { service, sessions } = made();
	const begins = async (preset: "read-only" | "full") => {
		const { session_id } = await service.routes.startSession(1, {
			provider: "codex",
			preset,
			request_id: preset,
		} as Parameters<typeof service.routes.startSession>[1]);
		// One in which nothing was said is not listed.
		await service.routes.sendMessage(session_id, {
			message_id: preset,
			text: "Hello",
		});
		return session_id;
	};
	const [tight, wide] = [await begins("read-only"), await begins("full")];
	await sessions.load();
	for (const [id, start] of [
		[tight, "read-only"],
		[wide, "project"],
	] as const) {
		sessions.show(id);
		sessions.startNew();
		const { opened, shown } = sessions.get();
		expect(opened.find(({ key }) => key === shown)?.start, id).toBe(start);
	}
});

test("a closed one says whether anything was allowed: an approval that is in force, a folder, or what the list knows", async () => {
	const { service, sessions } = made();
	for (let i = 0; i < 5; i++) await service.has(`No. ${i}`, HOUR, ["Hello"]);
	await sessions.load();
	const closes = async (id: string, what?: Partial<AgentSession>) => {
		if (what) {
			sessions.show(id);
			sessions.draws(id, drawn({ approvals: [], folder: "/p", ...what }));
		}
		expect(await sessions.close(id)).toBeUndefined();
		return sessions.closedAs(id)?.hadAllowed;
	};
	const given: Record<string, string> = { id: "a1", command: "ls" };
	const opens = {
		state: "done",
		parts: [
			{
				kind: "record",
				became: "allowed",
				of: {
					about: { kind: "files", changes: [{ path: "/d/x" }], folder: "/d" },
				},
			},
		],
	} as unknown as Turn;
	const approvals = (ended: boolean) =>
		[{ ...given, ended }] as unknown as AgentSession["approvals"];
	expect(await closes("session-1", { approvals: approvals(false) })).toBe(true);
	expect(await closes("session-2", { approvals: approvals(true) })).toBe(false);
	expect(await closes("session-3", { turns: [opens] })).toBe(true);
	expect(await closes("session-4", { turns: [{ ...opens, past: true }] })).toBe(
		false,
	);
	// One that this window has not read.
	const list = service.routes.listSessions;
	const listsAs = async (project: number) =>
		(await list(project)).map((row) => ({
			...row,
			session_approvals: [given],
		}));
	Object.assign(service.routes, { listSessions: listsAs });
	await sessions.load();
	expect(await closes("session-5")).toBe(true);
	expect(await closes("session-5", { opening: true })).toBe(true);
	// It was put out of force before.
	given.suspended_by = "read-only";
	await sessions.load();
	expect(await closes("session-5", { opening: true })).toBe(false);
});

test("one can be closed while its runtime holds it, and is busy while a turn runs or waits", async () => {
	const { service, sessions } = made();
	await service.has("No. 1", HOUR, ["Hello"]);
	const list = service.routes.listSessions;
	const as = async (state: ListedSession["state"]) => {
		const listsAs = async (project: number) =>
			(await list(project)).map((row) => ({ ...row, state }));
		Object.assign(service.routes, { listSessions: listsAs });
		await sessions.load();
		const row = sessionRows(sessions).find(({ about }) => about === "No. 1");
		return [row?.isOpen, row?.isBusy];
	};
	expect(await as("idle")).toEqual([true, false]);
	for (const state of ["closed", "failed"])
		expect(await as(state), state).toEqual([false, false]);
	// This window follows it from here on.
	for (const state of ["running", "starting", "awaiting-approval"])
		expect(await as(state), state).toEqual([true, true]);
});

test("closing does not wait longer for a turn to stop than Stop itself takes", async () => {
	const { service, sessions } = made();
	await service.has("No. 1", HOUR, ["Hello"]);
	await sessions.load();
	sessions.show("session-1");
	let stops = 0;
	const works = drawn({
		busy: true,
		approvals: [],
		stop: () => {
			stops++;
			sessions.draws("session-1", { ...works, stopping: true });
		},
	});
	sessions.draws("session-1", works);
	sessions.stopsWithin = 300;
	const isClosed = sessions.close("session-1");
	const asked = () =>
		service.asked.filter(({ route }) => route === "closeSession").length;
	await new Promise((goesOn) => setTimeout(goesOn, 100));
	expect([stops, asked()]).toEqual([1, 0]);
	expect(await isClosed).toBeUndefined();
	expect(asked()).toBe(1);
});

test("a closed one is told as closed until something was said in it, and again where that did not arrive", async () => {
	const { service, sessions } = made();
	await service.has("No. 1", HOUR, ["Hello"]);
	await sessions.load();
	sessions.show("session-1");
	const [{ live }] = sessions.get().opened.filter(({ live }) => live.id);
	live.open();
	const turn = (n: number) => ({ n, parts: [] }) as unknown as Turn;
	const draws = (...turns: Turn[]) =>
		sessions.draws("session-1", drawn({ approvals: [], folder: "/p", turns }));
	const is = () => !!sessions.closedAs("session-1");
	await until(() => live.get().link, "following");
	draws(turn(1));
	expect(await sessions.close("session-1")).toBeUndefined();
	expect(is()).toBe(true);
	await until(live.isClosed, true);
	expect(is()).toBe(true);
	// A message begins to open it again, and comes back.
	draws(turn(1), turn(2));
	expect(is()).toBe(false);
	draws(turn(1));
	expect(is()).toBe(true);
	// Somebody goes on with it and ends it, and this window reads it only then.
	const { routes } = service.of("session-1");
	await service.routes.resumeSession(1, "session-1", { request_id: "again" });
	await routes.sendMessage("session-1", { message_id: "m2", text: "And?" });
	service.of("session-1").end();
	live.open();
	await until(() => live.get().session.turns.length, 2);
	draws(turn(1), turn(2));
	await until(is, false);
	live.close();
});
