// React says what is wrong with a component only where it is not built as it ships, and the other tests open such a build. So each
// development-only page is opened once from the development server, and may have nothing to say: also in the states that draw parts
// which its first one does not have, and with each page of version 1. What only a press shows is not seen here.
import { expect, test } from "@playwright/test";
import { slug } from "../src/app/nav";
import { pages } from "../src/science";
import { MODULES } from "./components-page";

const PAGES = [
	"components",
	"tokens",
	"kit",
	"fixture=empty",
	...pages.map((page) => `fixture#${slug(page)}`),
	"shell",
	"shell&agent=working",
	"shell&agent=finished&says=report",
	"shell&agent=failed",
	"shell&agent=needs-you",
	"shell&agent=needs-you&requests=files",
	"shell&agent=needs-you&requests=several",
	"shell&service=steer",
	"shell&service=sessions&has=3",
	"shell&canvas=start",
	"shell&explorer=some",
	"shell&explorer=nothing",
	"shell&explorer=many",
	"structure",
	"structure=RNA-001&model=bound",
	"structure&files=ok,values",
	"structure&files=refused",
	"figure",
	"figure&file=refused",
	"table",
	"table&file=refused",
	"text",
	"text&file=refused",
	"document",
	"document=written",
	"document&file=refused",
	"array",
	"array=pairs",
	"array=training",
	"array=genes",
	"array=odd",
	"array&file=refused",
	"sequence",
	"sequence=aligned",
	"sequence=folded",
	"sequence=proteins",
	"sequence=one",
	"sequence&file=refused",
];
/** What the browser itself says of how it draws the model, which depends on the machine. */
const OF_THE_BROWSER = /WebGL/;

for (const query of PAGES)
	test(`/?${query} opens without a word of React's`, async ({ page }) => {
		const said: string[] = [];
		page.on("console", (message) => {
			if (
				["error", "warning"].includes(message.type()) &&
				!OF_THE_BROWSER.test(message.text())
			)
				said.push(message.text());
		});
		page.on("pageerror", (error) => said.push(error.message));
		await page.goto(`${MODULES}/?${query}`);
		await expect(page.locator("#root")).not.toBeEmpty();
		await page.waitForLoadState("networkidle");
		expect(said).toEqual([]);
	});
