// Dates and times as the window writes them (`src/workspace/agent/dates.ts`): each form has one formatter, which is to write what
// `toLocaleDateString` and `toLocaleTimeString` write.
import { expect, test } from "@playwright/test";
import { written } from "../src/workspace/agent/dates";
import { sinceThen } from "../src/workspace/agent/sessionRows";
import { clock } from "../src/workspace/agent/shown";

/** The zone of the computer that runs this. The tests change it, and put it back. */
const zone = process.env.TZ;
test.afterEach(() => {
	if (zone === undefined) delete process.env.TZ;
	else process.env.TZ = zone;
});

const FORMS = [
	["time", "toLocaleTimeString", { hour: "2-digit", minute: "2-digit" }],
	["day", "toLocaleDateString", { day: "numeric", month: "short" }],
	[
		"dayOfYear",
		"toLocaleDateString",
		{ day: "numeric", month: "short", year: "numeric" },
	],
	[
		"dayInFull",
		"toLocaleDateString",
		{ day: "numeric", month: "long", year: "numeric" },
	],
] as const;

const DATES = [
	"1999-12-31T23:59:59.999Z",
	"2024-02-29T12:00:00Z",
	"2025-09-01T00:00:00Z",
	"2026-01-01T00:00:00Z",
	"2026-03-29T01:30:00Z",
	"2026-07-04T07:05:00+02:00",
	"2026-10-25T00:59:00Z",
	"2026-12-24T18:30:00.000001+00:00",
];

test("the words are the ones of `toLocaleDateString` and `toLocaleTimeString`", () => {
	// With summer time and without it, and half an hour and a quarter from a full one.
	for (const one of [
		"UTC",
		"Europe/London",
		"America/St_Johns",
		"Asia/Kathmandu",
	]) {
		process.env.TZ = one;
		for (const [form, as, options] of FORMS)
			for (const at of DATES)
				expect(written(form, at), `${form} of ${at} in ${one}`).toBe(
					new Date(at)[as]("en-GB", options),
				);
	}
	process.env.TZ = "UTC";
	const at = "2026-07-04T07:05:00Z";
	expect(FORMS.map(([form]) => written(form, at))).toEqual([
		"07:05",
		"4 Jul",
		"4 Jul 2026",
		"4 July 2026",
	]);
	expect(clock(at)).toBe("07:05");
});

test("a date that cannot be read is said to be that, and nothing is thrown", () => {
	for (const [form] of FORMS)
		for (const at of ["", "soon", Number.NaN])
			expect(written(form, at)).toBe("Invalid Date");
	expect(clock("soon")).toBe("Invalid Date");
	expect(sinceThen(Number.NaN, Date.now())).toBe("Invalid Date");
});

test("no formatter is made for a date, and the words are right after a journey", () => {
	const Real = Intl.DateTimeFormat;
	let made = 0;
	Intl.DateTimeFormat = new Proxy(Real, {
		construct: (target, of) => {
			made++;
			return Reflect.construct(target, of);
		},
	});
	const inZone = (name: string, at: string) => {
		process.env.TZ = name;
		return clock(at);
	};
	try {
		const winter = "2026-12-27T12:00:00Z";
		expect(inZone("Asia/Tokyo", winter)).toBe("21:00");
		expect(inZone("America/New_York", winter)).toBe("07:00");
		// Two that agree in winter and not in summer, and two that agree in both and not in the month of Ramadan.
		const summer = "2026-07-04T12:00:00Z";
		expect(inZone("UTC", winter)).toBe("12:00");
		expect(inZone("Europe/London", winter)).toBe("12:00");
		expect(inZone("Europe/London", summer)).toBe("13:00");
		expect(inZone("UTC", summer)).toBe("12:00");
		const march = "2026-03-01T12:00:00Z";
		expect(inZone("Africa/Casablanca", summer)).toBe("13:00");
		expect(inZone("Africa/Algiers", march)).toBe("13:00");
		expect(inZone("Africa/Casablanca", march)).toBe("12:00");
		expect(made).toBe(0);
	} finally {
		Intl.DateTimeFormat = Real;
	}
});
