// The lines of a file that are here, in the version that is shown. A file that only grows is read on, and its lines stay.
import { PAGE, Pages } from "../pages";
import type { Found, ReadText, TextLine, TextPage } from "./text";

/** So many bytes are copied at most: the system takes its time over more, and no program takes as much. */
export const COPIED_AT_MOST = 64_000_000;
export const TOO_MUCH = "that is more than the clipboard takes.";

const linesOf = ({ from, lines }: TextPage) => ({ from, items: lines });
type Asked = Omit<Parameters<ReadText>[0], "version">;
const isWhole = ({ cut }: TextLine) => !cut;

/** Lines that are shown: those of a file, or some of them. */
export class Texts extends Pages<TextLine> {
	/** The text from here to there, each line as long as it is. */
	textOf = async (from: number, to: number) => {
		const texts: string[] = [];
		let letters = 0;
		await this.goesThrough(
			from,
			to,
			isWhole,
			({ text }) => {
				// No letter has less than a byte: what is more by then is too much in any case.
				letters += text.length + 1;
				if (letters > COPIED_AT_MOST) throw new Error(TOO_MUCH);
				texts.push(text);
			},
			"a line in it is too long.",
		);
		return texts;
	};
	/** The number of a line in the file, from 0; undefined until it is known. */
	numberOf = (line: number): number | undefined => line;
	/** The same, once it is known. */
	numberWhen = async (line: number): Promise<number> => line;
}

/** The lines that have what somebody looks for, and no others. */
export class Only extends Texts {
	constructor(
		readonly find: string,
		total: number,
		reads: Texts["reads"],
	) {
		super({ from: 0, items: [] }, total, reads, isWhole, "These lines");
	}
	numberOf = (line: number) => this.itemAt(line)?.at;
	numberWhen = async (line: number) => {
		const { items } = await this.reads(line, 1);
		return items[0]?.at ?? 0;
	};
	/** The file goes on by now: there can be more of them, and the last one that is here can have been written only in part before. */
	grows = async (total: number) => {
		const last = Math.max(Math.min(this.total, total) - 1, 0);
		const more = await this.reads(last, total > this.total ? PAGE : 1);
		this.total = total;
		this.takes(more);
		this.tells();
	};
}

export class Lines extends Texts {
	#version: string;
	readonly #readAs: string;
	#only?: Only;
	longest: number;
	/** The bytes of all of it. */
	size: number;
	/** The file goes on behind what is here. */
	hasMore: boolean;
	/** It has been read on since it was opened. */
	hasGrown = false;
	/** It is another file by now, and that one is being read. */
	isOther = false;
	constructor(
		readonly read: ReadText,
		first: TextPage,
		/** The file is another one by now, or only its lines are. It rejects where they cannot be read. */
		readonly onOther: (isFile: boolean) => Promise<void>,
	) {
		super(
			linesOf(first),
			first.lines_in_file,
			async (from, limit, whole) =>
				linesOf(await this.#asks({ from, limit, whole })),
			isWhole,
			"These lines",
		);
		this.#version = first.ref.uri;
		this.#readAs = first.read_as;
		this.longest = first.longest;
		this.size = first.size ?? 0;
		this.hasMore = first.more ?? false;
	}
	async #asks(asked: Asked): Promise<TextPage> {
		const version = this.#version;
		const page = await this.read({ ...asked, version });
		if (page.ref.uri !== version) {
			this.#isOtherNow(true);
			throw new Error("The file has changed meanwhile.");
		}
		// It has been read on since: the last line of this version may be longer by now.
		if (version !== this.#version) return this.#asks(asked);
		if (page.more && !this.hasMore) {
			this.hasMore = true;
			this.tells();
		}
		return page;
	}
	#isOtherNow(isFile: boolean) {
		// Several answers can say so at the same time.
		if (this.isOther) return;
		this.isOther = true;
		this.onOther(isFile).catch(() => {
			this.isOther = false;
			this.tells();
		});
	}
	/** Which lines have it, and how many: where they are too many, those around a line. */
	finds = async (find: string, near = 0): Promise<Found> => {
		const page = await this.#asks({ from: 0, limit: 1, find, near });
		const lines = page.found ?? [];
		const total = page.found_total ?? lines.length;
		const before = page.found_before ?? 0;
		if (this.#only?.find === find) await this.#only.grows(total);
		return {
			find,
			lines,
			before,
			total,
			along: page.found_along ?? undefined,
			times: page.found_times ?? undefined,
			timesBefore: page.times_before ?? before,
			timesTotal: page.times_total ?? total,
		};
	};
	/** Only the lines that have it: the same ones as long as the same is looked for, so that they stay while the file grows. */
	only = ({ find, total }: Found) => {
		if (this.#only?.find !== find)
			this.#only = new Only(find, total, async (from, limit, whole) =>
				linesOf(await this.#asks({ from, limit, whole, find, only: true })),
			);
		return this.#only;
	};
	/** Reads on where the file goes on by now, and gives what came of it. */
	readsOn = async (
		/** Before anything of it is shown. */
		begins: () => void,
	) => {
		const from = Math.max(this.total - 1, 0);
		// The service looks whether what is here is still the beginning of the file.
		const { more } = await this.#asks({ from, limit: 1 });
		if (!more) return undefined;
		const page = await this.read({ from, limit: PAGE });
		// Another file can have come between the two: then this version is not its beginning.
		await this.#asks({ from, limit: 1 });
		// The first end of a line, or one letter, can make others of all that were before.
		if (page.read_as !== this.#readAs) return void this.#isOtherNow(false);
		begins();
		this.#version = page.ref.uri;
		this.total = page.lines_in_file;
		this.longest = Math.max(this.longest, page.longest);
		this.size = page.size ?? 0;
		this.hasMore = page.more ?? false;
		this.hasGrown = true;
		this.takes(linesOf(page));
		this.tells();
		return page;
	};
}
