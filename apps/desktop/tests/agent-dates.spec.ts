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

test("a form has one formatter, until the computer is in another time zone", () => {
	const at = "2026-12-27T12:00:00Z";
	// Nothing of another test is left: no other has this zone.
	process.env.TZ = "Pacific/Chatham";
	clock(at);
	const Real = Intl.DateTimeFormat;
	let made = 0;
	Intl.DateTimeFormat = new Proxy(Real, {
		construct: (target, of) => {
			made++;
			return Reflect.construct(target, of);
		},
	});
	try {
		process.env.TZ = "Asia/Tokyo";
		expect([clock(at), clock(at), clock(at), made]).toEqual([
			"21:00",
			"21:00",
			"21:00",
			1,
		]);
		// As a laptop finds it after a journey.
		process.env.TZ = "America/New_York";
		expect([clock(at), clock(at), made]).toEqual(["07:00", "07:00", 2]);
		// Also where the two agree today and not in summer.
		process.env.TZ = "UTC";
		expect(clock(at)).toBe("12:00");
		process.env.TZ = "Europe/London";
		expect(clock("2026-07-04T12:00:00Z")).toBe("13:00");
		expect(made).toBe(4);
	} finally {
		Intl.DateTimeFormat = Real;
	}
});
