// Dates and times as the window writes them. `toLocaleDateString` and `toLocaleTimeString` make a formatter each time they are
// asked, which was most of what a word of the agent cost: here each form has one, made once.

const FORMS = {
	/** "07:12" */
	time: { hour: "2-digit", minute: "2-digit" },
	/** "24 Dec" */
	day: { day: "numeric", month: "short" },
	/** "24 Dec 2025" */
	dayOfYear: { day: "numeric", month: "short", year: "numeric" },
	/** "24 December 2025" */
	dayInFull: { day: "numeric", month: "long", year: "numeric" },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

// A formatter stays in the time zone that it was made in, and a laptop goes on a journey. A day in winter and one in summer tell
// most zones apart, also two that agree today, and asking them costs next to nothing.
const JANUARY = new Date("2026-01-15T12:00Z");
const JULY = new Date("2026-07-15T12:00Z");

let formatters: Partial<Record<keyof typeof FORMS, Intl.DateTimeFormat>> = {};
/** How far from UTC the computer was on those two days when these were made. */
let madeFor = "";

/** A date or a time where the person is. One that cannot be read is said to be that, and nothing is thrown. */
export function written(form: keyof typeof FORMS, at: string | number): string {
	const date = new Date(at);
	if (Number.isNaN(date.getTime())) return "Invalid Date";
	const offsets = `${JANUARY.getTimezoneOffset()} ${JULY.getTimezoneOffset()}`;
	if (offsets !== madeFor) {
		madeFor = offsets;
		formatters = {};
	}
	const formatter =
		formatters[form] ?? new Intl.DateTimeFormat("en-GB", FORMS[form]);
	formatters[form] = formatter;
	return formatter.format(date);
}
