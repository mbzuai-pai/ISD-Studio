// What a runtime offers before there is a session of it, in Studio's words (`src/workspace/agent/offers.ts`), and how a project's
// sessions are named and ordered in its list (`src/workspace/agent/sessionRows.ts`).
import { expect, test } from "@playwright/test";
import type { ProviderOffer } from "../src/agent-bridge/types";
import { offerOf, offersOf } from "../src/workspace/agent/offers";
import { sinceThen } from "../src/workspace/agent/sessionRows";
import { OFFERS, READY } from "../src/workspace/dev/sessionsStandIn";

const offer = (change: object = {}) =>
	offersOf([{ ...READY, ...change } as ProviderOffer])[0];

test.describe("a runtime that is ready", () => {
	test("says where the words go, on whose sign-in, and on which terms", () => {
		const { head, where, terms, model, models, missing } = offer();
		expect(missing).toBeUndefined();
		expect(head).toBe("Codex · ChatGPT Plus");
		expect(where).toBe(
			"What you send, and what the agent reads, goes to OpenAI through your ChatGPT sign-in.",
		);
		expect(terms).toHaveLength(1);
		expect(terms?.[0].method).toBe("ChatGPT sign-in (Plus)");
		expect(terms?.[0].training).toContain("May be used for training unless");
		expect([model, models.map(({ label }) => label)]).toEqual([
			"small",
			["Small", "Large"],
		]);
	});

	for (const [plan, trains] of [
		["free", true],
		["pro", true],
		["business", false],
		["enterprise", false],
	] as const)
		test(`on the plan ${plan} ${trains ? "may be trained on" : "is not trained on"}`, () => {
			const { terms } = offer({ auth: { ...READY.auth, plan } });
			expect(
				terms?.map(({ training }) => /^May be used/.test(training)),
			).toEqual([trains]);
		});

	test("on a plan that nobody knows gives the terms of both cases", () => {
		for (const plan of [null, "something-new"]) {
			const { head, terms } = offer({ auth: { ...READY.auth, plan } });
			expect(head).toBe("Codex · ChatGPT");
			expect(terms?.map(({ method }) => method)).toEqual([
				"ChatGPT on a plan of your own",
				"ChatGPT of an organization",
			]);
		}
	});

	test("on an API key says so", () => {
		const [{ head, where, terms }] = offersOf([OFFERS["api-key"]]);
		expect(head).toBe("Codex · API key");
		expect(where).toContain("through your own API key.");
		expect(terms?.map(({ method }) => method)).toEqual(["API key"]);
	});

	test("on a sign-in that Studio does not know claims nothing about it", () => {
		const { head, where, terms, missing } = offer({
			auth: { ...READY.auth, method: "somethingElse" },
		});
		expect(head).toBe("Codex · signed in");
		expect(where).toContain("through your Codex sign-in.");
		expect(terms).toEqual([]);
		expect(missing).toBeUndefined();
	});

	test("and does not list its models can be asked all the same", () => {
		const { models, noModels, missing } = offer({
			models: null,
			problems: { models: "It did not answer in time." },
		});
		expect([models, noModels, missing]).toEqual([
			[],
			"It did not answer in time.",
			undefined,
		]);
	});
});

test.describe("what is missing", () => {
	const missing = (which: string) => offersOf([OFFERS[which]])[0].missing;

	test("a runtime that is not there, with what installs the version that was tested", () => {
		expect(missing("not-installed")?.says).toMatch(
			/^The agent is Codex, which OpenAI makes and you install yourself\. You sign in to it with your ChatGPT account, or with an API key from OpenAI\./,
		);
		expect(missing("not-installed")).toMatchObject({
			title: "Codex is not on this computer",
			command: "npm install -g @openai/codex@0.160.1",
			pages: [
				{ href: "https://nodejs.org/en/download" },
				{ href: "https://github.com/openai/codex" },
			],
			waits: "Codex is not installed",
		});
	});

	test("a version that Studio does not know, or that is too old", () => {
		expect(missing("other-version")).toMatchObject({
			title: "Studio does not work with Codex 0.163.0 yet",
			command: "npm install -g @openai/codex@0.160.1",
		});
		const title = (version: string | null) =>
			offer({ status: { ...READY.status, supported: false, version } }).missing
				?.title;
		expect(title("0.99.0")).toBe("Codex 0.99.0 is too old for Studio");
		expect(title("0.160.0")).toBe("Codex 0.160.0 is too old for Studio");
		expect(title("1.0.0")).toBe("Studio does not work with Codex 1.0.0 yet");
		expect(title(null)).toBe("Codex does not say which version it is");
	});

	test("a sign-in, which the person does in the runtime's own way", () => {
		expect(missing("signed-out")).toMatchObject({
			title: "Codex is not signed in",
			command: "codex login",
		});
		expect(missing("signed-out")?.pages).toBeUndefined();
		// Where the runtime says how, that is what is said, and no command that may not be the right one.
		const own = offer({
			auth: {
				...READY.auth,
				state: "signed-out",
				how_to_sign_in: "ask your administrator for an account",
			} as never,
		}).missing;
		expect(own?.says).toBe("Ask your administrator for an account.");
		expect(own?.command).toBeUndefined();
	});

	test("nothing, where the runtime cannot say whether it is signed in: it is asked, and says what is wrong", () => {
		const { head, missing } = offer({
			auth: { ...READY.auth, state: "unknown", method: null, plan: null },
		});
		expect(head).toBe("Codex · sign-in unknown");
		expect(missing).toBeUndefined();
	});

	test("the sign-in alone, which leaves the runtime there to be asked", () => {
		const all = offersOf([
			{
				...READY,
				auth: null,
				problems: { auth: "It did not answer in time." },
			},
		]);
		expect(all).toHaveLength(1);
		expect(all[0].missing).toBeUndefined();
	});

	test("an answer about it, with the reason", () => {
		expect(
			offer({
				status: null,
				auth: null,
				problems: { status: "It did not answer in time." },
			}).missing,
		).toMatchObject({
			title: "Studio could not look for Codex",
			says: "It did not answer in time.",
		});
	});
});

test("a runtime that this window has no words for is left out, and one that was not asked says what is known", () => {
	expect(
		offersOf([{ ...READY, provider: "another" } as ProviderOffer]),
	).toEqual([]);
	expect(offerOf(undefined, "codex")).toMatchObject({
		name: "Codex",
		where:
			"What you send, and what the agent reads, goes to OpenAI through your Codex sign-in.",
		models: [],
	});
	expect(offerOf([], "another").name).toBe("another");
});

test("how long ago a session was used is said in few words", () => {
	const now = Date.parse("2026-12-27T12:00:00Z");
	const ago = (text: string) => sinceThen(Date.parse(text), now);
	expect(ago("2026-12-27T11:59:30Z")).toBe("now");
	expect(ago("2026-12-27T11:48:00Z")).toBe("12 min");
	expect(ago("2026-12-27T08:59:00Z")).toBe("3 h");
	expect(ago("2026-12-26T12:00:00Z")).toBe("1 d");
	expect(ago("2026-12-25T11:00:00Z")).toBe("2 d");
	expect(ago("2026-12-01T12:00:00Z")).toBe("1 Dec");
	expect(ago("2025-12-24T12:00:00Z")).toBe("24 Dec 2025");
	// A clock that goes a little wrong is no "-1 min".
	expect(ago("2026-12-27T12:00:20Z")).toBe("now");
});
