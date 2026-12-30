// The agent panel with a pretended service (`src/workspace/dev/serviceStandIn.ts`): what its tests do in it, and look at.
import { expect, type Page } from "@playwright/test";
import type { ServiceStandIn } from "../src/workspace/dev/serviceStandIn";
import { openShell } from "./shell-page";

export const panel = (page: Page) => page.locator('[data-region="agent"]');
export const field = (page: Page) =>
	panel(page).getByRole("textbox", { name: /^Message/ });
export const composer = (page: Page) => page.locator("[data-slot=composer]");
export const turns = (page: Page) => page.locator("[data-slot=agent-turn]");
export const held = (page: Page) =>
	page.locator("[data-slot=person-message][data-state=held]");
export const card = (page: Page) => page.locator("[data-slot=request-card]");

export async function open(
	page: Page,
	service: "steer" | "queue" | "none" = "steer",
	refers?: "ready" | "slow" | "broken",
) {
	await openShell(page, { width: 1280, height: 800, service, refers });
	await expect(field(page)).toBeVisible();
}
export async function say(page: Page, text: string) {
	await field(page).fill(text);
	await field(page).press("Enter");
}
export const limits = (page: Page) =>
	panel(page).getByRole("button", { name: /^Limits: / });
/** The answers of a request count from a second after they came into view, and so does a message to a question. */
export async function answer(page: Page, name: string | RegExp) {
	const button = card(page).getByRole("button", { name });
	await expect(button).not.toHaveAttribute("aria-disabled");
	await button.click();
}
/** Does this to the service of the page. */
export const does = (page: Page, what: (service: ServiceStandIn) => void) =>
	page.evaluate(
		`(${what.toString()})(window.shellDev.service)`,
	) as Promise<void>;
/** What the window asked the service for, in order, without what it asks by itself. */
export const asked = (page: Page) =>
	page.evaluate(() =>
		(window.shellDev?.service.asked ?? [])
			.filter(
				({ route }) =>
					!["followSession", "readSession", "sessionApprovals"].includes(route),
			)
			.map(({ route, with: [, ...rest] }) => ({ route, rest })),
	);
/** Listens from now on: answers with all that assistive technology has been told since, in order. */
export async function hears(page: Page) {
	const said = await page.evaluateHandle(() => {
		const said: string[] = [];
		const region = document.querySelector("[data-slot=announcer]");
		if (!region) throw new Error("nothing is announced here");
		new MutationObserver((changes) => {
			for (const { addedNodes } of changes)
				for (const one of addedNodes) said.push(one.textContent ?? "");
		}).observe(region, { childList: true });
		return said;
	});
	return () => said.jsonValue();
}
