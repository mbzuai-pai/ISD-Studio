// A session of the service's as the window follows it (`src/workspace/agent/live.ts`), against a service that is pretended
// (`src/workspace/dev/serviceStandIn.ts`): what is drawn is what the service told, and a window that is not told says so.
import { expect, test } from "@playwright/test";
import { LiveSession } from "../src/workspace/agent/live";
import { cannotHave } from "../src/workspace/agent/telling";
import { SESSION, ServiceStandIn } from "../src/workspace/dev/serviceStandIn";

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
	expect(live.get().link).toBe("opening");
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

	test("and cannot read it is asked once, and that is said", async () => {
		const service = new ServiceStandIn();
		let loads = 0;
		const live = new LiveSession(service.routes, SESSION, async () => {
			loads++;
		});
		live.open();
		await until(() => live.get().link, "following");
		service.restart();
		await until(() => live.get().link, "lost");
		expect(live.get().failure?.code).toBe("unknown_session");
		await new Promise((go) => setTimeout(go, 200));
		expect(loads).toBe(1);
		// Whoever tries again has it read again.
		live.open();
		await until(() => loads, 2);
		await until(() => live.get().link, "lost");
	});
});

test("who waits for something to be told hears when it is, or that it was not", async () => {
	const { service, live } = opened();
	const one = live.until(({ turns }) => turns.length === 1, 1000);
	await send(service, "Hello");
	expect(await one).toBe(true);
	expect(await live.until(({ turns }) => turns.length === 1, 0)).toBe(true);
	expect(await live.until(({ turns }) => turns.length === 2, 30)).toBe(false);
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

test("what is chosen between two turns is known before the service tells of it", async () => {
	const { service, live } = opened();
	await until(() => live.get().link, "following");
	const told = service.events.length;
	await live.choose({ preset: "read-only", model: undefined });
	expect(service.events.length).toBe(told);
	expect(live.get().session.chosen).toEqual({ preset: "read-only" });
	await send(service, "Hello");
	await until(() => live.get().session.applied.preset, "read-only");
	expect(live.get().session.chosen).toEqual({});
	// While one runs the service tells it, and one that it does not take changes nothing.
	await send(service, "Work");
	await live.choose({ preset: "ask" });
	await until(() => live.get().session.chosen, { preset: "ask" });
	service.breaks("configureSession");
	await expect(live.choose({ preset: "project" })).rejects.toBeTruthy();
	expect(live.get().session.chosen).toEqual({ preset: "ask" });
});

test("the last choice counts, however late the word of an earlier one comes", async () => {
	const { service, live } = opened();
	await until(() => live.get().link, "following");
	await send(service, "Work");
	await until(() => live.get().session.turns.length, 1);
	// The events of both come together, so that nothing ever says that the first one held.
	service.tells(false);
	const first = live.choose({ preset: "read-only", model: "large" });
	const last = live.choose({ preset: "project" });
	await new Promise((go) => setTimeout(go, 50));
	service.tells(true);
	await Promise.all([first, last]);
	expect(live.get().session.chosen).toEqual({
		preset: "project",
		model: "large",
	});
	service.finish();
	await until(() => live.get().session.turns[0].end !== undefined, true);
	// While no turn runs there are no events, and an answer can come after a later one.
	const { configureSession } = service.routes;
	Object.assign(service.routes, {
		configureSession: async (id: string, what: { preset?: "ask" }) => {
			await configureSession(id, what);
			if (what.preset === "ask") await new Promise((go) => setTimeout(go, 100));
		},
	});
	await Promise.all([
		live.choose({ preset: "ask" }),
		live.choose({ preset: "read-only" }),
	]);
	expect(live.get().session.chosen.preset).toBe("read-only");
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
	await live.choose({ preset: "read-only" });
	await until(() => live.get().session.chosen, { preset: "read-only" });
	service.tells(false);
	service.finish();
	await live.choose({ preset: "ask" });
	expect(live.get().session.chosen).toEqual({ preset: "ask" });
	service.tells(true);
	await until(() => live.get().session.turns[0]?.end?.status, "completed");
	expect(live.get().session.chosen).toEqual({ preset: "ask" });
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
