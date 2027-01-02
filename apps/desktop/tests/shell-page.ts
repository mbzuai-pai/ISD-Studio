// What the workspace shell's tests share: the development-only frame at /?shell (it is not in the production build, so these
// tests run against the bundle of such pages that playwright.config.ts serves), and the five windows of
// docs/design/design-system.md, section 4.
import {
	expect,
	type Locator,
	type Page,
	type Route,
	test,
} from "@playwright/test";
import { DEV, MODULES } from "./components-page";

export { DEV };

/** The modules that a test has changed, each with whether its page has asked for it. */
const changed = new WeakMap<Page, Map<string, boolean>>();
/**
 * Another module in place of one of the application's, before the page is opened: only the development server sends each by itself, so
 * `openShell` opens it there, and fails where the page never asked for it.
 */
export const routeModule = (
	page: Page,
	path: string,
	handler: (route: Route) => Promise<void>,
) => {
	const asked = changed.get(page) ?? new Map<string, boolean>();
	changed.set(page, asked.set(path, false));
	return Promise.all([
		// A bundle has no module of its own: a page opened there would run unchanged and say nothing, so it is not let open.
		page.route(`${DEV}/**`, (route) => route.abort("blockedbyclient")),
		page.route(`**/${path}*`, (route) => {
			asked.set(path, true);
			return handler(route);
		}),
	]);
};

export type Hosted = "sidebar" | "inspector" | "dock" | "agent";

/** The five windows of section 4's table, with the canvas width and the layout it names. */
export const FIVE_WINDOWS = [
	{ width: 1360, height: 860, band: "wide", canvas: 696 },
	{ width: 1280, height: 800, band: "wide", canvas: 616 },
	{ width: 960, height: 1080, band: "medium", canvas: 560 },
	{ width: 900, height: 640, band: "medium", canvas: 500 },
	{ width: 720, height: 900, band: "narrow", canvas: 720 },
] as const;

export const THEMES = ["dark", "light"] as const;
/** The kinds of request that are no command to start, each with the heading of its card. */
export const KINDS = {
	files: "asks to change 2 files",
	folder: "asks to change a file and for a whole folder",
	rerun: "asks to run a command again",
	part: "asks to run a part of a command",
	input: "asks to type into a running command",
	address: "asks to reach an address",
	permissions: "asks for wider limits",
	tool: "asks to use a tool",
	question: "asks a question",
	several: "asks 2 questions",
	secret: "for the server with your reads?",
	choice: "Which one should I keep?",
	other: "asks for something that Studio does not know",
};

export type OpenOptions = {
	width: number;
	height: number;
	theme?: (typeof THEMES)[number];
	project?: string;
	/** The regions that have a view; all of them when left out. */
	hosted?: Hosted[];
	/** What the agent is doing; it waits for the person when left out. */
	agent?: "needs-you" | "working" | "finished" | "failed" | "stopped" | "idle";
	/** What waits while the agent waits for the person: two requests at once, a question behind a command, a long one, one that hides what it does, or one with the sign of a hidden part: Studio's, the agent's own, or not known whose. Or one of another kind than a command to start. */
	requests?:
		| 2
		| "then-question"
		| "long"
		| "hiding"
		| "hiding-folder"
		| "four-choices"
		| "key"
		| "own-sign"
		| "maybe-key"
		| keyof typeof KINDS;
	/** How many sessions the project has started; two when left out. */
	sessions?: 1;
	/** How many jobs run; two when left out. */
	jobs?: number;
	/** A session uses No limits. */
	limits?: "none";
	/** The runtime does not react to Stop: the turn ends ten seconds after it. No option changes what is there before that. */
	stop?: "slow";
	/**
	 * What became of an answer or of a message. The first two need a session that waits, what may have been sent one that has
	 * finished, and the others one that failed. "unrecorded" changes nothing that is there before the first answer.
	 */
	became?:
		| "not-given"
		| "unrecorded"
		| "unknown"
		| "maybe-sent"
		| "altered"
		| "altered-maybe-sent"
		| "unchecked"
		| "unchecked-maybe-sent";
	/** At the end it says what it found at length, with every kind of Markdown. While it works it is writing that. */
	says?: "report" | "links" | "cites" | "steps" | "signs";
	/** The service has stopped: the line under the title row says so. */
	notice?: "service";
	/**
	 * A pretended service feeds the agent panel, and its runtime does this with a message while a turn runs. "sessions": it has all
	 * the sessions of the project, `has` of them at the start, and `offers` this to start one with.
	 */
	service?: "steer" | "queue" | "none" | "sessions";
	has?: 1 | 2 | 3;
	offers?:
		| "api-key"
		| "signed-out"
		| "not-installed"
		| "other-version"
		| "asks-first"
		| "slow"
		| "unreachable";
	/** What "@" finds comes after a second, or not at all. No option changes what is there before "@". */
	refers?: "ready" | "slow" | "broken";
	/** The window has no buttons over the title row, as on Windows and Linux. */
	buttons?: "none";
	/** What the canvas holds: a viewer (the default) or Start, which has no viewer and so no inspector. */
	holds?: "start";
	/** A value to put in the layout's storage before the page loads, by project key. */
	stored?: Record<string, unknown>;
};

export const layoutKey = (project: string) => `isd.layout.v2:${project}`;

/** Open the frame at a window size and wait until it has drawn. */
export async function openShell(page: Page, options: OpenOptions) {
	const {
		width,
		height,
		theme = "dark",
		project,
		hosted,
		stored,
		agent,
		requests,
		sessions,
		jobs,
		limits,
		stop,
		became,
		says,
		notice,
		service,
		has,
		offers,
		refers,
		buttons,
		holds,
	} = options;
	await page.setViewportSize({ width, height });
	if (stored) {
		await page.addInitScript((entries) => {
			for (const [key, value] of Object.entries(entries))
				localStorage.setItem(
					key,
					typeof value === "string" ? value : JSON.stringify(value),
				);
		}, stored);
	}
	const query = new URLSearchParams({ shell: "", theme });
	if (project) query.set("project", project);
	if (hosted) query.set("hosted", hosted.join(","));
	if (agent) query.set("agent", agent);
	if (requests) query.set("requests", String(requests));
	if (sessions) query.set("sessions", String(sessions));
	if (jobs !== undefined) query.set("jobs", String(jobs));
	if (limits) query.set("limits", limits);
	if (stop) query.set("stop", stop);
	if (became) query.set("became", became);
	if (says) query.set("says", says);
	if (notice) query.set("notice", notice);
	if (service) query.set("service", service);
	if (has) query.set("has", String(has));
	if (offers) query.set("offers", offers);
	if (refers) query.set("refers", refers);
	if (buttons) query.set("buttons", buttons);
	if (holds) query.set("canvas", holds);
	const at = changed.has(page) ? MODULES : "";
	await page.goto(`${at}/?${query.toString().replace("shell=", "shell")}`);
	await expect(page.locator("[data-shell]")).toBeVisible({ timeout: 30_000 });
	for (const [path, isAsked] of changed.get(page) ?? [])
		expect(isAsked, `the page asked for ${path}`).toBe(true);
	// The canvas, or the agent panel where a layout from before shows that one below 868 px.
	await expect(
		page
			.locator('[data-region="canvas"], [data-region="agent"]')
			.filter({ visible: true })
			.first(),
	).toBeVisible();
	await expectOptionsTookEffect(page, options);
	// The font changes how wide the words are, and the tray measures itself again a frame later: a size that is read before that
	// is not the page's own.
	await page.evaluate(async () => {
		await document.fonts.ready;
		for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
	});
}

/**
 * Every option a test asks for has changed the page. The page ignores a query it does not read, so a test could pass an option
 * that did nothing and go on testing the default: `agent=left` was never read, and the frame test "with the agent panel on the
 * left" ran the right-hand layout a second time. A test can no longer open the page with an option that did nothing.
 */
async function expectOptionsTookEffect(page: Page, options: OpenOptions) {
	const { theme = "dark", project, hosted, holds, stored } = options;
	const { limits, notice, buttons, agent, requests, sessions, jobs } = options;
	await expect(page.locator("html"), "the theme option").toHaveAttribute(
		"data-theme",
		theme,
	);
	if (project)
		await expect(
			page.locator('[data-region="sidebar"]'),
			"the project option",
		).toContainText(`Stand-in ${project}`);
	if (hosted)
		for (const name of ["sidebar", "dock", "agent"] as const)
			await expect(
				page.locator(`[data-region="${name}"]`),
				`the hosted option: ${name}`,
			).toHaveCount(hosted.includes(name) ? 1 : 0);
	if (options.service)
		await expect(
			// Below 868 px the canvas shows, with the strip.
			options.width < 868
				? page.locator("[data-slot=composer-one-row]")
				: page.locator("[data-slot=empty-conversation]"),
			"the service option",
		).toBeVisible();
	if (hosted && !hosted.includes("inspector"))
		await expect(
			page.locator('[data-region="inspector"]'),
			"the hosted option: inspector",
		).toHaveCount(0);
	if (agent)
		await expect(
			page.locator("[data-agent]"),
			"the agent option",
		).toHaveAttribute("data-agent", agent);
	if (requests)
		await expect(
			page.locator("[data-slot=request-card]").getByText(
				{
					2: "Request 1 of 2",
					"then-question": "Request 1 of 2",
					long: "python - <<",
					hiding: "convert.py",
					"hiding-folder": "for a whole folder",
					"four-choices": "How should I go on?",
					key: "curl -H",
					"own-sign": "sort <secret>",
					"maybe-key": "curl -H",
					...KINDS,
				}[requests],
			),
			"the requests option",
		).toHaveCount(1);
	if (sessions)
		await expect(
			page.locator("[data-shell]").getByText("Agent 1"),
			"the sessions option",
		).toHaveCount(0);
	const { became } = options;
	if (became && became !== "unrecorded")
		await expect(
			page.locator(
				became === "not-given"
					? '[data-slot="request-card"]:has-text("did not reach the agent")'
					: became === "unknown"
						? '[data-slot="answer-note"]'
						: became === "maybe-sent"
							? '[data-slot="composer-lines"]'
							: '[data-slot="message-from-record"]',
			),
			"the became option",
		).toHaveCount(1);
	if (jobs !== undefined)
		await expect(
			page.locator('[data-slot="running-jobs"]'),
			"the jobs option",
		).toHaveCount(jobs > 0 ? 1 : 0);
	await expect(
		page.locator('[data-slot="no-limits"]'),
		"the limits option",
	).toHaveCount(limits ? 1 : 0);
	await expect(
		page.locator('[data-slot="shell-notice"] p'),
		"the notice option",
	).toHaveCount(notice ? 1 : 0);
	await expect(
		page.locator("[data-stand-in-buttons]"),
		"the buttons option",
	).toHaveCount(buttons ? 0 : 1);
	if (holds === "start") {
		await expect(
			page.getByText("Stand-in Start"),
			"the canvas option",
		).toBeVisible();
		await expect(page.locator("[data-viewer-body]")).toHaveCount(0);
	}
	if (stored)
		for (const key of Object.keys(stored))
			expect(
				await page.evaluate((k) => localStorage.getItem(k), key),
				`the stored option: ${key}`,
			).not.toBeNull();
}

export type RegionName =
	| "titlerow"
	| "sidebar"
	| "canvas"
	| "inspector"
	| "dock"
	| "agent"
	/** The message to the agent at the canvas's foot, below 868 px. */
	| "strip";

export const region = (page: Page, name: RegionName): Locator =>
	page.locator(`[data-region="${name}"]`);

/** The message to the session, in the agent panel; the strip at the canvas's foot has a field of its own for it. */
/**
 * The pointer goes to a control and presses it, as a person does who means it. An answer under a pointer that has only rested since
 * the request before was answered is not given.
 */
export async function goAndPress(control: Locator) {
	await control.page().mouse.move(8, 8);
	await control.click();
}
export const messageField = (page: Page): Locator =>
	region(page, "agent").getByLabel("Message to Agent 1");

export type Box = { x: number; y: number; width: number; height: number };

/** A region's box, or null when it is not drawn (hidden, or not there). */
export async function box(page: Page, name: RegionName): Promise<Box | null> {
	const el = region(page, name);
	if ((await el.count()) === 0) return null;
	if (!(await el.first().isVisible())) return null;
	return el.first().boundingBox();
}

export async function widthOf(page: Page, name: RegionName) {
	return (await box(page, name))?.width ?? 0;
}
export async function heightOf(page: Page, name: RegionName) {
	return (await box(page, name))?.height ?? 0;
}

/** The toggle of a region: in the title row, and the inspector's in the viewer's bar. */
export const toggle = (
	page: Page,
	name: "sidebar" | "dock" | "inspector" | "agent",
) => page.locator(`[data-toggle="${name}"]`);

/** The project's menu: another project, or something else that the window tells. */
export async function choose(page: Page, entry: string) {
	await page.getByRole("button", { name: /^Project Stand-in/ }).click();
	await page.getByRole("menu").getByText(entry, { exact: true }).click();
	await expect(page.getByRole("menu")).toHaveCount(0);
}

export const divider = (page: Page, name: string) =>
	page.locator(`[data-region-divider="${name}"]`);

/** The scroll state of the window: it never has any. */
export async function windowScrolls(page: Page) {
	return page.evaluate(() => {
		const root = document.documentElement;
		const body = document.body;
		return {
			x: Math.max(
				root.scrollWidth - root.clientWidth,
				body.scrollWidth - root.clientWidth,
			),
			y: Math.max(
				root.scrollHeight - root.clientHeight,
				body.scrollHeight - root.clientHeight,
			),
		};
	});
}

/** The storage under the project's key, parsed; null when nothing is stored. */
export async function storedLayout(page: Page, project = "alpha") {
	return page.evaluate((key) => {
		const raw = localStorage.getItem(key);
		return raw === null ? null : JSON.parse(raw);
	}, layoutKey(project));
}

/** The element that has focus, described so a test can say where focus is. */
export async function focusedIn(page: Page, name: RegionName) {
	return page.evaluate((selector) => {
		const el = document.querySelector(selector);
		return Boolean(
			el && document.activeElement && el.contains(document.activeElement),
		);
	}, `[data-region="${name}"]`);
}

export const MOD = "ControlOrMeta";

/**
 * Act as macOS, or as Windows and Linux, whatever the tests run on, and give the key that is Mod there. In a terminal only the
 * Command combinations are Studio's (docs/design/workspace-interaction.md, section 11), so a test that presses Mod with a key
 * from inside one says which system it means: MOD is the key of the computer the test happens to run on. Before `openShell`.
 */
export async function actAs(page: Page, system: "mac" | "other") {
	await page.addInitScript(
		(platform) =>
			Object.defineProperty(navigator, "platform", { get: () => platform }),
		system === "mac" ? "MacIntel" : "Linux x86_64",
	);
	return system === "mac" ? "Meta" : "Control";
}

/** Wait until what moves has stopped: a sheet slides in, and a box measured while it does is not where it will be. */
export async function settle(page: Page) {
	/** What still moves, and how far it is. */
	const moving = () =>
		document.getAnimations().flatMap((one) => {
			const { effect, playState, currentTime } = one;
			const end = effect?.getComputedTiming().endTime;
			// The dot of a turn that runs never stops.
			if (playState !== "running" || end === Infinity) return [];
			const at = effect instanceof KeyframeEffect ? effect.target : null;
			return `${at?.outerHTML.slice(0, 120)} at ${currentTime} of ${end}, ${at?.isConnected ? "there" : "gone"}`;
		});
	// Asked again and again: on a slow machine the end of one that had gone was once never told, and a test hung on it. Not in every
	// frame: such a machine once drew none for a minute.
	await expect
		.poll(() => page.evaluate(moving), { timeout: 20_000, intervals: [50] })
		.toEqual([]);
}

/** What a scroll or a press has changed is on the screen: the frame it was asked for in, and the one after it. */
export const drawn = (page: Page) =>
	page.evaluate(async () => {
		for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
	});

/** Resize the window and wait for the frame to have drawn the layout for it (a resize event is delivered on the next frame). */
export async function resizeTo(page: Page, width: number, height: number) {
	await page.setViewportSize({ width, height });
	await page.evaluate(
		() =>
			new Promise((done) =>
				requestAnimationFrame(() => requestAnimationFrame(() => done(null))),
			),
	);
}

/** One thing a region holds, measured from the region's own inner edges (inside its hairlines), in CSS px. */
export type Held = {
	what: string;
	/** Above the part of the region that scrolls, in it, or under it. */
	part: "head" | "body" | "foot";
	/** Which line it is in, from the top: what stands beside each other is one line. */
	line: number;
	control: boolean;
	/** A button with a glyph and no words. */
	icon: boolean;
	/** It is seen as a box: it has a fill or an edge of its own. */
	filled: boolean;
	/** Its box. */
	left: number;
	right: number;
	width: number;
	height: number;
	/** What is seen of it: from the region's edges to its first and its last glyph or letter. */
	from: number;
	to: number;
	/** Its middle, from the region's top, and what is under it, to the region's bottom. */
	middle: number;
	under: number;
};
export type RegionGrid = {
	name: string;
	top: number;
	held: Held[];
	/** The cards that float in it: how far each stands from the region's left, right and bottom edges. */
	cards: { left: number; right: number; under: number }[];
	/** The boxes in its text: a message's bubble, an artifact's card, a turn's summary. */
	boxes: { what: string; left: number; right: number }[];
};

/**
 * What each region holds and how far it is from the region's edges, read from what is drawn: controls by their box and by the
 * glyphs and letters in it, words that are in no control by the box they may fill. It knows no class and no variable of the
 * frame, so it cannot agree with a mistake.
 */
export async function gridOf(page: Page): Promise<RegionGrid[]> {
	return page.evaluate(() => {
		const CONTROL =
			'button, input, textarea, select, a[href], [role="tab"], [role="option"]';
		const CARD =
			"[data-slot=composer], [data-slot=composer-one-row] > [data-low], [data-slot=request-card], [data-slot=first-message-notice]";
		const BOX =
			"[data-slot=person-message], [data-slot=artifact-card], [data-slot=turn-summary]";
		// The steps of a group stand under its line, and a live line has its dot in front of its words.
		const NESTED = "[data-slot=activity-row], [data-slot=live-line]";
		const px = (v: string) => Number.parseFloat(v) || 0;
		const seen = (el: Element) => {
			const b = el.getBoundingClientRect();
			return (
				b.width > 0 &&
				b.height > 0 &&
				getComputedStyle(el).visibility !== "hidden" &&
				!el.closest("[inert]")
			);
		};
		// Scrolled out of sight: its middle is outside a part that clips it.
		const clipped = (el: Element) => {
			const b = el.getBoundingClientRect();
			const [x, y] = [(b.left + b.right) / 2, (b.top + b.bottom) / 2];
			for (let up = el.parentElement; up; up = up.parentElement) {
				const s = getComputedStyle(up);
				if (s.overflowY === "visible" && s.overflowX === "visible") continue;
				const c = up.getBoundingClientRect();
				if (y < c.top || y > c.bottom || x < c.left || x > c.right) return true;
			}
			return false;
		};
		/** The first and the last glyph or letter in it. */
		const inside = (el: Element) => {
			const at: { left: number; right: number }[] = [];
			for (const glyph of el.querySelectorAll("svg"))
				if (seen(glyph)) at.push(glyph.getBoundingClientRect());
			const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			for (let n = texts.nextNode(); n; n = texts.nextNode()) {
				const parent = n.parentElement;
				if (!n.textContent?.trim() || !parent || !seen(parent)) continue;
				if (parent.closest(".sr-only")) continue;
				const range = document.createRange();
				range.selectNodeContents(n);
				const [b, c] = [
					range.getBoundingClientRect(),
					parent.getBoundingClientRect(),
				];
				// A name that is cut short ends where its own box ends.
				if (b.width > 0)
					at.push({
						left: Math.max(b.left, c.left),
						right: Math.min(b.right, c.right),
					});
			}
			const b = el.getBoundingClientRect();
			return at.length === 0
				? { left: b.left, right: b.right }
				: {
						left: Math.min(...at.map((a) => a.left)),
						right: Math.max(...at.map((a) => a.right)),
					};
		};
		const clear = (c: string) =>
			c === "transparent" || /[/,] ?0\)$/.test(c.replace(/\s/g, " "));
		const out: RegionGrid[] = [];
		for (const region of document.querySelectorAll<HTMLElement>(
			"[data-region]",
		)) {
			if (!seen(region)) continue;
			const own = (el: Element) => el.closest("[data-region]") === region;
			const b = region.getBoundingClientRect();
			const s = getComputedStyle(region);
			const box = {
				left: b.left + px(s.borderLeftWidth),
				right: b.right - px(s.borderRightWidth),
				top: b.top + px(s.borderTopWidth),
				bottom: b.bottom - px(s.borderBottomWidth),
			};
			const all = [...region.querySelectorAll<HTMLElement>("*")].filter(
				(el) => own(el) && seen(el) && !clipped(el),
			);
			// The part that scrolls is the highest of those that do: a strip of tabs scrolls too.
			const scrolls = all
				.filter((el) => /auto|scroll/.test(getComputedStyle(el).overflowY))
				.map((el) => el.getBoundingClientRect())
				.sort((a, z) => z.height - a.height)[0];
			const held: (Held & { y: [number, number] })[] = [];
			for (const el of all) {
				const control = el.matches(CONTROL);
				if (el.closest(`${CARD}, ${BOX}, ${NESTED}`)) continue;
				if (!control) {
					if (el.closest(CONTROL)) continue;
					const words = [...el.childNodes].some(
						(n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim(),
					);
					if (!words || el.closest("legend, .sr-only, [role=status]")) continue;
				}
				// Words that run on in a paragraph have no box but themselves, and end where the line breaks: the paragraph has one.
				let holds: Element = el;
				while (
					!control &&
					holds.parentElement &&
					getComputedStyle(holds).display === "inline"
				)
					holds = holds.parentElement;
				const r = holds.getBoundingClientRect();
				const style = getComputedStyle(holds);
				const middle = (r.top + r.bottom) / 2;
				const words = inside(el);
				// Words in no control may fill their box: its end is where they would end.
				const text = {
					left: r.left + px(style.paddingLeft),
					right: r.right - px(style.paddingRight),
				};
				held.push({
					what: `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 28)}"`,
					part:
						!scrolls || middle < scrolls.top
							? "head"
							: middle > scrolls.bottom
								? "foot"
								: "body",
					line: 0,
					control,
					icon: control && !el.textContent?.trim() && el.tagName === "BUTTON",
					filled:
						control &&
						(!clear(style.backgroundColor) || px(style.borderLeftWidth) > 0),
					left: (control ? r.left : text.left) - box.left,
					right: box.right - (control ? r.right : text.right),
					width: r.width,
					height: r.height,
					from: (control ? words.left : text.left) - box.left,
					to: box.right - (control ? words.right : text.right),
					middle: middle - box.top,
					under: box.bottom - r.bottom,
					y: [r.top, r.bottom],
				});
			}
			// What stands beside each other is one line: its middle is between the top and the bottom of the line's first.
			held.sort((a, z) => a.middle - z.middle);
			let line = -1;
			let last: [number, number] = [0, 0];
			for (const h of held) {
				const y = h.middle + box.top;
				if (line < 0 || y < last[0] || y > last[1] || h.y[0] >= last[1] - 2) {
					line++;
					last = h.y;
				}
				h.line = line;
			}
			out.push({
				name: region.dataset.region ?? "",
				top: box.top,
				held: held.map(({ y: _, ...h }) => h),
				cards: all
					.filter((el) => el.matches(CARD))
					.map((el) => el.getBoundingClientRect())
					.map((c) => ({
						left: c.left - box.left,
						right: box.right - c.right,
						under: box.bottom - c.bottom,
					})),
				boxes: all
					.filter((el) => el.matches(BOX))
					.map((el) => ({
						what: el.dataset.slot ?? "",
						c: el.getBoundingClientRect(),
					}))
					.map(({ what, c }) => ({
						what,
						left: c.left - box.left,
						right: box.right - c.right,
					})),
			});
		}
		return out;
	});
}

/**
 * For the tests of a whole file: a page that threw something fails them. React takes all of it away then, and a test that looks for
 * nothing would find that.
 */
export function noticesErrors() {
	const thrown: string[] = [];
	test.beforeEach(({ page }) => {
		thrown.length = 0;
		page.on("pageerror", ({ message }) => thrown.push(message));
	});
	test.afterEach(() => expect(thrown).toEqual([]));
}
