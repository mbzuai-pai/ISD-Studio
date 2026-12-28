// A session of the service's as the window follows it (`src/workspace/agent/live.ts`), against a service that is pretended
// (`src/workspace/dev/serviceStandIn.ts`): what is drawn is what the service told, and a window that is not told says so.
import { expect, test } from "@playwright/test";
import type { ConfigureSession } from "../src/agent-bridge/types";
import { LiveSession } from "../src/workspace/agent/live";
import { cannotHave } from "../src/workspace/agent/telling";
import {
	NO_ANSWER,
	SESSION,
	ServiceStandIn,
} from "../src/workspace/dev/serviceStandIn";

const send = (service: ServiceStandIn, text: string, id = text) =>
	service.routes.sendMessage(SESSION, { message_id: id, text });
const reply = (service: ServiceStandIn, id: string, option: string) =>
	service.routes.replyToRequest(SESSION, id, { option });

function opened(service = new ServiceStandIn()) {
	const live = new LiveSession(service.routes, SESSION, service.load);
	live.open();
	const said = () =>
		live
			.get()
			.session.turns.flatMap(({ items }) => items)
			.flatMap((item) => (item.kind === "message" ? [item.text] : []));
	return { service, live, said };
}
/** The person chooses this, and it is set at once. */
const chooses = (live: LiveSession, what: ConfigureSession) => {
	live.choose(what);
	return live.setKept();
};
const until = (what: () => unknown, is: unknown) =>
	expect.poll(what, { intervals: [10], timeout: 3000 }).toEqual(is);

test("what was before the window opened is told first, and is no news", async () => {
	const service = new ServiceStandIn();
	await send(service, "Hello");
	const { live, said } = opened(service);
	expect(live.get().link).toBe("opening");
	await until(() => live.get().link, "following");
	expect(said()).toEqual(["You wrote: Hello"]);
	// What the runtime can do comes from the service too.
	expect(live.get().view?.capabilities.mid_turn_input).toBe("queue");
});

test("a past that is late to come is the past all the same", async () => {
	const service = new ServiceStandIn();
	service.late = 400;
	await send(service, "Hello");
	// By its time it is told from what happens after the window has opened.
	await new Promise((go) => setTimeout(go, 5));
	const { live, said } = opened(service);
	// The stream is open before the shell has reached the service: nobody may take the silence for the end of the past.
	await new Promise((go) => setTimeout(go, 350));
	expect(live.get().link).toBe("opening");
	expect(said()).toEqual([]);
	await until(said, ["You wrote: Hello"]);
	await until(() => live.get().link, "following");
});

test("what the runtime can do is asked for again where it was not told", async () => {
	const service = new ServiceStandIn();
	service.breaks("readSession");
	const { live } = opened(service);
	await until(() => live.get().link, "following");
	await until(() => live.get().view?.capabilities.mid_turn_input, "queue");
});

test.describe("a service that has started again", () => {
	test("reads the session from its record, which says how it ended", async () => {
		const { service, live } = opened();
		await send(service, "Run touch one.txt");
		await until(() => live.get().session.requests.length, 1);
		service.restart();
		await until(() => live.get().link, "over");
		const { session, failure } = live.get();
		expect(failure).toBeUndefined();
		expect(session.turns[0].end?.status).toBe("interrupted");
		expect(session.requests[0].over?.reason).toBe("service-restarted");
	});

	test("time and again has it read each time", async () => {
		const service = new ServiceStandIn();
		let loads = 0;
		const live = new LiveSession(service.routes, SESSION, async () => {
			loads++;
			service.resume();
		});
		live.open();
		for (let times = 0; times < 3; times++) {
			await until(() => live.get().link, "following");
			service.restart();
			await until(() => loads, times + 1);
		}
		await until(() => live.get().link, "following");
	});

	test("and once more while it read the session has it read again, without anybody asking", async () => {
		const service = new ServiceStandIn();
		let loads = 0;
		const live = new LiveSession(service.routes, SESSION, async () => {
			loads++;
			// The one that has read it is gone by the time that it is followed.
			if (loads > 1) service.resume();
		});
		live.open();
		await until(() => live.get().link, "following");
		service.restart();
		await until(() => live.get().link, "lost");
		expect(live.get().failure?.detail).toBe(
			"Studio's service stopped and has started again.",
		);
		await expect
			.poll(() => live.get().link, { timeout: 9000 })
			.toBe("following");
		expect(loads).toBe(2);
	});

	test("and cannot read it is asked once, and that is said", async () => {
		const service = new ServiceStandIn();
		let loads = 0;
		const live = new LiveSession(service.routes, SESSION, async () => {
			loads++;
		});
		live.open();
		await until(() => live.get().link, "following");
		const { memory } = live.get();
		service.restart();
		await until(() => live.get().link, "lost");
		expect(live.get().failure?.code).toBe("unknown_session");
		// What it was sent before that it does not know any more.
		expect(live.get().memory).not.toBe(memory);
		await new Promise((go) => setTimeout(go, 200));
		expect(loads).toBe(1);
		// Whoever tries again has it read again.
		live.open();
		await until(() => loads, 2);
		await until(() => live.get().link, "lost");
	});

	test("before it has told anything of a closed session has it read again, though its stream says nothing", async () => {
		const service = new ServiceStandIn();
		await send(service, "Hello");
		service.end();
		const { readSession } = service.routes;
		let times = 0;
		Object.assign(service.routes, {
			// The stream has told all of it when the service goes, and before it can answer this.
			readSession: async (id: string) => {
				if (++times === 1) {
					await until(() => live.get().link, "over");
					service.restart();
				}
				return readSession(id);
			},
		});
		const { live, said } = opened(service);
		await until(() => live.get().isKnown, true);
		await until(() => live.get().link, "over");
		expect(said()).toEqual(["You wrote: Hello"]);
		expect(live.get().restarts).toBe(1);
	});
});

test("a session that has been removed is asked for nothing any more", async () => {
	const { service, live } = opened();
	await until(() => live.get().link, "following");
	live.removed();
	const before = service.asked.length;
	live.check();
	live.doubt();
	await new Promise((go) => setTimeout(go, 1000));
	expect(service.asked.length).toBe(before);
});

test("a closed session says what it goes on with when it is asked, and is not lost where nobody answers", async () => {
	const { service, live } = opened();
	await until(() => live.get().link, "following");
	service.end();
	await until(() => live.get().link, "over");
	await until(() => live.get().session.applied.preset, "ask");
	// Another window opens it, chooses, and closes it again.
	service.resume();
	await service.routes.configureSession(SESSION, { preset: "read-only" });
	service.end();
	live.check();
	await until(() => live.get().session.applied.preset, "read-only");
	for (let i = 0; i < 3; i++) service.breaks("readSession");
	live.check();
	await new Promise((go) => setTimeout(go, 900));
	expect(live.get().link).toBe("over");
});

test("who waits for something to be told hears when it is, or that it was not", async () => {
	const { service, live } = opened();
	const one = live.until(({ turns }) => turns.length === 1, 1000);
	await send(service, "Hello");
	expect(await one).toBe(true);
	expect(await live.until(({ turns }) => turns.length === 1, 0)).toBe(true);
	expect(await live.until(({ turns }) => turns.length === 2, 30)).toBe(false);
});

test("what was read before a choice was set does not count after that, however late the events before it come", async () => {
	const { live, service } = opened();
	await until(() => live.get().link, "following");
	service.tells(false);
	await send(service, "Hello");
	live.check();
	await new Promise((go) => setTimeout(go, 30));
	// Nobody answers what is asked after the choice.
	await chooses(live, { preset: "read-only" });
	service.waits(true);
	service.tells(true);
	const seen: unknown[] = [];
	live.subscribe(() => seen.push(live.nextThere().preset));
	await until(() => live.get().session.turns.length, 1);
	expect(new Set(seen)).toEqual(new Set(["read-only"]));
});

test("a closed session whose record claims to have more is opened once to hear that, and not at every asking", async () => {
	const { live, service } = opened();
	await until(() => live.get().link, "following");
	service.end();
	await until(() => live.get().link, "over");
	const { readSession } = service.routes;
	Object.assign(service.routes, {
		readSession: async (id: string) => ({
			...(await readSession(id)),
			last_seq: 99,
		}),
	});
	const opens = () =>
		service.asked.filter(({ route }) => route === "followSession").length;
	const before = opens();
	for (const _ of "1234") {
		live.check();
		await new Promise((go) => setTimeout(go, 60));
	}
	expect(opens() - before).toBe(1);
});

test("what comes close together is drawn at once", async () => {
	const { service, live, said } = opened();
	await until(() => live.get().link, "following");
	let drawn = 0;
	live.subscribe(() => drawn++);
	const before = service.events.length;
	await send(service, "One two three four five six seven eight nine ten");
	await until(said, [
		"You wrote: One two three four five six seven eight nine ten",
	]);
	expect(service.events.length - before).toBeGreaterThan(15);
	expect(drawn).toBeLessThanOrEqual(2);
});

test("whoever stops listening hears nothing more", async () => {
	const { service, live } = opened();
	await until(() => live.get().link, "following");
	let heard = 0;
	live.subscribe(() => heard++)();
	await send(service, "Hello");
	await until(() => live.get().session.turns.length, 1);
	expect(heard).toBe(0);
});

test.describe("approvals", () => {
	const ids = (live: LiveSession) =>
		live.get().approvals.map((one) => one.session_approval_id);

	test("are listed again when one is given, and kept when one ends", async () => {
		const { service, live } = opened();
		await send(service, "Run touch one.txt");
		await reply(service, "approval-1", "allow-session");
		await until(() => [...live.get().listed], ["session-approval-1"]);
		await service.routes.revokeApproval(SESSION, "session-approval-1");
		await live.list();
		expect([...live.get().listed]).toEqual([]);
		// The record of the turn still names it.
		expect(ids(live)).toEqual(["session-approval-1"]);
	});

	test("that change while they are listed are listed once more", async () => {
		const { service, live } = opened();
		await until(() => live.get().link, "following");
		service.delay = 60;
		const first = live.list();
		void live.list();
		void live.list();
		const before = service.asked.filter(
			({ route }) => route === "sessionApprovals",
		).length;
		await first;
		const after = service.asked.filter(
			({ route }) => route === "sessionApprovals",
		).length;
		expect(after - before).toBe(1);
	});

	test("of a session that has gone on as another one are not the other one's", async () => {
		const { service, live } = opened();
		await until(() => live.get().link, "following");
		await send(service, "Run touch one.txt");
		await reply(service, "approval-1", "allow-session");
		await until(() => [...live.get().listed], ["session-approval-1"]);
		const { sessionApprovals } = service.routes;
		let isAnswered = false;
		Object.assign(service.routes, {
			sessionApprovals: async (id: string) => {
				if (id !== SESSION) return [];
				const all = await sessionApprovals(id);
				await new Promise((go) => setTimeout(go, 150));
				isAnswered = true;
				return all;
			},
		});
		void live.list();
		live.goOn("another");
		await until(() => isAnswered, true);
		await new Promise((go) => setTimeout(go, 20));
		expect(live.get().approvals).toEqual([]);
	});

	test("that could not be listed are listed with the next answer", async () => {
		const { service, live } = opened();
		await until(() => live.get().link, "following");
		await send(service, "Run touch one.txt");
		service.breaks("sessionApprovals");
		await reply(service, "approval-1", "allow-session");
		await until(() => live.get().session.turns[0]?.end?.status, "completed");
		expect([...live.get().listed]).toEqual([]);
		await send(service, "Run touch two.txt");
		await reply(service, "approval-2", "allow-once");
		await until(() => [...live.get().listed], ["session-approval-1"]);
	});
});

test.describe("a stream that ends", () => {
	test("because the shell gave up says so, and goes on where it was", async () => {
		const { service, live, said } = opened();
		await send(service, "First");
		await until(() => live.get().link, "following");
		service.disconnect();
		await until(() => live.get().link, "lost");
		expect(live.get().failure?.detail).toBe("The service cannot be reached.");
		await send(service, "Second");
		expect(said()).toEqual(["You wrote: First"]);
		live.open();
		await until(said, ["You wrote: First", "You wrote: Second"]);
		await until(() => live.get().link, "following");
		expect(live.get().failure).toBeUndefined();
		// It asked only for what it had not heard.
		const [, again] = service.asked.filter(
			({ route }) => route === "followSession",
		);
		expect(again.with[1]).toBeGreaterThan(0);
	});

	test("because nobody answered is opened again by itself, and one that was refused is not", async () => {
		test.setTimeout(30_000);
		const { service, live, said } = opened();
		await until(() => live.get().link, "following");
		service.disconnect();
		await until(() => live.get().link, "lost");
		await send(service, "Meanwhile");
		await expect
			.poll(said, { timeout: 8000 })
			.toEqual(["You wrote: Meanwhile"]);
		await until(() => live.get().link, "following");
		service.breaks("followSession", {
			status: 401,
			code: null,
			detail: "Not allowed.",
			record: null,
		});
		live.open();
		await until(() => live.get().link, "lost");
		const follows = () =>
			service.asked.filter(({ route }) => route === "followSession").length;
		const before = follows();
		await new Promise((go) => setTimeout(go, 5600));
		expect(follows()).toBe(before);
	});

	test("again and again is followed each time", async () => {
		const { service, live, said } = opened();
		for (const text of ["One", "Two", "Three"]) {
			await until(() => live.get().link, "following");
			// It ends while something is on its way to the screen.
			await send(service, text);
			live.close();
			live.open();
		}
		await until(said, ["You wrote: One", "You wrote: Two", "You wrote: Three"]);
	});

	test("before it began says why", async () => {
		const service = new ServiceStandIn();
		service.breaks("followSession");
		const { live } = opened(service);
		await until(() => live.get().link, "lost");
		live.open();
		await until(() => live.get().link, "following");
	});

	test("with the session is no loss", async () => {
		const { service, live } = opened();
		await send(service, "Run touch one.txt");
		await reply(service, "approval-1", "allow-session");
		await until(() => live.get().listed.size, 1);
		service.end();
		await until(() => live.get().link, "over");
		expect(live.get().session.state).toBe("closed");
		await until(() => live.get().listed.size, 0);
	});

	test("as the service has less of it than the window begins again", async () => {
		const { service, live, said } = opened();
		await send(service, "Gone");
		await until(said, ["You wrote: Gone"]);
		service.forget();
		await until(() => live.get().session.turns, []);
		await send(service, "New");
		await until(said, ["You wrote: New"]);
	});
});

test.describe("what the service knows of the messages that it was sent", () => {
	test("holds while only the way there is lost", async () => {
		const { service, live, said } = opened();
		await until(() => live.get().link, "following");
		const { memory } = live.get();
		await send(service, "Hello");
		service.disconnect();
		await until(() => live.get().link, "lost");
		live.open();
		await until(() => live.get().link, "following");
		await until(said, ["You wrote: Hello"]);
		expect(live.get().memory).toBe(memory);
	});

	for (const [what, happens] of [
		["the session is closed", ({ service }) => service.end()],
		["it has another record", ({ service }) => service.forget()],
		["it has started again", ({ service }) => service.restart()],
		["the session is removed", ({ live }) => live.removed()],
	] as [string, (all: ReturnType<typeof opened>) => void][])
		test(`does not once ${what}`, async () => {
			const all = opened();
			await send(all.service, "Hello");
			await until(all.said, ["You wrote: Hello"]);
			const { memory } = all.live.get();
			happens(all);
			await until(() => all.live.get().memory !== memory, true);
		});
});

test("what is chosen between two turns is known before the service tells of it", async () => {
	const { service, live } = opened();
	await until(() => live.get().link, "following");
	const told = service.events.length;
	await chooses(live, { preset: "read-only", model: undefined });
	expect(service.events.length).toBe(told);
	expect(live.get().session.chosen).toEqual({ preset: "read-only" });
	await send(service, "Hello");
	await until(() => live.get().session.applied.preset, "read-only");
	expect(live.get().session.chosen).toEqual({});
	// While one runs the service tells it, and one that it does not take changes nothing.
	await send(service, "Work");
	await chooses(live, { preset: "ask" });
	await until(() => live.get().session.chosen, { preset: "ask" });
	service.breaks("configureSession");
	await expect(chooses(live, { preset: "project" })).rejects.toBeTruthy();
	live.dropKept();
	expect(live.get().session.chosen).toEqual({ preset: "ask" });
});

test("the last choice counts, however late the word of an earlier one comes", async () => {
	const { service, live } = opened();
	await until(() => live.get().link, "following");
	await send(service, "Work");
	await until(() => live.get().session.turns.length, 1);
	// The events of both come together, so that nothing ever says that the first one held.
	service.tells(false);
	const first = chooses(live, { preset: "read-only", model: "large" });
	const last = chooses(live, { preset: "project" });
	// It counts at once.
	expect(live.get().session.chosen).toEqual({
		preset: "project",
		model: "large",
	});
	await new Promise((go) => setTimeout(go, 50));
	service.tells(true);
	await Promise.all([first, last]);
	expect(live.get().session.chosen).toEqual({
		preset: "project",
		model: "large",
	});
});

test("a choice waits for the one before it, so that the service has the last one last", async () => {
	const { service, live } = opened();
	await until(() => live.get().link, "following");
	const { configureSession } = service.routes;
	const asked: object[] = [];
	Object.assign(service.routes, {
		configureSession: async (id: string, what: object) => {
			// The first one takes the longest.
			if (asked.push(what) === 1)
				await new Promise((go) => setTimeout(go, 100));
			return configureSession(id, what);
		},
	});
	const all = [
		chooses(live, { preset: "ask", model: "large" }),
		chooses(live, { preset: "project" }),
		chooses(live, { preset: "read-only" }),
	];
	await Promise.all(all);
	// What was chosen over before its turn came is not asked for.
	expect(asked).toEqual([
		{ preset: "ask", model: "large" },
		{ preset: "read-only" },
	]);
	await send(service, "Hello");
	await until(() => live.get().session.applied.preset, "read-only");
});

test("a choice that could not be set is asked for again as it is then, or let go", async () => {
	const { service, live } = opened();
	await until(() => live.get().link, "following");
	const next = async () =>
		(await service.routes.readSession(SESSION)).settings.next;
	service.breaks("configureSession");
	const first = chooses(live, { preset: "read-only" });
	live.choose({ preset: "project" });
	await expect(first).rejects.toBeTruthy();
	expect(live.get().session.chosen).toEqual({ preset: "project" });
	await live.setKept();
	expect(await next()).toEqual({ preset: "project" });
	service.breaks("configureSession");
	await expect(chooses(live, { preset: "read-only" })).rejects.toBeTruthy();
	expect(live.dropKept()).toEqual({ preset: "read-only" });
	// What was chosen before that and has been set is not lost with it.
	expect(live.get().session.chosen).toEqual({ preset: "project" });
	expect(await next()).toEqual({ preset: "project" });
});

test.describe("a service that is not there", () => {
	test("is asked for until it is, and that is said once it has been away for a moment", async () => {
		const service = new ServiceStandIn();
		await send(service, "Hello");
		service.isThere(false);
		const { live, said } = opened(service);
		// One answer that is lost is no news.
		await new Promise((go) => setTimeout(go, 300));
		expect(live.get().link).toBe("opening");
		await until(() => live.get().link, "lost");
		expect(live.get().failure?.detail).toBe("The service did not answer.");
		// The shell opens the stream all the same: that is no sign of anybody.
		live.open();
		await new Promise((go) => setTimeout(go, 400));
		expect(live.get().link).toBe("opening");
		expect(live.get().failure).toBeTruthy();
		service.isThere(true);
		await until(said, ["You wrote: Hello"]);
		await until(() => live.get().link, "following");
		expect(live.get().failure).toBeUndefined();
	});

	test("and that goes while it is followed is noticed when it is asked something", async () => {
		const { service, live, said } = opened();
		await send(service, "First");
		await until(() => live.get().link, "following");
		await until(said, ["You wrote: First"]);
		// It is there: nothing changes.
		live.check();
		await new Promise((go) => setTimeout(go, 50));
		expect(live.get().link).toBe("following");
		service.isThere(false);
		live.check();
		await until(() => live.get().link, "lost");
		live.open();
		await new Promise((go) => setTimeout(go, 400));
		// It has heard all there was before, and still nobody has said that nothing more has happened.
		expect(live.get().link).toBe("opening");
		service.isThere(true);
		live.open();
		await until(() => live.get().link, "following");
		expect(said()).toEqual(["You wrote: First"]);
	});
});

test.describe("while a service that was away comes back", () => {
	const reads = ({ asked }: ServiceStandIn) =>
		asked.filter(({ route }) => route === "readSession").length;
	const gone = async (service: ServiceStandIn, live: LiveSession) => {
		service.isThere(false);
		live.check();
		await until(() => live.get().link, "lost");
	};

	test("what happened meanwhile is told at once, though the shell still waits, and until then nothing is said to go on", async () => {
		test.setTimeout(20_000);
		const { service, live } = opened();
		await send(service, "Work");
		await until(() => live.get().link, "following");
		await until(() => live.get().session.turns.length, 1);
		await gone(service, live);
		service.finish();
		service.pauses = 60_000;
		service.isThere(true);
		const seen: string[] = [];
		live.subscribe(() => {
			const { link, failure, session } = live.get();
			const end = session.turns[0].end ? "ended" : "runs";
			seen.push(`${link}, ${failure ? "in doubt" : "sure"}, ${end}`);
		});
		await expect
			.poll(() => live.get().session.turns[0].end?.status, { timeout: 9000 })
			.toBe("completed");
		expect(live.get().link).toBe("following");
		expect(new Set(seen)).toEqual(
			new Set(["opening, in doubt, runs", "following, sure, ended"]),
		);
	});

	test("and will not say what became of the session, that stays in doubt until it does", async () => {
		test.setTimeout(30_000);
		const { service, live } = opened();
		await until(() => live.get().link, "following");
		await gone(service, live);
		service.breaks("readSession", {
			status: 503,
			code: null,
			detail: "Not yet.",
			record: null,
		});
		service.isThere(true);
		await expect.poll(() => live.get().link, { timeout: 9000 }).toBe("opening");
		await new Promise((go) => setTimeout(go, 600));
		expect(live.get().link).toBe("opening");
		expect(live.get().failure).toBeTruthy();
		await expect
			.poll(() => live.get().link, { timeout: 9000 })
			.toBe("following");
		expect(live.get().failure).toBeUndefined();
	});

	test("it is asked one question at a time, and none for a window that has gone", async () => {
		test.setTimeout(20_000);
		const { service, live } = opened();
		await until(() => live.get().link, "following");
		service.delay = 50;
		service.isThere(false);
		const before = reads(service);
		live.check();
		live.check();
		// Both at once, and then one of them again after a moment.
		await new Promise((go) => setTimeout(go, 1000));
		expect(reads(service) - before).toBe(3);
		live.close();
		live.check();
		await new Promise((go) => setTimeout(go, 5600));
		expect(reads(service) - before).toBe(3);
	});

	test("what it told while it was asked does not end the asking", async () => {
		const { service, live, said } = opened();
		await until(() => live.get().link, "following");
		const { readSession } = service.routes;
		Object.assign(service.routes, {
			readSession: async (id: string) => {
				await new Promise((go) => setTimeout(go, 100));
				return readSession(id);
			},
		});
		live.check();
		await send(service, "Hello");
		await until(said, ["You wrote: Hello"]);
		service.isThere(false);
		await until(() => live.get().link, "lost");
	});
});

test("a session that nobody wants any more is not followed once its record is read", async () => {
	const { service, live } = opened();
	await until(() => live.get().link, "following");
	service.delay = 80;
	service.restart();
	await until(() => live.get().link, "opening");
	const follows = () =>
		service.asked.filter(({ route }) => route === "followSession").length;
	const before = follows();
	live.close();
	await new Promise((go) => setTimeout(go, 250));
	expect(follows()).toBe(before);
});

test("limits that are chosen back count, also where the turn has ended before anybody here knew", async () => {
	const { service, live } = opened();
	await until(() => live.get().link, "following");
	await send(service, "Work");
	await until(() => live.get().session.turns.length, 1);
	await chooses(live, { preset: "read-only" });
	await until(() => live.get().session.chosen, { preset: "read-only" });
	service.tells(false);
	service.finish();
	await chooses(live, { preset: "ask" });
	expect(live.get().session.chosen).toEqual({ preset: "ask" });
	service.tells(true);
	await until(() => live.get().session.turns[0]?.end?.status, "completed");
	const { applied, chosen } = live.get().session;
	expect({ ...applied, ...chosen }.preset).toBe("ask");
});

test("the limits that a session cannot be given say why", () => {
	const can = { project_preset: true, full_preset: true };
	const has = (what: object, allowed: boolean) =>
		JSON.parse(
			JSON.stringify(cannotHave({ ...can, ...what }, "Codex", allowed)),
		);
	expect(has({}, true)).toEqual({});
	expect(has({}, false)).toEqual({ full: "This project does not allow it" });
	expect(has({ full_preset: false }, true)).toEqual({
		full: "Not yet tested with Codex",
	});
	expect(has({ project_preset: false }, true)).toEqual({
		project: "Not yet tested on this system",
	});
	expect(cannotHave(undefined, "Codex", true).full).toBeTruthy();
});

test("a window that is closed takes nothing more in", async () => {
	const { service, live, said } = opened();
	await until(() => live.get().link, "following");
	live.close();
	await send(service, "Hello");
	await new Promise((go) => setTimeout(go, 120));
	expect(said()).toEqual([]);
});

test.describe("the past ends where the service says", () => {
	/** The service, with what `later` picks of the stream passed on only after `ms`. */
	const slowly = (
		service: ServiceStandIn,
		ms: number,
		later: (seq: number) => boolean,
	) => {
		const { followSession } = service.routes;
		service.routes.followSession = (id, after, hear) =>
			followSession(id, after, (event) => {
				if (event.event !== "agent" || !later(event.data.seq)) hear(event);
				else setTimeout(() => hear(event), ms);
			});
	};

	test("however long it takes to tell it", async () => {
		const service = new ServiceStandIn();
		await send(service, "Hello");
		const all = service.events.length;
		slowly(service, 500, (seq) => seq === all);
		const { live } = opened(service);
		await until(() => live.get().session.seq, all - 1);
		await new Promise((go) => setTimeout(go, 350));
		expect(live.get().link).toBe("opening");
		await until(() => live.get().session.seq, all);
		// And then at once.
		expect(live.get().link).toBe("following");
	});

	test("with a number above the last one too, as a piece is left out once the whole is there", async () => {
		const service = new ServiceStandIn();
		await send(service, "Work");
		const all = service.events.length;
		const { followSession } = service.routes;
		service.routes.followSession = (id, after, hear) =>
			followSession(id, after, (event) => {
				if (event.event !== "agent" || event.data.seq !== all) hear(event);
			});
		const { live } = opened(service);
		await until(() => live.get().session.seq, all - 1);
		expect(live.get().link).toBe("opening");
		service.finish();
		await until(() => live.get().link, "following");
	});

	test("and is asked for again where no answer came, though things are told", async () => {
		const service = new ServiceStandIn();
		service.breaks("readSession");
		await send(service, "Hello");
		const { live, said } = opened(service);
		await until(said, ["You wrote: Hello"]);
		await new Promise((go) => setTimeout(go, 350));
		expect(live.get().link).toBe("opening");
		await until(() => live.get().link, "following");
		expect(live.get().failure).toBeUndefined();
	});

	test("and is asked for until it is known, though what was asked before the first event got no answer", async () => {
		const service = new ServiceStandIn();
		await send(service, "Hello");
		const { readSession } = service.routes;
		let asked = 0;
		Object.assign(service.routes, {
			readSession: async (id: string) => {
				if (++asked > 1) return readSession(id);
				await new Promise((go) => setTimeout(go, 100));
				throw NO_ANSWER;
			},
		});
		const { live, said } = opened(service);
		const links = new Set<string>();
		live.subscribe(() => links.add(live.get().link));
		await until(said, ["You wrote: Hello"]);
		await until(() => live.get().link, "following");
		expect(asked).toBe(2);
		// It told something meanwhile, so it was never away.
		expect([...links]).toEqual(["opening", "following"]);
	});

	test("which another stream does not know from the one before", async () => {
		const { service, live } = opened();
		await until(() => live.get().link, "following");
		service.disconnect();
		await until(() => live.get().link, "lost");
		await send(service, "Meanwhile");
		const { readSession } = service.routes;
		Object.assign(service.routes, {
			readSession: async (id: string) => {
				await new Promise((go) => setTimeout(go, 200));
				return readSession(id);
			},
		});
		live.open();
		await until(() => live.get().session.turns.length, 1);
		expect(live.get().link).toBe("opening");
		await until(() => live.get().link, "following");
	});

	test("and is asked for at once when a service that was away tells something", async () => {
		const service = new ServiceStandIn();
		await send(service, "Hello");
		service.isThere(false);
		const { live } = opened(service);
		await until(() => live.get().link, "lost");
		service.isThere(true);
		await expect
			.poll(() => live.get().link, { intervals: [10], timeout: 1000 })
			.toBe("following");
	});

	test("or where nothing more of it has come for a while, if it will not say", async () => {
		const service = new ServiceStandIn();
		await send(service, "Hello");
		const all = service.events.length;
		service.breaks("readSession", {
			status: 500,
			code: null,
			detail: "Something went wrong.",
			record: null,
		});
		slowly(service, 150, (seq) => seq === all);
		const { live } = opened(service);
		await until(() => live.get().session.seq, all);
		expect(live.get().link).toBe("opening");
		await until(() => live.get().link, "following");
	});

	test("and again where the service has less of it", async () => {
		const { service, live } = opened();
		await send(service, "Hello");
		await until(() => live.get().link, "following");
		await until(() => live.get().session.turns.length, 1);
		service.forget();
		await until(() => live.get().session.turns.length, 0);
		await until(() => live.get().link, "following");
	});
});

test.describe("what a session runs with", () => {
	const RUNS = { preset: "ask", model: "small" };
	const runs = (live: LiveSession) => {
		const { applied, chosen } = live.get().session;
		return { applied, chosen };
	};

	test("and what was chosen while nobody looked is known from the start", async () => {
		const service = new ServiceStandIn();
		await send(service, "Hello");
		// No turn runs, so this is in no event.
		await service.routes.configureSession(SESSION, { preset: "read-only" });
		const { live } = opened(service);
		await until(() => live.get().link, "following");
		expect(runs(live)).toEqual({
			applied: RUNS,
			chosen: { preset: "read-only" },
		});
		await send(service, "And now");
		await until(() => runs(live), {
			applied: { ...RUNS, preset: "read-only" },
			chosen: {},
		});
	});

	test("is what the service says, also where no event has said it", async () => {
		const { service, live } = opened();
		await until(() => live.get().link, "following");
		const { readSession } = service.routes;
		Object.assign(service.routes, {
			readSession: async (id: string) => ({
				...(await readSession(id)),
				settings: { now: { ...RUNS, reasoning_effort: "high" }, next: null },
			}),
		});
		live.check();
		await until(() => runs(live).applied, {
			...RUNS,
			reasoning_effort: "high",
		});
	});

	test("has no model where the service says none, whatever it had before", async () => {
		const { service, live } = opened();
		await send(service, "Hello");
		await until(() => runs(live).applied, RUNS);
		service.end();
		// Another window opens it again, and the runtime does not list that model any more.
		service.unlisted = "small";
		service.resume();
		live.open();
		await until(() => live.get().link, "following");
		await until(() => runs(live).applied, { preset: "ask" });
	});

	test("is not what an answer says that the events have overtaken", async () => {
		const service = new ServiceStandIn();
		await service.routes.configureSession(SESSION, { preset: "read-only" });
		const { readSession } = service.routes;
		Object.assign(service.routes, {
			readSession: async (id: string) => {
				const view = await readSession(id);
				await new Promise((go) => setTimeout(go, 200));
				// Beside it, what no event says.
				const now = { ...view.settings.now, reasoning_effort: "high" };
				return { ...view, settings: { ...view.settings, now } };
			},
		});
		const { live } = opened(service);
		await new Promise((go) => setTimeout(go, 50));
		await send(service, "Hello");
		await until(() => live.get().link, "following");
		expect(runs(live)).toEqual({
			applied: { ...RUNS, preset: "read-only", reasoning_effort: "high" },
			chosen: {},
		});
	});

	test("is not what an answer says from before the last choice", async () => {
		const service = new ServiceStandIn();
		await service.routes.configureSession(SESSION, { model: "large" });
		const { readSession } = service.routes;
		const waits: (() => void)[] = [];
		Object.assign(service.routes, {
			readSession: async (id: string) => {
				const view = await readSession(id);
				if (waits.length === 0) await new Promise<void>((go) => waits.push(go));
				return view;
			},
		});
		const { live } = opened(service);
		await until(() => waits.length, 1);
		await chooses(live, { preset: "read-only" });
		waits[0]();
		await until(() => live.get().link, "following");
		// What had been chosen before is known as well.
		expect(runs(live)).toEqual({
			applied: RUNS,
			chosen: { model: "large", preset: "read-only" },
		});
	});

	test("counts from where the past ends, whatever is still to be told of it", async () => {
		const service = new ServiceStandIn();
		await send(service, "Hello");
		await service.routes.configureSession(SESSION, { model: "large" });
		service.tells(false);
		const { live } = opened(service);
		await until(() => live.get().view !== undefined, true);
		// Chosen while the past is still on its way.
		await chooses(live, { preset: "read-only" });
		service.tells(true);
		await until(() => live.get().link, "following");
		await until(() => runs(live).chosen, {
			model: "large",
			preset: "read-only",
		});
	});

	test("says whether a choice counted whose answer did not come", async () => {
		const { service, live } = opened();
		await until(() => live.get().link, "following");
		service.breaks("configureSession", NO_ANSWER, true);
		await chooses(live, { preset: "read-only" }).catch(() => {
			live.dropKept();
			live.check();
		});
		await until(() => runs(live).chosen, { preset: "read-only" });
		// And whether another window has changed it back.
		await service.routes.configureSession(SESSION, { preset: "ask" });
		live.check();
		await until(() => runs(live).chosen, {});
	});
});

test.describe("what is chosen in a session that is closed", () => {
	const closed = async () => {
		const { service, live, ...rest } = opened();
		await until(() => live.get().link, "following");
		service.end();
		await until(() => live.get().link, "over");
		service.asked.length = 0;
		return { service, live, ...rest };
	};
	const configured = ({ asked }: ServiceStandIn) =>
		asked
			.filter(({ route }) => route === "configureSession")
			.map(({ with: [, what] }) => what);

	test("is kept until it is opened again, and set then", async () => {
		const { service, live } = await closed();
		live.choose({ preset: "project" });
		live.choose({ preset: "read-only", model: "large" });
		expect(live.get().session.chosen).toEqual({
			preset: "read-only",
			model: "large",
		});
		expect(configured(service)).toEqual([]);
		service.resume();
		live.goOn(SESSION);
		// What the service says before does not count, for it knows nothing of it.
		await until(() => live.get().link, "following");
		expect(live.get().session.chosen.preset).toBe("read-only");
		await live.setKept();
		expect(configured(service)).toEqual([
			{ preset: "read-only", model: "large" },
		]);
		await live.setKept();
		expect(configured(service)).toHaveLength(1);
		await send(service, "Hello");
		await until(() => live.get().session.applied, {
			preset: "read-only",
			model: "large",
		});
		expect(live.get().session.chosen).toEqual({});
	});

	test("as nobody here knew yet too", async () => {
		const { service, live } = opened();
		await until(() => live.get().link, "following");
		service.tells(false);
		service.end();
		live.choose({ preset: "read-only" });
		expect(live.get().session.chosen).toEqual({ preset: "read-only" });
		service.tells(true);
		await until(() => live.get().link, "over");
		expect(live.get().session.chosen).toEqual({ preset: "read-only" });
	});

	test("goes in the order in which it was chosen, and the last one counts", async () => {
		const { service, live } = await closed();
		live.choose({ preset: "project" });
		service.resume();
		service.delay = 100;
		live.goOn(SESSION);
		await until(() => live.get().link, "following");
		const set = live.setKept();
		await new Promise((go) => setTimeout(go, 20));
		live.choose({ preset: "read-only" });
		await set;
		expect(configured(service)).toEqual([
			{ preset: "project" },
			{ preset: "read-only" },
		]);
		expect(live.get().session.chosen).toEqual({ preset: "read-only" });
	});

	test("is not set again after something else, where its answer was lost", async () => {
		const { service, live } = await closed();
		live.choose({ preset: "project" });
		service.resume();
		live.goOn(SESSION);
		service.breaks("configureSession");
		await expect(live.setKept()).rejects.toBeTruthy();
		live.choose({ preset: "read-only" });
		// It waits with what is still to be set, so that the last one is set last.
		expect(configured(service)).toEqual([{ preset: "project" }]);
		await live.setKept();
		expect(configured(service)).toEqual([
			{ preset: "project" },
			{ preset: "read-only" },
		]);
	});

	test("counts also where the past is still being told when it is set", async () => {
		const { service, live } = await closed();
		live.choose({ preset: "read-only" });
		service.resume();
		await send(service, "Hello");
		service.tells(false);
		live.goOn(SESSION);
		// The service has said what the session runs with, and that counts only with the last event of the past.
		await new Promise((go) => setTimeout(go, 50));
		await live.setKept();
		service.tells(true);
		await until(() => live.get().link, "following");
		await until(() => live.get().session.chosen, { preset: "read-only" });
	});

	test("or before one has begun is set only where it did not begin with it", async () => {
		const service = new ServiceStandIn();
		const live = new LiveSession(service.routes);
		live.choose({ preset: "ask", model: "large" });
		live.goOn(SESSION, { preset: "ask", model: "small" });
		await live.setKept();
		expect(configured(service)).toEqual([{ model: "large" }]);
		await until(() => live.get().link, "following");
		expect(live.get().session.chosen).toEqual({ model: "large" });
	});

	test("and did count, though the answers were lost, is what the button shows in the end", async () => {
		const { service, live } = await closed();
		live.choose({ preset: "read-only" });
		service.resume();
		live.goOn(SESSION);
		await until(() => live.get().link, "following");
		service.breaks("configureSession", NO_ANSWER, true);
		await expect(live.setKept()).rejects.toMatchObject({ status: null });
		live.dropKept();
		service.breaks("readSession");
		live.doubt();
		// Nobody knows what it runs with, until the service has been asked: also where that is lost once.
		expect(live.get()).toMatchObject({ isKnown: false });
		expect(live.get().session.chosen).toEqual({});
		await until(() => live.get().session.chosen, { preset: "read-only" });
		expect(live.get()).toMatchObject({ isKnown: true, link: "following" });
	});

	test("and is in doubt stays so until the service has said it, whatever is told meanwhile", async () => {
		const { service, live, said } = opened();
		await until(() => live.get().link, "following");
		service.delay = 300;
		live.doubt();
		service.delay = 0;
		await send(service, "Hello");
		await until(said, ["You wrote: Hello"]);
		expect(live.get().isKnown).toBe(false);
		await until(() => live.get().isKnown, true);
	});

	test("and is in doubt once somebody else has opened the session again is known again, and so is what happens there", async () => {
		const { service, live } = await closed();
		service.resume();
		const sent = send(service, "From elsewhere");
		// At once: the window can hear by itself that it is open again.
		live.doubt();
		expect(live.get()).toMatchObject({ isKnown: false, link: "over" });
		await sent;
		await until(() => live.get().isKnown, true);
		await until(() => live.get().link, "following");
		expect(live.get().session.turns.at(-1)?.sent?.text).toBe("From elsewhere");
		// One that is closed all the same is asked about once.
		service.end();
		await until(() => live.get().link, "over");
		const before = service.asked.length;
		live.doubt();
		await until(() => live.get().isKnown, true);
		await new Promise((go) => setTimeout(go, 100));
		expect(live.get().link).toBe("over");
		expect(service.asked.slice(before).map(({ route }) => route)).toEqual([
			"readSession",
		]);
	});

	test("and cannot be set is what the session has, and not what was chosen", async () => {
		const { service, live } = await closed();
		live.choose({ preset: "read-only" });
		service.resume();
		live.goOn(SESSION);
		await until(() => live.get().link, "following");
		expect(live.dropKept()).toEqual({ preset: "read-only" });
		expect(live.get().session.chosen).toEqual({});
		await live.setKept();
		expect(configured(service)).toEqual([]);
	});
});
