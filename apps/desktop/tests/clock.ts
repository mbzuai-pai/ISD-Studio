import { expect, type Page } from "@playwright/test";

/**
 * The page's clock (`page.clock.install()` came first) stands still from here on, and goes only as far as it is told. Where the
 * page stalls for longer than these 100 ms the moment is over and Playwright refuses, but the clock stands by then, and the next
 * try holds.
 */
export const hold = (page: Page) =>
	expect(async () =>
		page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100),
	).toPass();
