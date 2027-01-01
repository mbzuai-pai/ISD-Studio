// The lines of a file that are here, in the version that is shown. A file that only grows is read on, and its lines stay.
import { PAGE, Pages } from "../pages";
import type { ReadText, TextLine, TextPage } from "./text";

/** So many letters are copied at most: the system takes its time over more, and no program takes as much. */
export const COPIED_AT_MOST = 64_000_000;

const linesOf = ({ from, lines }: TextPage) => ({ from, items: lines });

export class Lines extends Pages<TextLine> {
	#version: string;
	longest: number;
	/** The file goes on behind what is here. */
	hasMore: boolean;
	constructor(
		readonly read: ReadText,
		first: TextPage,
		/** The file is another one by now. */
		readonly onOther: () => void,
	) {
		super(
			linesOf(first),
			first.lines_in_file,
			async (from, limit, whole) =>
				linesOf(await this.#asks({ from, limit, whole })),
			({ cut }) => !cut,
			"These lines",
		);
		this.#version = first.ref.uri;
		this.longest = first.longest;
		this.hasMore = first.more ?? false;
	}
	#isOther = false;
	async #asks(
		asked: Omit<Parameters<ReadText>[0], "version">,
	): Promise<TextPage> {
		const version = this.#version;
		const page = await this.read({ ...asked, version });
		if (page.ref.uri !== version) {
			// Several answers can say so at the same time.
			if (!this.#isOther) this.onOther();
			this.#isOther = true;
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
	/** Which lines have it, and how many: the service names the first 10,000 of them. */
	finds = async (find: string) => {
		const page = await this.#asks({ from: 0, limit: 1, find });
		return { find, lines: page.found ?? [], total: page.found_total ?? 0 };
	};
	/** Reads on where the file goes on by now. Whether it did. */
	readsOn = async () => {
		const from = Math.max(this.total - 1, 0);
		// The service looks whether what is here is still the beginning of the file.
		const { more } = await this.#asks({ from, limit: 1 });
		if (!more) return false;
		const page = await this.read({ from, limit: PAGE });
		this.#version = page.ref.uri;
		this.total = page.lines_in_file;
		this.longest = Math.max(this.longest, page.longest);
		this.hasMore = page.more ?? false;
		this.takes(linesOf(page));
		this.tells();
		return true;
	};
	/** The text from here to there, each line as long as it is. */
	textOf = async (from: number, to: number) => {
		const texts: string[] = [];
		let letters = 0;
		await this.goesThrough(
			from,
			to,
			({ cut }) => !cut,
			({ text }) => {
				letters += text.length + 1;
				if (letters > COPIED_AT_MOST)
					throw new Error("that is more than the clipboard takes.");
				texts.push(text);
			},
			"a line in it is too long.",
		);
		return texts;
	};
}
