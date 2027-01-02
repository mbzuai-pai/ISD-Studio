// Dates and times as the window writes them. Making a formatter takes many times as long as using it, and the turns of a session
// write many, so each form has one.

const form = (options: Intl.DateTimeFormatOptions) =>
	new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" });
const FORMS = {
	/** "07:05" */
	time: form({ hour: "2-digit", minute: "2-digit" }),
	/** "07:05:31" */
	timeInFull: form({ hour: "2-digit", minute: "2-digit", second: "2-digit" }),
	/** "4 Jul" */
	day: form({ day: "numeric", month: "short" }),
	/** "4 Jul 2026" */
	dayOfYear: form({ day: "numeric", month: "short", year: "numeric" }),
	/** "4 July 2026" */
	dayInFull: form({ day: "numeric", month: "long", year: "numeric" }),
};

/**
 * A date or a time where the person is. One that cannot be read is said to be that, and nothing is thrown.
 *
 * A formatter stays in the time zone that it was made in, and a laptop goes on a journey. So the formatters are in UTC, and what
 * they are given is the time moved by as much as the computer is from there at that time.
 */
export function written(form: keyof typeof FORMS, at: string | number): string {
	const date = new Date(at);
	const here = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
	return Number.isNaN(here.getTime())
		? "Invalid Date"
		: FORMS[form].format(here);
}
