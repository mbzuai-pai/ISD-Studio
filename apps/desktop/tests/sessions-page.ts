// The sessions of a project in the window, with a service that is pretended (`src/workspace/dev/sessionsStandIn.ts`): what the tests
// do there, and look at.
import { expect, type Page } from "@playwright/test";
import type { SessionsRoutes } from "../src/workspace/agent/sessions";
import type { SessionsStandIn } from "../src/workspace/dev/sessionsStandIn";
import { composer, field, limits, panel } from "./live-panel";
import { type OpenOptions, openShell } from "./shell-page";

export const said = (page: Page) => page.locator("[data-slot=person-message]");
export const missing = (page: Page) =>
	page.locator("[data-slot=missing-notice]");
export const first = (page: Page) =>
	page.locator("[data-slot=first-message-notice]");
export const send = (page: Page) =>
	composer(page).getByRole("button", { name: "Send", exact: true });
export const stop = (page: Page) =>
	composer(page).getByRole("button", { name: "Stop", exact: true });
/** The rows of the sidebar's list, and the name over the panel. */
export const rows = (page: Page) =>
	page.getByRole("list", { name: "Sessions" }).getByRole("listitem");
export const row = (page: Page, name: string | RegExp) =>
	rows(page).getByRole("button", { name }).first();
export const head = (page: Page) =>
	panel(page).locator("[data-slot=session-title]");

export async function open(page: Page, options: Partial<OpenOptions> = {}) {
	await openShell(page, {
		width: 1280,
		height: 800,
		service: "sessions",
		...options,
	});
	await expect(field(page)).toBeVisible();
	// What the runtime offers is there.
	if (!options.has) await expect(first(page).or(missing(page))).toBeVisible();
}
export const say = async (page: Page, text: string) => {
	await field(page).fill(text);
	await field(page).press("Enter");
};
export const newSession = (page: Page) =>
	page
		.locator('[data-region="sidebar"]')
		.getByRole("button", { name: "New session" })
		.click();
/**
 * The row of this session says that it is closed: the window has taken in that it has ended. What is pressed before that finds it
 * open.
 */
export const isClosedHere = (page: Page, name: RegExp) =>
	expect(row(page, name)).toHaveAccessibleDescription(/Closed/);
/** Does this to the service of the page. */
export const does = (page: Page, what: (service: SessionsStandIn) => void) =>
	page.evaluate(
		`(${what.toString()})(window.shellDev.sessions)`,
	) as Promise<void>;
/**
 * From now on what the window asks for with this route waits, of the session with this ID or else of the project, until the answer of
 * this is called: a test that counts on how long something takes fails on a slow machine.
 */
export async function holds(
	page: Page,
	route: keyof SessionsRoutes,
	id?: string,
) {
	const held = await page.evaluateHandle(
		([route, id]) => {
			const { sessions } = window.shellDev ?? {};
			if (!sessions) throw new Error("no service is pretended here");
			const routes = id ? sessions.of(id).routes : sessions.routes;
			const answers = routes[route as "readSession"];
			const waits: (() => void)[] = [];
			Object.assign(routes, {
				[route]: async (...asked: Parameters<typeof answers>) => {
					await new Promise<void>((go) => waits.push(go));
					return answers(...asked);
				},
			});
			return { routes, route, answers, waits };
		},
		[route, id] as const,
	);
	const goesOn = () =>
		held.evaluate(({ routes, route, answers, waits }) => {
			Object.assign(routes, { [route]: answers });
			for (const go of waits) go();
		});
	/** So many have been asked for. */
	const isAsked = (times = 1) =>
		expect.poll(() => held.evaluate(({ waits }) => waits.length)).toBe(times);
	return { goesOn, isAsked };
}
/** What the window asked of a kind, in order. */
export const asked = (page: Page, route: string) =>
	page.evaluate(
		(route) =>
			(window.shellDev?.sessions.asked ?? [])
				.filter((one) => one.route === route)
				.map((one) => one.with),
		route,
	) as Promise<[number, Record<string, unknown>][]>;
/** What was sent in this session, in order. */
export const heard = (page: Page, id: string) =>
	page.evaluate(
		(id) =>
			(window.shellDev?.sessions.services.get(id)?.asked ?? [])
				.filter(({ route }) => route === "sendMessage")
				.map((one) => (one.with[1] as { text: string }).text),
		id,
	);

/** Chooses this in the menu of the limits. */
export const choose = async (page: Page, name: RegExp) => {
	await limits(page).click();
	await page.getByRole("menuitemradio", { name }).click();
};
/** The limits that each turn of this session was worked on with, in order. */
export const ranWith = (page: Page, id: string) =>
	page.evaluate(
		(id) =>
			(window.shellDev?.sessions.services.get(id)?.events ?? []).flatMap(
				(event) => (event.kind === "turn.started" ? [event.data.preset] : []),
			),
		id,
	);
/** The window comes to the front again, after the person was elsewhere. */
export const comesBack = (page: Page) =>
	page.evaluate(() => void window.dispatchEvent(new Event("focus")));
