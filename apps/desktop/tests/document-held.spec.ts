// What a reviewer found in the window of the document viewer at f66d68de: each of these failed there.
import { expect, type Page, test } from "@playwright/test";
import { DEV, MODULES } from "./components-page";

test.use({
	baseURL: DEV,
	viewport: { width: 900, height: 500 },
	permissions: ["clipboard-read", "clipboard-write"],
});
const view = (page: Page) => page.locator("[data-slot=document]");
const field = (page: Page) => page.getByRole("textbox");
const button = (page: Page, name: string | RegExp) =>
	page.getByRole("button", { name, exact: true });
const marked = (page: Page) => page.evaluate(() => String(getSelection()));
const writes = (page: Page, words: string, others: string) =>
	page.evaluate(
		([words, others]) => {
			window.documentDev?.(words, others);
			window.dispatchEvent(new Event("focus"));
		},
		[words, others],
	);
async function opens(page: Page, text?: string, query = "=short") {
	await page.goto(`/?document${query}`);
	await expect(view(page)).toBeVisible({ timeout: 30_000 });
	await page.evaluate(() => document.fonts.ready);
	if (text === undefined) return;
	await writes(page, "", text);
	await expect(
		view(page).getByText("The very end.", { exact: true }),
	).toBeAttached({
		timeout: 20_000,
	});
}
const clipboard = (page: Page, type: string) =>
	page.evaluate(async (type) => {
		const [item] = await navigator.clipboard.read();
		return (await item.getType(type)).text();
	}, type);
const copies = async (page: Page) => {
	await page.evaluate(() => navigator.clipboard.writeText("-"));
	await page.keyboard.press("ControlOrMeta+c");
	await expect.poll(() => clipboard(page, "text/plain")).not.toBe("-");
};
/** How far under the edge of the view the one of these elements with the words stands. */
const downOf = (page: Page, of: string, words: string) =>
	view(page).evaluate(
		(view, [of, words]) => {
			const one = [...view.querySelectorAll(of)].find((one) =>
				one.textContent?.includes(words),
			);
			const top = one?.getBoundingClientRect().top ?? Number.NaN;
			return Math.round(top - view.getBoundingClientRect().top);
		},
		[of, words],
	);
const goesTo = (page: Page, of: string, words: string, down = 0) =>
	view(page).evaluate(
		(view, [of, words, down]) => {
			const one = [...view.querySelectorAll(String(of))].find((one) =>
				one.textContent?.includes(String(words)),
			);
			view.scrollTop +=
				(one?.getBoundingClientRect().top ?? 0) -
				view.getBoundingClientRect().top -
				Number(down);
		},
		[of, words, down],
	);

test.describe("what somebody reads stays where it is", () => {
	const week = (n: number) =>
		`## Week ${n}\n\n### Result\n\nRNA-${n}x was measured.`;
	test("also under a heading that stands in each part", async ({ page }) => {
		await opens(
			page,
			`# Notes\n\n${Array.from({ length: 60 }, (_, i) => week(60 - i)).join("\n\n")}\n\nThe very end.`,
		);
		await goesTo(page, "p", "RNA-30x", 34);
		const was = await downOf(page, "p", "RNA-30x");
		await writes(page, "# Notes\n\n", `# Notes\n\n${week(61)}\n\n`);
		await expect(view(page).getByText("RNA-61x")).toBeAttached();
		expect(await downOf(page, "p", "RNA-30x")).toBe(was);
	});
	test("in a list that is longer than the view, with nothing behind it", async ({
		page,
	}) => {
		const items = (from: number, to: number) =>
			Array.from({ length: to - from }, (_, i) => `- item ${from + i}x`).join(
				"\n",
			);
		// Nothing stands behind it that could hold the place.
		await opens(page, `The very end.\n\n${items(0, 400)}`);
		await goesTo(page, "li", "item 200x");
		await writes(page, "- item 0x", `${items(1000, 1020)}\n- item 0x`);
		await expect(view(page).getByText("item 1019x")).toBeAttached();
		expect(Math.abs(await downOf(page, "li", "item 200x"))).toBeLessThan(2);
	});
	test("in a table that grows at its end, with words behind it", async ({
		page,
	}) => {
		const rows = (from: number, to: number) =>
			Array.from(
				{ length: to - from },
				(_, i) => `| RNA-${from + i}x | ${i % 7} |`,
			).join("\n");
		await opens(
			page,
			`| A | B |\n| --- | --- |\n${rows(0, 300)}\n\nBehind it.\n\nThe very end.`,
		);
		await goesTo(page, "tr", "RNA-150x");
		for (const n of [1000, 1005]) {
			await writes(page, "\n\nBehind it.", `\n${rows(n, n + 5)}\n\nBehind it.`);
			await expect(view(page).getByText(`RNA-${n + 4}x`)).toBeAttached();
			expect(Math.abs(await downOf(page, "tr", "RNA-150x"))).toBeLessThan(2);
		}
	});
	test("a list as text, and as a page again", async ({ page }) => {
		await opens(
			page,
			`${Array.from({ length: 400 }, (_, i) => `- item ${i}x`).join("\n")}\n\nThe very end.`,
		);
		await goesTo(page, "li", "item 200x");
		await button(page, "Show as text").click();
		await expect(
			page.locator("[data-slot=text]").getByText("item 200x"),
		).toBeInViewport();
		await button(page, "Show as a page").click();
		await expect(view(page).getByText("item 200x")).toBeInViewport();
	});
	test("for who turns the wheel after they have found something", async ({
		page,
	}) => {
		await opens(page, undefined, "=long");
		await page.keyboard.press("ControlOrMeta+f");
		await field(page).fill("RNA-040");
		await expect(view(page).getByText("RNA-040").first()).toBeInViewport();
		await view(page).hover();
		await page.mouse.wheel(0, 400);
		const top = () => view(page).evaluate((view) => view.scrollTop);
		// Until it has come to rest.
		let was = Number.NaN;
		await expect(async () => {
			const before = was;
			was = await top();
			expect(was).toBe(before);
		}).toPass();
		expect(was).toBeGreaterThan(1000);
		await field(page).press("Escape");
		// Only once nothing is looked for any more would it go back.
		await expect
			.poll(() =>
				page.evaluate(() => CSS.highlights.get("document-on")?.size ?? 0),
			)
			.toBe(0);
		expect(await top()).toBe(was);
	});
	test("for who reads on with the keys after they have found something", async ({
		page,
	}) => {
		await opens(page, undefined, "=long");
		await field(page).fill("Week 20");
		await expect(field(page).locator("..")).toContainText("1/2");
		await page.keyboard.press("ArrowDown");
		const top = () => view(page).evaluate((at) => at.scrollTop);
		const was = await top();
		await page.keyboard.press("PageDown");
		await expect.poll(top).toBeGreaterThan(was + 200);
		await page.waitForTimeout(400);
		const on = await top();
		await page.keyboard.press("Escape");
		await expect(field(page)).toHaveValue("");
		await page.waitForTimeout(300);
		expect(await top()).toBe(on);
		await expect(button(page, "Back to where you were")).toBeVisible();
	});
	test("the way back of a long document that changed at both ends", async ({
		page,
	}) => {
		await opens(
			page,
			`# Notes\n\n${Array.from({ length: 300 }, (_, i) => `## Week ${i + 1}\n\nRNA-${i + 1}x was measured.`).join("\n\n")}\n\nSee [week 5](#week-5).\n\nThe very end.`,
		);
		await view(page).evaluate((at) => {
			at.scrollTop = at.scrollHeight;
		});
		const was = await downOf(page, "p", "RNA-299x");
		await button(page, "week 5").click();
		await page.evaluate(() =>
			window.documentDev?.("# Notes", "# Notes of a year"),
		);
		await writes(page, "See [week 5]", "New.\n\nSee [week 5]");
		await expect(view(page).getByText("New.", { exact: true })).toBeAttached();
		await button(page, "Back to where you were").click();
		expect(Math.abs((await downOf(page, "p", "RNA-299x")) - was)).toBeLessThan(
			3,
		);
	});
});

test.describe("nobody has other words marked than they have marked", () => {
	test("where all of it is", async ({ page }) => {
		await opens(page, "# A\n\nFirst.\n\nSecond.\n\nThe very end.");
		await view(page).focus();
		await page.keyboard.press("ControlOrMeta+a");
		await writes(page, "First.", "New.\n\nFirst.");
		await expect(view(page).getByText("New.")).toBeAttached();
		expect(await marked(page)).toBe("");
	});
	test("where it begins outside of the document", async ({ page }) => {
		await opens(
			page,
			"# A\n\nFirst words.\n\nThe very end.",
			"=report&file=changed",
		);
		await page.evaluate(() => {
			const inside = (at: Element | undefined) =>
				document
					.createTreeWalker(at as Element, NodeFilter.SHOW_TEXT)
					.nextNode() as Text;
			const all = [...document.querySelectorAll("p")];
			const from = inside(
				all.find((one) => one.textContent?.includes("has changed since")),
			);
			const to = inside(all.find((one) => one.textContent === "First words."));
			getSelection()?.setBaseAndExtent(from, 4, to, 5);
		});
		expect(await marked(page)).toMatch(/First$/);
		await writes(page, "# A\n\n", "# A\n\nOther.\n\n");
		await expect(view(page).getByText("Other.")).toBeAttached();
		expect(["", "First"]).toContain((await marked(page)).slice(-5));
	});
	test("behind a picture that is not there", async ({ page }) => {
		await opens(
			page,
			"# A\n\nIn ![the loss](figures/none.png) one sees alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron.\n\nThe very end.",
			"=pictures",
		);
		await expect(view(page)).toContainText("There is no such file");
		await view(page)
			.getByText("one sees alpha")
			.evaluate((at) => {
				const walks = document.createTreeWalker(at, NodeFilter.SHOW_TEXT);
				while (walks.nextNode()) {
					const text = walks.currentNode as Text;
					const from = text.data.indexOf("gamma delta");
					if (from >= 0)
						getSelection()?.setBaseAndExtent(text, from, text, from + 11);
				}
			});
		expect(await marked(page)).toBe("gamma delta");
		await writes(page, "# A\n\n", "# A\n\nNew.\n\n");
		await expect(view(page).getByText("New.")).toBeAttached();
		expect(["", "gamma delta"]).toContain(await marked(page));
	});
	test("and the same words elsewhere are others", async ({ page }) => {
		await opens(page, undefined, "=long");
		await goesTo(page, "h3", "Week 60");
		const where = () =>
			page.evaluate(() => {
				let at =
					getSelection()?.anchorNode?.parentElement?.closest(
						"ul",
					)?.previousElementSibling;
				while (at && at.tagName !== "H3") at = at.previousElementSibling;
				return [String(getSelection()), at?.textContent];
			});
		await view(page).evaluate((view) => {
			const [one] = [...view.querySelectorAll("h3")].filter(
				(at) => at.textContent === "Week 60",
			);
			const item =
				one.nextElementSibling?.nextElementSibling?.querySelectorAll("li")[1];
			const text = document
				.createTreeWalker(item as Element, NodeFilter.SHOW_TEXT)
				.nextNode() as Text;
			getSelection()?.setBaseAndExtent(text, 0, text, text.length);
		});
		expect(await where()).toEqual(["as planned", "Week 60"]);
		await writes(
			page,
			"## Week 2\n",
			"## Week 1b\n\nWords.\n\n- a\n- b\n\n## Week 2\n",
		);
		await expect(view(page).getByText("Week 1b")).toBeAttached();
		expect(await where()).toEqual(["as planned", "Week 60"]);
	});
});

test.describe("what is found", () => {
	const on = (page: Page) =>
		page.evaluate(() =>
			[...(CSS.highlights.get("document-on") ?? [])].map(String),
		);
	const finds = async (page: Page, words: string) => {
		await field(page).fill(words);
		await page.waitForTimeout(250);
		return on(page);
	};
	test("is no number over the end of a line, and none that is raised", async ({
		page,
	}) => {
		await opens(
			page,
			"| a | b |\n| --- | --- |\n| 12<br>34 | 10<sup>6</sup> |\n| 1,402[^1] | 10⁻³ |\n\nOne  \ntwo, MgCl₂ and cm². İt has RNA-077.\n\n[^1]: A note.\n\nThe very end.",
		);
		for (const words of ["1234", "106", "1402 1"])
			expect(await finds(page, words), words).toEqual([]);
		expect(await finds(page, "10^6")).toEqual(["106"]);
		expect(await finds(page, "10^-3")).toEqual(["10⁻³"]);
		expect(await finds(page, "1402")).toEqual(["1,402"]);
		expect(await finds(page, "one two")).toHaveLength(1);
		expect(await finds(page, "mgcl2")).toEqual(["MgCl₂"]);
		expect(await finds(page, "cm2")).toEqual(["cm²"]);
		expect(await finds(page, "rna077")).toEqual(["RNA-077"]);
	});
	test("is still marked when the lines of the code are wrapped", async ({
		page,
	}) => {
		await opens(page, undefined, "=report");
		expect(await finds(page, "seed")).toEqual(["seed"]);
		await button(page, "Wrap lines").click();
		await expect.poll(() => on(page)).toEqual(["seed"]);
		await field(page).press("Enter");
		await expect(
			view(page).locator("pre", { hasText: "--seed" }),
		).toBeInViewport();
	});
	test("is still marked when the picture over it comes", async ({ page }) => {
		await opens(page, undefined, "=pictures&file=slow");
		expect(await finds(page, "once more")).toEqual(["once more"]);
		await expect(view(page).locator("img").last()).toBeInViewport();
		await page.waitForTimeout(300);
		expect(await on(page)).toEqual(["once more"]);
	});
});

test.describe("what is copied", () => {
	test("is no other number after a third press, or from over the edge", async ({
		page,
	}) => {
		await opens(
			page,
			"The very end.\n\nIt holds 2 × 10<sup>6</sup> reads.",
			"=report&file=changed",
		);
		await view(page).getByText("It holds").click({ clickCount: 3 });
		await copies(page);
		expect(await clipboard(page, "text/plain")).toBe("It holds 2 × 10⁶ reads.");
		await page.evaluate(() => {
			const all = [...document.querySelectorAll("p")];
			const from = all.find((one) =>
				one.textContent?.includes("has changed since"),
			);
			const to = all.find((one) => one.textContent?.includes("It holds"));
			if (from && to)
				getSelection()?.setBaseAndExtent(from, 0, to, to.childNodes.length);
		});
		await copies(page);
		expect(await clipboard(page, "text/plain")).toMatch(
			/^The file has changed[\s\S]*2 × 10⁶ reads\.$/,
		);
	});
	test("is a list with its signs also where it was dragged beyond the end", async ({
		page,
	}) => {
		await opens(page, "The very end.\n\n1. Fold\n2. Cool");
		await view(page).evaluate((view) => {
			const first = view.querySelector("li p, li")?.firstChild;
			if (first)
				getSelection()?.setBaseAndExtent(
					first,
					0,
					view,
					view.childNodes.length,
				);
		});
		await copies(page);
		expect(await clipboard(page, "text/plain")).toBe("1. Fold\n2. Cool");
	});
	test("of a table has its numbers, and nothing to be worked out", async ({
		page,
	}) => {
		await opens(
			page,
			'| A | B | C |\n| --- | --- | --- |\n| a | −0.52[^1] | −10<sup>6</sup> |\n| b | 10<sup>6</sup> | x<br>=HYPERLINK("a") |\n| =2+2 | <br>=1+1 | −1.5 |\n\n[^1]: A note.\n\nThe very end.',
		);
		await view(page).evaluate((view) => {
			const cells = [...view.querySelectorAll("td")];
			getSelection()?.setBaseAndExtent(
				cells[0],
				0,
				cells[8],
				cells[8].childNodes.length,
			);
		});
		await copies(page);
		const html = (await clipboard(page, "text/html")).replace(
			/ style="([^"]*)"/g,
			(_, style) => (style.includes("mso-number-format") ? " words" : ""),
		);
		expect(html).toBe(
			`<table><tbody><tr><td>a</td><td words>−0.52<sup>1</sup></td><td words>−10<sup>6</sup></td></tr><tr><td>b</td><td words>10<sup>6</sup></td><td>x<br>'=HYPERLINK("a")</td></tr><tr><td words>'=2+2</td><td words><br>'=1+1</td><td>-1.5</td></tr></tbody></table>`,
		);
	});
	test("of one column keeps the place of an empty cell", async ({ page }) => {
		await opens(page, "| A |\n| --- |\n| 1 |\n|  |\n| 3 |\n\nThe very end.");
		await view(page).evaluate((view) => {
			const cells = [...view.querySelectorAll("td")];
			getSelection()?.setBaseAndExtent(cells[0], 0, cells[2], 1);
		});
		await copies(page);
		expect(await clipboard(page, "text/plain")).toBe("1\n\n3");
	});
	test("takes no longer than it is long", async ({ page }) => {
		test.slow();
		const takes = async (items: number) => {
			await opens(
				page,
				`${Array.from({ length: items }, (_, i) => `- item ${i} as planned`).join("\n")}\n\nThe very end.`,
			);
			await view(page).focus();
			await page.keyboard.press("ControlOrMeta+a");
			return page.evaluate(() => {
				const all = Array.from({ length: 3 }, () => {
					const began = performance.now();
					document.execCommand("copy");
					return performance.now() - began;
				});
				return Math.min(...all);
			});
		};
		// How quick a machine is says nothing: of three times as many it takes three times as long, and not nine times.
		const few = await takes(3330);
		expect(await takes(9990)).toBeLessThan(5.5 * few + 20);
	});
});

test.describe("what is new", () => {
	test("is gone to from the nearest on, whichever came first", async ({
		page,
	}) => {
		await opens(page, undefined, "=long");
		await goesTo(page, "h3", "Week 60");
		for (const n of ["004", "002"]) {
			await writes(page, `RNA-${n} was measured`, `RNA-${n} was lost`);
			await expect(view(page).getByText(`RNA-${n} was lost`)).toBeAttached();
		}
		await button(page, "Changed above").click();
		await expect(view(page).getByText("RNA-004 was lost")).toBeInViewport();
	});
	test("is gone to downwards from the nearest on too", async ({ page }) => {
		await opens(page, undefined, "=long");
		for (const n of ["050", "054"])
			await writes(page, `RNA-${n} was measured`, `RNA-${n} was lost`);
		await expect(view(page).getByText("RNA-054 was lost")).toBeAttached();
		await expect(view(page).getByText("RNA-050 was lost")).toBeAttached();
		await button(page, "Changed below").click();
		await expect(view(page).getByText("RNA-050 was lost")).toBeInViewport();
	});
	test("stays new while it is out of sight", async ({ page }) => {
		const news = () =>
			page.evaluate(() =>
				[...(CSS.highlights.get("document-new") ?? [])].map(String),
			);
		await page.clock.install();
		await opens(page, undefined, "=long");
		await writes(page, "RNA-002 was measured", "RNA-002 was lost");
		await expect.poll(news).toEqual(["lost"]);
		await goesTo(page, "h3", "Week 60");
		await page.clock.runFor(1500);
		// Somebody passes by it, and is away for a long time.
		await goesTo(page, "p", "RNA-002 was lost", 100);
		await page.clock.runFor(1000);
		await goesTo(page, "h3", "Week 60");
		await page.clock.runFor(20_000);
		await goesTo(page, "p", "RNA-002 was lost", 100);
		await page.clock.runFor(1000);
		expect(await news()).toEqual(["lost"]);
	});
	test("is not in sight while a picture lies over it", async ({ page }) => {
		const news = () =>
			page.evaluate(() =>
				[...(CSS.highlights.get("document-new") ?? [])].map(String),
			);
		await page.clock.install();
		await opens(
			page,
			"One RNA.\n\n![a b](figures/small.png)\n\nOne.\n\nTwo.\n\nThree.\n\nThe very end.",
			"=pictures",
		);
		await view(page).getByRole("button", { name: "Picture" }).click();
		await expect(page.locator("[data-slot=document-large]")).toBeVisible();
		await writes(page, "One RNA.", "One DNA.");
		await expect.poll(news).toEqual(["DNA."]);
		await page.clock.runFor(8000);
		expect(await news()).toEqual(["DNA."]);
		await page.keyboard.press("Escape");
		await expect(async () => {
			await page.clock.runFor(4000);
			expect(await news()).toEqual([]);
		}).toPass();
	});
	test("is still marked when the lines of the code are wrapped", async ({
		page,
	}) => {
		const news = () =>
			page.evaluate(() =>
				[...(CSS.highlights.get("document-new") ?? [])].map(String),
			);
		await opens(page, undefined, "=report");
		const code = view(page).locator("pre", { hasText: "--seed" });
		await writes(page, "--seed", "--sown");
		// Out of sight it stays new, however slow a machine is.
		await expect.poll(news).toEqual(["--sown"]);
		await expect(code).toHaveCount(0);
		await button(page, "Wrap lines").evaluate((at: HTMLElement) => at.click());
		await expect(button(page, "Wrap lines")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await expect.poll(news).toEqual(["--sown"]);
	});
});

test.describe("a file that is a page, a text, and a page again", () => {
	const LONG = "A long line of words.\n".repeat(20_000);
	test("is as new on the page as it was in the text", async ({ page }) => {
		await opens(page, "Older words.\n\nThe very end.");
		await button(page, "Show as text").click();
		await expect(page.locator("[data-slot=text]")).toBeVisible();
		await writes(page, "Older", "Newer");
		await expect(page.locator("[data-slot=text]")).toContainText(
			"Newer words",
			{ timeout: 15_000 },
		);
		await button(page, "Show as a page").click();
		await expect(view(page)).toBeVisible();
		expect(await view(page).textContent()).toContain("Newer words");
	});
	test("is read whole only when it is another one", async ({ page }) => {
		await opens(page, "Words.\n\nThe very end.");
		const whole = () =>
			page.evaluate(
				() =>
					window.documentAsked?.filter(({ limit = 2 }) => limit > 1).length ??
					0,
			);
		const all = () => page.evaluate(() => window.documentAsked?.length ?? 0);
		const [was, before] = [await whole(), await all()];
		await page.evaluate(() => window.dispatchEvent(new Event("focus")));
		await expect.poll(all).toBeGreaterThan(before);
		await writes(page, "Words", "Other words");
		await expect(view(page)).toContainText("Other words");
		expect(await whole()).toBe(was + 1);
	});
	test("takes the keys from nobody, and loses them for nobody", async ({
		page,
	}) => {
		await opens(page, "Words.\n\nThe very end.");
		await page.evaluate(() => {
			const message = document.createElement("input");
			message.id = "message";
			document.body.append(message);
		});
		await view(page).focus();
		await writes(page, "", LONG);
		const text = page.locator("[data-slot=text]");
		await expect(text).toBeFocused();
		await page.locator("#message").focus();
		await writes(page, "", "Short.\n\nThe very end.");
		await expect(view(page)).toContainText("Short.");
		await expect(page.locator("#message")).toBeFocused();
		await writes(page, "", LONG);
		await expect(text).toBeVisible();
		await text.focus();
		await writes(page, "", "Shorter.\n\nThe very end.");
		await expect(view(page)).toContainText("Shorter.");
		await expect(view(page)).toBeFocused();
	});
});

test("the pictures of a document that is closed are let go", async ({
	page,
}) => {
	await page.addInitScript(() => {
		const held = new Set<string>();
		Object.assign(window, { held });
		const [makes, lets] = [URL.createObjectURL, URL.revokeObjectURL];
		URL.createObjectURL = (of) => {
			const address = makes.call(URL, of);
			held.add(address);
			return address;
		};
		URL.revokeObjectURL = (address) => {
			held.delete(address);
			lets.call(URL, address);
		};
	});
	await opens(page, undefined, "=pictures");
	const held = () =>
		page.evaluate(() => (window as unknown as { held: Set<string> }).held.size);
	await expect.poll(held).toBeGreaterThan(0);
	await page.evaluate(() => window.documentCloses?.());
	await expect(view(page)).toHaveCount(0);
	await expect.poll(held).toBe(0);
});

test("a picture that comes after the document was closed is let go", async ({
	page,
}) => {
	await page.goto(`${MODULES}/?document`);
	const held = await page.evaluate(async () => {
		const { picturesOf } = await import(
			"/src/viewers/document/pictures.tsx" as string
		);
		const { base64, FIGURES } = await import(
			"/src/viewers/figure/dev/made.ts" as string
		);
		const held = new Set<string>();
		const [makes, lets] = [URL.createObjectURL, URL.revokeObjectURL];
		URL.createObjectURL = (of) => {
			const address = makes.call(URL, of);
			held.add(address);
			return address;
		};
		URL.revokeObjectURL = (address) => {
			held.delete(address);
			lets.call(URL, address);
		};
		const { blob, ...sides } = await FIGURES.small();
		const answer = {
			...sides,
			media_type: blob.type,
			data: await base64(blob),
		};
		const all = picturesOf(async () => answer);
		const closes = all.opens?.() ?? all.lets;
		const reading = all.reads("a.png");
		closes();
		await reading;
		return held.size;
	});
	expect(held).toBe(0);
});
