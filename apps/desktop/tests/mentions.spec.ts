import { expect, test } from "@playwright/test";
import {
	AT_THE_CARET,
	anotherIn,
	type Changed,
	changedAt,
	endsIn,
	goesOnWith,
	halfRange,
	hasItsNumbers,
	isAlmost,
	isGoingOn,
	isNameLike,
	isNameOf,
	isQuantity,
	labelOf,
	leftIn,
	leftOf,
	type Mention,
	mentionsIn,
	nameAt,
	type Referable,
	reachOf,
	restIn,
	restOf,
	spokenOf,
	stretchedAt,
	stretchIn,
	typedAt,
	wholeOf,
	wordAt,
	wordEnd,
	wordsFor,
	wordsOf,
} from "../src/design-system/components/mentions";

const typed = (text: string) => {
	const caret = text.indexOf("|");
	return typedAt(text.replace("|", ""), caret)?.typed;
};
const picked = (...names: string[]): Mention[] =>
	names.map((name) => ({ id: name, kind: "record", name, words: `@${name}` }));
const found = (text: string, ...names: string[]) =>
	mentionsIn(text, picked(...names)).map(({ from, to }) =>
		text.slice(from, to),
	);

test("a reference is typed from an @ at the start of a word to the caret", () => {
	expect(typed("@|")).toBe("");
	expect(typed("Compare @RNA-0|")).toBe("RNA-0");
	expect(typed("Compare @RN|A-001")).toBe("RN");
	expect(typed("(@Fig|")).toBe("Fig");
	expect(typed("one\n@Fig|")).toBe("Fig");
	expect(typed("@RNA-001:35-|")).toBe("RNA-001:35-");
	// A name can have a space, so that one does not end it. Behind what is a reference already nothing is typed.
	expect(typed("@Clone 7 of|")).toBe("Clone 7 of");
	expect(typed("@RNA-001 |")).toBe("RNA-001 ");
	const there = "@RNA-001 is";
	expect(typedAt(there, there.length, picked("RNA-001"))).toBeUndefined();
	expect(typedAt(there, 8, picked("RNA-001"))?.typed).toBe("RNA-001");
	expect(typed("@ 5 pm|")).toBeUndefined();
	expect(typed("@RNA\nand|")).toBeUndefined();
	expect(typed(`@${"a".repeat(101)}|`)).toBeUndefined();
	// An address or a part of a word is none.
	expect(typed("name@site|")).toBeUndefined();
	expect(typed("|@RNA")).toBeUndefined();
	expect(typed("RNA|")).toBeUndefined();
	expect(typed("|")).toBeUndefined();
	// Two in a row: the last one counts.
	expect(typed("@RNA-001 @Fig|")).toBe("Fig");
	expect(typed("@a@b|")).toBeUndefined();
});

test("what was picked is a reference wherever its words stand, and nowhere else", () => {
	expect(found("Is @RNA-001 like @RNA-002?", "RNA-001", "RNA-002")).toEqual([
		"@RNA-001",
		"@RNA-002",
	]);
	expect(found("@RNA-001, @RNA-001. (@RNA-001)", "RNA-001")).toHaveLength(3);
	// One letter more or less is another name.
	expect(found("@RNA-0012 @RNA-00 @RNA-001a @RNA-001-b", "RNA-001")).toEqual(
		[],
	);
	expect(found("@RNA-001:35 @RNA-001.txt @RNA-001/x", "RNA-001")).toEqual([]);
	expect(found("@RNA-001:35–400 @RNA-001:35–", "RNA-001:35")).toEqual([]);
	expect(found("@RNA-001: is it?", "RNA-001")).toEqual(["@RNA-001"]);
	// Never the first position alone where another one follows, however it is written.
	expect(
		found("@A:10..25 @A:10.. @A:10...25 @A:10…25 @A:10—25 @A:10−25", "A:10"),
	).toEqual([]);
	expect(found("@A:10. @A:10... @A:10… @A:10— so", "A:10")).toHaveLength(4);
	// Points behind a name are the sentence's.
	expect(found("@Figure-2.. @Figure-2...", "Figure-2")).toHaveLength(2);
	expect(found("name@RNA-001 @rna-001", "RNA-001")).toEqual([]);
	expect(found("@RNA-001́", "RNA-001")).toEqual([]);
	expect(found("@RNA-001:35–52", "RNA-001", "RNA-001:35–52")).toEqual([
		"@RNA-001:35–52",
	]);
	// Of two that begin in the same way the longer one is meant.
	expect(found("@Clone 7 of B", "Clone 7", "Clone 7 of B")).toEqual([
		"@Clone 7 of B",
	]);
	expect(found("Is @My clone 7 folded?", "My clone 7")).toEqual([
		"@My clone 7",
	]);
	expect(found("Nothing here")).toEqual([]);
	expect(
		spokenOf("@b, @a and @b", picked("a", "b", "c")).map(({ name }) => name),
	).toEqual(["b", "a"]);
});

test("a whole name is told from a half one, and a stretch from its beginning", () => {
	const one: Referable = {
		id: "1",
		kind: "record",
		name: "RNA-001",
		within: "set-a",
	};
	const stretch = { ...one, range: "35–52" };
	const is = (typed: string, ...found: Referable[]) =>
		wholeOf(typed, found)?.id;
	expect(is("RNA-001", one)).toBe("1");
	expect(is("rna-001", one)).toBe("1");
	expect(is("set-a/RNA-001", one)).toBe("1");
	expect(is("RNA-001:35-52", stretch)).toBe("1");
	expect(is("RNA-001:35–52", stretch)).toBe("1");
	expect(is("RNA-00", one)).toBeUndefined();
	expect(is("RNA-001:35-5", one)).toBeUndefined();
	expect(is("RNA-001 ", one)).toBeUndefined();
	// Of two that have the name none is meant, also where the other one is not listed. With its dataset it is one.
	const other = { ...one, id: "2", within: "set-b" };
	expect(is("RNA-001", one, other)).toBeUndefined();
	expect(is("RNA-001", { ...one, isShared: true })).toBeUndefined();
	expect(is("set-b/RNA-001", one, { ...other, isShared: true })).toBe("2");
	expect(is("Fold 1–6", { ...one, name: "Fold 1–6" })).toBe("1");
	// Capitals count where nothing else tells two apart.
	const small = { ...one, id: "3", name: "rna-001" };
	expect(is("rna-001", one, small)).toBe("3");
	expect(is("Rna-001", one, small)).toBeUndefined();
	expect(halfRange("rna-001:35-", one)).toBe(":35-");
	expect(halfRange("set-a/RNA-001:", one)).toBe(":");
	expect(halfRange("RNA-001", one)).toBeUndefined();
	expect(halfRange("RNA-001:35-52", stretch)).toBeUndefined();
	// A dataset has other names than the one that is shown, and what is looked for is told by whoever knows them.
	expect(is("Dataset-2/rna-001", one)).toBe("1");
	expect(is("Dataset-2/RNA-001:35..52", stretch)).toBe("1");
	expect(is("Dataset-2/RNA-001", one, other)).toBeUndefined();
	expect(is("Dataset-2/rna-001", one, small)).toBe("3");
	expect(is("Dataset-2/RNA-00", one)).toBeUndefined();
	expect(is("Dataset-2/RNA-001", { ...one, isShared: true })).toBe("1");
	expect(halfRange("Dataset-2/RNA-001:35-", one)).toBe(":35-");
	expect(halfRange("Dataset-2/RNA-001", one)).toBeUndefined();
	const clone = { ...one, name: "Clone 7 of plate B" };
	for (const typed of ["Clone 7", "7 of", "set-a/clone 7", "set-a/", "a/Cl"])
		expect(goesOnWith(typed, clone), typed).toBe(true);
	for (const typed of ["Dataset-2/clone 7 of", "D/Clone 7 of plate B:3-"])
		expect(goesOnWith(typed, clone), typed).toBe(true);
	for (const typed of ["Clone 8", "Dataset-2/7 of", "Clone 7 of plate B is"])
		expect(goesOnWith(typed, clone), typed).toBe(false);
	// A name of its own that has the sign.
	expect(halfRange("chr1:1", { ...one, name: "chr1:100-200" })).toBeUndefined();
	// An accent may be a character of its own in a file, and nobody types it so.
	const gene = { ...one, name: "Ge\u0300ne-7" };
	expect(halfRange("g\u00e8ne-7:3-", gene)).toBe(":3-");
	expect(wholeOf("set-a/g\u00e8ne-7", [gene])).toBe(gene);
	expect(goesOnWith("G\u00e8ne-7:", gene)).toBe(true);
	expect(isNameOf("@g\u00e8ne-7", gene)).toBe(true);
	expect(labelOf({ ...gene, words: "@set-a/g\u00e8ne-7" })).toBe(
		"set-a/Ge\u0300ne-7",
	);
});

test("after an undo, or where something is dragged, nobody knows what stands behind the caret", () => {
	const isThere = (type: string) => AT_THE_CARET.test(type);
	expect(
		[
			"insertText",
			"insertCompositionText",
			"insertFromComposition",
			"insertFromPaste",
			"insertLineBreak",
			"deleteContentBackward",
			"deleteContentForward",
			"deleteWordBackward",
			"deleteSoftLineBackward",
			"deleteByCut",
			"deleteCompositionText",
		].filter((type) => !isThere(type)),
	).toEqual([]);
	expect(
		[
			"historyUndo",
			"historyRedo",
			"insertFromDrop",
			"deleteByDrag",
			"insertReplacementText",
			"insertTranspose",
			"insertFromYank",
			"",
		].filter(isThere),
	).toEqual([]);
});

/** One change after the other: what is written over stands between two "|", and what becomes of it is the next text, with its caret. */
const changed = (...steps: [before: string, after: string][]) => {
	const all = picked(
		"Clone 7 of plate B",
		"RNA-012",
		"Figure-2",
		"Sample 1 treated",
	);
	const placed = (text: string) => ({
		text: text.replaceAll("|", ""),
		start: text.indexOf("|"),
		end: Math.max(text.lastIndexOf("|") - 1, text.indexOf("|")),
	});
	let was: Changed | undefined;
	for (const [before, after] of steps) {
		const { text, start, end } = placed(before);
		was = changedAt(was, text, [start, end], all);
		const then = placed(after);
		was = leftOf(was, then.text, then.start);
	}
	return was;
};
/** What goes with a pick that is made where the caret is after the last change. */
const goes = (...steps: [before: string, after: string][]) => {
	const was = changed(...steps);
	const now = steps.at(-1)?.[1] ?? "";
	return was ? restOf(now.replace("|", ""), now.indexOf("|"), was) : "";
};

test("of a reference that is changed the end goes, for as long as they write in one place", () => {
	const first: [string, string] = [
		"Is @Clone| 7 of plate B B cells",
		"Is @Clon| 7 of plate B B cells",
	];
	expect(changed(first)).toEqual({
		from: 3,
		rest: " 7 of plate B",
		behind: " B cells",
	});
	expect(goes(first)).toBe(" 7 of plate B");
	expect(
		goes(
			first,
			["Is @Clon| 7 of plate B B cells", "Is @| 7 of plate B B cells"],
			["Is @| 7 of plate B B cells", "Is @Fi| 7 of plate B B cells"],
		),
	).toBe(" 7 of plate B");
	// Whole again for a moment.
	expect(
		goes(
			first,
			["Is @Clon| 7 of plate B B cells", "Is @Clone| 7 of plate B B cells"],
			["Is @Clone| 7 of plate B B cells", "Is @Fi| 7 of plate B B cells"],
		),
	).toBe(" 7 of plate B");
	// Written over, up to its end or not.
	expect(goes(["Is @|Clone 7 of plate B| B cells", "Is @Fi| B cells"])).toBe(
		"",
	);
	expect(goes(["Is @|Clone 7| of plate B so", "Is @Fi| of plate B so"])).toBe(
		" of plate B",
	);
	// Others that stand before it or behind it change nothing.
	expect(
		goes(
			[
				"@RNA-012, @Clone| 7 of plate B, @Figure-2",
				"@RNA-012, @Clon| 7 of plate B, @Figure-2",
			],
			[
				"@RNA-012, @Clon| 7 of plate B, @Figure-2",
				"@RNA-012, @Clo| 7 of plate B, @Figure-2",
			],
		),
	).toBe(" 7 of plate B");
	// Taken away behind the caret.
	expect(goes(["Is @Clone| 7 of plate B so", "Is @Clone| of plate B so"])).toBe(
		" of plate B",
	);
	// From its end on. Without its "B" it is whole again with that of the sentence.
	expect(
		goes(
			["Is @Clone 7 of plate B| B cells", "Is @Clone 7 of plate | B cells"],
			["Is @Clone 7 of plate | B cells", "Is @Clone 7 of plate| B cells"],
			["Is @Clone 7 of plate| B cells", "Is @Fi| B cells"],
		),
	).toBe("");
	// Another one that is written there is that from then on.
	expect(
		goes(
			["@Clone| 7 of plate B", "@Figure-2| 7 of plate B"],
			["@Figure-2| 7 of plate B", "@Fig| 7 of plate B"],
		),
	).toBe("");
});

test("what makes a name whole while it is written stays with the sentence", () => {
	const whole = "Was @Sample 1| treated twice";
	for (const steps of [
		// On the way from "130", or from "19", to "120".
		[
			["Was @Sample 130| treated twice", "Was @Sample 13| treated twice"],
			["Was @Sample 13| treated twice", whole],
		],
		[["Was @Sample 19| treated twice", whole]],
		// Written there from the beginning, or put there at once.
		[
			["Was @RNA-99| treated twice", "Was @| treated twice"],
			["Was @| treated twice", whole],
		],
		[["Was |it| treated twice", whole]],
		[["Was |@RNA-012| treated twice", whole]],
	] as [string, string][][])
		expect(
			goes(...steps, [whole, "Was @Sample 12| treated twice"]),
			steps[0][0],
		).toBe("");
	// Whoever comes to it from elsewhere changes all of it, as it is drawn.
	expect(
		goes(["Was @Sample 1| treated twice", "Was @Sample 12| treated twice"]),
	).toBe(" treated");
});

test("what stands behind a changed reference is the sentence's once they have written elsewhere", () => {
	const first: [string, string] = [
		"Is @Clone 7| of plate B so",
		"Is @Figur| of plate B so",
	];
	const second = (before: string, after: string) =>
		goes(first, [before, after]);
	expect(first && goes(first)).toBe(" of plate B");
	// Further on, further back, and with its "@".
	expect(second("Is @Figur of| plate B so", "Is @St| plate B so")).toBe("");
	expect(second("I|s @Figur of plate B so", "I|s")).toBe("");
	expect(second("Is |@Figur| of plate B so", "Is @St| of plate B so")).toBe("");
	expect(second("Is @Figur| of plate B so", "Is | of plate B so")).toBe("");
	// More went than its end, or the page has written something behind it.
	expect(second("Is @Figur| of plate B so", "Is @Figur|")).toBe("");
	expect(
		second("Is @Figur| of plate B so", "Is @Figur of plate B so @Stem-3| "),
	).toBe("");
	expect(
		goes(
			["Is @Clone 7| of plate B so good", "Is @Figur| of plate B so good"],
			["Is @Figur| of plate B so good", "Is @Figur| good"],
		),
	).toBe("");
	// It was the end of the one before.
	expect(
		second("Is @Figur| of plate B so", "Is @Figur or @St| of plate B so"),
	).toBe("");
	// Another name was whole there for a while.
	expect(
		goes(
			["Is @|Clone 7| of plate B so", "Is @Figure-2 and| of plate B so"],
			["Is @Figure-2 and| of plate B so", "Is @| of plate B so"],
			["Is @| of plate B so", "Is @St| of plate B so"],
		),
	).toBe("");
	// Another one has taken it for its own.
	expect(
		changed(
			["Is @Clone| 7 of plate B so", "Is @Fi @Clone| 7 of plate B so"],
			["Is @Fi @Clone| 7 of plate B so", "Is @Fi @Clon| 7 of plate B so"],
		)?.from,
	).toBe("Is @Fi ".length);
	expect(
		goes(
			["Is @|Clone 7| of plate B so", "Is @Fi @Figure-2 and| of plate B so"],
			["Is @|Fi @Figure-2 and| of plate B so", "Is @St| of plate B so"],
		),
	).toBe("");
	expect(second("Is @Figur| of plate B so", "Is @Figur| in plate B so")).toBe(
		"",
	);
	// What is written right before a reference is none of it.
	expect(goes(["Is |@Clone 7 of plate B", "Is @Fi|@Clone 7 of plate B"])).toBe(
		"",
	);
	// The same words written once more are not those that went.
	expect(
		goes(
			["Is @Clone| 7 of plate B", "Is @Figur of plate B| 7 of plate B"],
			["Is @Figur of plate B| 7 of plate B", "Is @Figur of plate B|"],
			["Is @Figur| of plate B", "Is @Figure| of plate B"],
		),
	).toBe("");
	expect(
		goes(
			["Is @Clone| 7 of plate B", "Is @Clon|"],
			["Is @Clon|", "Is @Fi of plate B|"],
		),
	).toBe("");
	const { text, was } = {
		text: "Is @Figur of plate B so",
		was: changed(first) as Changed,
	};
	expect(restOf(text, "Is @Figur of".length, was)).toBe("");
	expect(changed(["I|s @Clone 7 of plate B", "I| @Clone 7 of plate B"])).toBe(
		undefined,
	);
	// The other one is not changed.
	expect(
		changed(
			["@RNA-012 or @Clone| 7 of plate B", "@RNA-012 or @Clon| 7 of plate B"],
			["@RNA|-012 or @Clon 7 of plate B", "@RN|-012 or @Clon 7 of plate B"],
		),
	).toEqual({ from: 0, rest: "-012", behind: " or @Clon 7 of plate B" });
});

test("the words for a record that two datasets have say which is meant", () => {
	const one: Referable = {
		id: "1",
		kind: "record",
		name: "RNA-001",
		within: "set-a",
	};
	const other = { ...one, id: "2", within: "set-b" };
	expect(wordsFor(one)).toBe("@RNA-001");
	expect(wordsFor({ ...one, isShared: true })).toBe("@set-a/RNA-001");
	expect(wordsFor({ ...one, range: "35–52" })).toBe("@RNA-001:35–52");
	expect(wordsFor({ ...one, range: "35–52", isShared: true })).toBe(
		"@set-a/RNA-001:35–52",
	);
	// Both can stand in one message.
	const both = [one, other].map((it) => ({
		...it,
		words: wordsFor({ ...it, isShared: true }),
	}));
	expect(
		mentionsIn("@set-a/RNA-001 or @set-b/RNA-001", both).map(
			({ mention }) => mention.id,
		),
	).toEqual(["1", "2"]);
});

test("a chip has the name of the thing, however it was written", () => {
	const one = {
		id: "1",
		kind: "record" as const,
		name: "RNA-001",
		within: "set-a",
	};
	const label = (words: string, more = {}) =>
		labelOf({ ...one, ...more, words });
	expect(label("@rna-001")).toBe("RNA-001");
	expect(label("@SET-A/rna-001")).toBe("set-a/RNA-001");
	expect(label("@rna-001:35-52", { range: "35–52" })).toBe("RNA-001");
	expect(label("@set-a/RNA-001:35–52", { range: "35–52" })).toBe(
		"set-a/RNA-001",
	);
	expect(label("@Selection/Fold", { kind: "selection", name: "Fold" })).toBe(
		"Selection/Fold",
	);
});

test("in writing without spaces a reference begins and ends beside its neighbours", () => {
	expect(typed("比较@RNA|")).toBe("RNA");
	expect(typed("比较，@RNA|")).toBe("RNA");
	expect(found("比较@RNA-001的结构", "RNA-001")).toEqual(["@RNA-001"]);
	expect(found("@样本一", "样本")).toEqual([]);
	expect(found("@样本 一", "样本")).toEqual(["@样本"]);
});

test("what stands behind an @ and is no reference is found, and code is left alone", () => {
	const left = (text: string, ...names: string[]) =>
		leftIn(text, picked(...names)).map(({ name }) => name);
	expect(left("Is @Figre-2 the one?")).toEqual(["Figre-2"]);
	expect(left("@RNA-001, @RNA-002.", "RNA-001")).toEqual(["RNA-002"]);
	// No name is as long as that, and the service would refuse the question.
	const long = "RNA-".repeat(25);
	expect(left(`@${long}, @${long}1 and @x-1`)).toEqual([long, "x-1"]);
	// The end of a sentence is none of the name, and a sign within it is.
	expect(left("(@Fig.1) @set/RNA-1: @a_b?")).toEqual([
		"Fig.1",
		"set/RNA-1",
		"a_b",
	]);
	expect(left("@RNA-1:35..52 @RNA-1:35-52, @RNA-1:35- @RNA-1:3...")).toEqual([
		"RNA-1:35..52",
		"RNA-1:35-52",
		"RNA-1:35-",
		"RNA-1:3",
	]);
	expect(left("me@site.org @ 5 pm @, @")).toEqual([]);
	expect(left("`@property` and `x @y` or @z")).toEqual(["z"]);
	expect(left("```py\n@dataclass\n``` @a\n```\n@b")).toEqual(["a"]);
	expect(left("it's 5` long @a")).toEqual(["a"]);
	// Where a name ends in writing without spaces nobody can tell.
	expect(leftIn("比较@RNA-1的 @样本一的")).toMatchObject([
		{ name: "RNA-1", isVague: false },
		{ name: "样本一的", isVague: true },
	]);
});

test("a name is read where it stands, with its spaces, and the longest counts", () => {
	const things = ["Clone 7", "Clone 7 of plate B", "RNA-001", "RNA (copy)"].map(
		(name): Referable => ({ id: name, kind: "record", name, within: "set-a" }),
	);
	const at = (text: string) =>
		nameAt(text, text.indexOf("@"), things, text.slice(text.indexOf("@") + 1));
	expect(at("Is @Clone 7 of plate B, too")?.words).toBe("@Clone 7 of plate B");
	expect(at("Is @clone 7 of plate C")).toMatchObject({
		words: "@clone 7",
		name: "Clone 7",
	});
	expect(at("@set-a/RNA-001?")?.words).toBe("@set-a/RNA-001");
	expect(at("@RNA (copy) is")?.words).toBe("@RNA (copy)");
	expect(at("@RNA-0012")).toBeUndefined();
	expect(at("@Clone\n7")).toBeUndefined();
	// Two of one name: that is for the person to say.
	const both = [...things, { ...things[2], id: "x", within: "set-b" }].map(
		(one) => ({ ...one, isShared: one.name === "RNA-001" }),
	);
	expect(nameAt("@RNA-001", 0, both, "RNA-001")).toBeUndefined();
});

test("a sign goes as far as a name could, and never into the sentence", () => {
	const things: Referable[] = [
		{ id: "1", kind: "record", name: "Clone 7 of plate B", within: "set-a" },
		{ id: "2", kind: "record", name: "RNA-002", within: "set-a" },
	];
	const under = (text: string) => {
		const [one] = leftIn(text);
		return text.slice(one.from, reachOf(text, one, things, one.name));
	};
	expect(under("Is @Clone 7 of the best")).toBe("@Clone 7");
	expect(under("Is @Clone 7 of plate C")).toBe("@Clone 7 of plate");
	expect(under("Is @Clone 7 of pla")).toBe("@Clone 7");
	expect(under("Is @Clone 7 of plate B")).toBe("@Clone 7 of plate B");
	expect(under("Is @set-a/Clone 7 of plate so")).toBe(
		"@set-a/Clone 7 of plate",
	);
	const only = (name: string, text: string) => {
		const [one] = leftIn(text);
		const thing: Referable = { id: "1", kind: "record", name };
		return text.slice(one.from, reachOf(text, one, [thing], one.name));
	};
	for (const [name, text] of [
		["Sample 1 input", "@Sample 1 in the gel"],
		["Sample 1 total", "@Sample 1 to be used"],
		["Sample 1 isolate", "@Sample 1 is folded"],
		["Sample 1 wash", "@Sample 1 was ok"],
		["Sample 1 area", "@Sample 1 are folded"],
		["Sample 1 annealed", "@Sample 1 a good one"],
	])
		expect(only(name, text), text).toBe("@Sample 1");
	expect(only("Sample treated", "@Sample treated so")).toBe("@Sample treated");
	expect(under("Is @Clone seven")).toBe("@Clone");
	expect(under("@RNA-00 is it")).toBe("@RNA-00");
	expect(under("@RNA-002:35- b @RNA-002")).toBe("@RNA-002:35-");
	const stretches = [
		["RNA-002:200-300", { from: 200, to: 300, isOpen: false }],
		["RNA-002:200..300", { from: 200, to: 300, isOpen: false }],
		["RNA-002:52–35", { from: 52, to: 35, isOpen: false }],
		["RNA-002:80", { from: 80, to: 80, isOpen: false }],
		["RNA-002:35-", { from: 35, to: 35, isOpen: true }],
	] as const;
	for (const [name, stretch] of stretches)
		expect(stretchIn(name)).toEqual({ of: "RNA-002", ...stretch });
	expect(stretchIn("RNA-002")).toBeUndefined();
	expect(stretchIn("chr1:a")).toBeUndefined();
});

test("how a bench writes is told from a name that nobody has", () => {
	for (const name of [
		"37C",
		"4C",
		"37",
		"10nM",
		"5min",
		"0.5x",
		"2,5mM",
		"RT",
		"Jonas",
		"Jonas-",
		"property",
	])
		expect([name, isNameLike(name) && !isQuantity(name)]).toEqual([
			name,
			false,
		]);
	for (const name of [
		"Figrue-1",
		"RNA-13",
		"riboswich-set",
		"1EHZ",
		"set/x",
		"RNA_a",
		"7SK2",
		"RNA-1:9",
	])
		expect([name, isNameLike(name) && !isQuantity(name)]).toEqual([name, true]);
});

test("a very long text with many names is read in no time", () => {
	const text = "Is @RNA-001 like @Figure-2, or 37 °C @ night? ".repeat(8000);
	const began = performance.now();
	expect(leftIn(text, picked("RNA-001"))).toHaveLength(8000);
	expect(mentionsIn(text, picked("RNA-001"))).toHaveLength(8000);
	expect(performance.now() - began).toBeLessThan(1500);
});

const goesWith = (
	name: string,
	typed: string,
	after: string,
	isWhole?: boolean,
) => wordsOf({ id: "1", kind: "record", name }, typed, after, isWhole);
const CLONE = "Clone 7 of plate B";
test("of the words behind the caret those go that the picked name has, up to the first that is none", () => {
	for (const [after, goes] of [
		[" 7 of plate B so", " 7 of plate B"],
		[" 7 OF Plate b.", " 7 OF Plate b"],
		[" 7 of plate", " 7 of plate"],
		[" 7 of plate D so", " 7 of plate"],
		[" 7 of plate Bx so", " 7 of plate"],
		[" 7 of my B so", " 7"],
		[" 7 of mine", " 7"],
		[" 7 of", " 7"],
		[" 7, of plate B", " 7, of plate B"],
		[" 7, of the best", " 7"],
		[" 7 times", " 7"],
		// Another one of a series stands there whole.
		[" 9 of plate B so", " 9 of plate B"],
		[" 9 of them", ""],
		[" 9 of plate C", ""],
		// One can have a slip.
		[" 7 of plaxte B so", " 7 of plaxte B"],
		[" 7 of plats B so", " 7 of plats B"],
		[" 7 off plaxte B so", " 7"],
		// One can be left out where the others are all there.
		[" plate B ok", " plate B"],
		// "of" alone, and what begins with another word, is of the sentence.
		[" of mine", ""],
		[" B cells", ""],
		[" we treated", ""],
		["", ""],
	])
		expect(goesWith(CLONE, "Clon", after), after).toBe(goes);
	expect(goesWith("Clone of E. coli", "Clon", " of mine")).toBe("");
	expect(goesWith("Sample 1 treated", "Sampl", " 1 today")).toBe(" 1");
	expect(goesWith("Sample 1 treated", "Sampl", " 2 treated")).toBe("");
	expect(goesWith("Sample 1 wash buffer", "Sampl", " 1 wash but")).toBe(" 1");
	// All of them, as they are: that tells which row stands there.
	expect(goesWith(CLONE, "Clon", " 7 of plate B so", true)).toBe(
		" 7 of plate B",
	);
	expect(goesWith(CLONE, "Clon", " 7 of plaxte B so", true)).toBe("");
	expect(goesWith(CLONE, "Clon", " 7 of plate", true)).toBe("");
	expect(goesWith(CLONE, "Clon", " plate B so", true)).toBe("");
});

test("a word with a slip goes where two others are the name's own, before the caret or behind it", () => {
	expect(goesWith(CLONE, "Clone 7 of plat", " B ok")).toBe(" B");
	expect(goesWith(CLONE, "Clone 7 of", " plat B")).toBe(" plat B");
	expect(goesWith(CLONE, "Clone 7 of", " plaet B, ok")).toBe(" plaet B");
	expect(goesWith("Lot 4 precipitate 2", "Lot 4", " precipittae 2.")).toBe(
		" precipittae 2",
	);
	expect(goesWith("Sample 1 treated", "Sampl", " 1 treatd")).toBe(" 1");
	expect(goesWith("Gel 1 of 5S", "Gel 1", " fo 5S")).toBe("");
	// With a stretch behind it the stretch stays.
	expect(goesWith(CLONE, "Clone 7 of plat", " B:35-40 so")).toBe(" B");
	expect(goesWith(CLONE, "Clone 7", " plate B, ok")).toBe(" plate B");
	expect(goesWith(CLONE, "Clone 7", " plat B ok")).toBe("");
	// Of a number there is no slip.
	expect(goesWith("Batch 3 lane100", "Batch 3", " lane200 so")).toBe("");
});

test("no word of the sentence goes for one of the name that only looks a little like it", () => {
	for (const [name, typed, after] of [
		["Sample 1 treated", "Sample 1", " today I saw it"],
		["Sample 1 treated", "Sample 1", " the day after so"],
		["Sample 1 treated", "Sample 1", " treats it"],
		["Sample 1 extract", "Sample 1", " extracted twice"],
		["Sample 1 reacted", "Sample 1", " reached the end"],
		["Sample 1 precipitate", "Sample 1", " precipitated twice"],
		["Batch 3 day 7", "Batch 3", " May 7 or later"],
		["Batch 3 day 7", "Batch 3", " dry 7 times"],
		// Of the others only one is the name's own.
		["Gel buffer 5", "Ge", " bufer 5 times"],
		["Slide 2 mounted 3", "Slide 2", " counted 3 times"],
		["Sample 2 wild", "Sample 2", " will be next"],
		["Sample 2 whole", "Sample 2", " while it was"],
		["Site 2 three", "Site 2", " there is"],
		["Slide 2 mounted", "Slide 2", " counted twice"],
		["Sample 3 wash", "Sample 3", " was ok"],
		["Site 3 area", "Site 3", " are folded"],
		["Dimer 2 form", "Dimer 2", " from the gel"],
		["Mix 4 B", "Mix 4", " 37C or"],
		["Mix 4 B", "Mix 4", " 5 times"],
		[CLONE, "Clone 7 of plate", " 3 times"],
		[CLONE, "Clone 7 of", " the B kind"],
		[CLONE, "Clone 7 of plate", " a good one"],
		[CLONE, "Clone 7 of plate", " I wonder"],
		[CLONE, "Clone 7 of plate", " C so"],
		["Batch 3 wild type", "Batch 3", " with type A or"],
		["Batch 3 day 7", "Batch 3 day", " 5 we"],
	])
		expect(goesWith(name, typed, after), `${typed}|${after}`).toBe("");
});

test("another number or letter behind the words of a name makes another name of it", () => {
	const other = (name: string, typed: string, after: string) =>
		anotherIn({ id: "1", kind: "record", name }, typed, after);
	expect(other(CLONE, "Clone 7 of plate", " C, or")).toBe(" C");
	expect(other(CLONE, "Clone 7 of plate", " 2 so")).toBe(" 2");
	expect(other(CLONE, "Clone 7 of", " plat C so")).toBe(" plat C");
	expect(other(CLONE, "Clone 7", " plate C so")).toBe(" plate C");
	expect(other(CLONE, "Clone", " 8 of plate B")).toBe(" 8 of plate B");
	expect(other("Batch 3 day 7", "Batch 3 day", " 5: we")).toBe(" 5");
	for (const after of [
		" B so",
		" b so",
		" a good one",
		" I wonder",
		" 37C or",
		"",
		" so",
	])
		expect(other(CLONE, "Clone 7 of plate", after)).toBe("");
	expect(other(CLONE, "Clone 7", " C so")).toBe("");
});

test("of a word that is mended the rest behind the caret belongs to it", () => {
	const text = "Is @Clone 27x so";
	const at = (words: string) => text.indexOf(words) + words.length;
	expect(restIn(text, 3, at("@Clo"))).toBe("ne");
	expect(restIn(text, 3, at("@Clone"))).toBe("");
	expect(restIn(text, 3, at("@Clone "))).toBe("27x");
	expect(restIn(text, 3, at("@Clone 2"))).toBe("7x");
	// A sign that ends a word for whoever only reads it can be in the middle of a name.
	expect(restIn("Is @5'UTR so", 3, "Is @5'U".length)).toBe("TR");
	expect(restIn("Is @5' so", 3, "Is @5'".length)).toBe("");
	expect(wordEnd("@set/样本-3 so", 0)).toBe("@set/样本-3".length);
	expect(wordEnd("@set/RNA-3的 so", 0)).toBe("@set/RNA-3".length);
	expect(endsIn("set/样本 3的结构")).toEqual([
		"set/样本 3",
		"set/样本 3的结构",
	]);
	expect(endsIn("Sample 样本")).toEqual(["Sample 样本"]);
	expect(endsIn("RNA-1:3-5,set/RNA-2")).toEqual([
		"RNA-1:3-5",
		"RNA-1:3-5,set/RNA-2",
	]);
	expect(endsIn("Probe (2)")).toEqual(["Probe (2", "Probe (2)"]);
	expect(endsIn("HEK293细胞-2:5的")).toEqual([
		"HEK293",
		"HEK293细胞-2:5",
		"HEK293细胞-2:5的",
	]);
	const probe = "Is @Probe (1):29-68, so";
	expect(restIn(probe, 3, probe.indexOf("9-68"))).toBe("9-68");
	expect(restIn(probe, 3, probe.indexOf("-68"))).toBe("-68");
	expect(restIn("@Probe (1):2..68", 0, "@Probe (1):2".length)).toBe("..68");
	expect(isGoingOn("'UTR:5 so")).toBe(true);
	expect(isGoingOn(" (1) so")).toBe(true);
	expect(isGoingOn(", so")).toBe(false);
	expect(isGoingOn("), so")).toBe(false);
	expect(isGoingOn(",@RNA-001")).toBe(false);
	expect(isGoingOn("'UTR:5的样本")).toBe(true);
	expect(isGoingOn(". coli) so")).toBe(true);
	// Behind the "@" itself, and in a word of that writing.
	expect(isGoingOn("样本 1 so")).toBe(true);
	expect(isGoingOn("本 1 so")).toBe(true);
});

test('a "/" is behind a dataset only as far as it was asked for', () => {
	const [one] = picked("RNA-130");
	const at = (text: string, asked: string) =>
		nameAt(text, 0, [one], asked)?.words;
	// Of these the service found one, and so there is such a dataset, whatever it is called.
	for (const set of [
		"Dataset-2",
		"样本集",
		"RNA数据",
		"counts(1).csv",
		"a/b",
		"a b",
	])
		expect(at(`@${set}/RNA-130:5 so`, `${set}/RNA-130`)).toBeUndefined();
	for (const set of [
		"Dataset-2",
		"样本集",
		"RNA数据",
		"counts(1).csv",
		"a/b",
		"a b",
	])
		expect(at(`@${set}/rna-130 so`, `${set}/RNA`.toLowerCase())).toBe(
			`@${set}/rna-130`,
		);
	// Of these only the first name was asked for.
	expect(
		at("@Figure one in the folder plots/RNA-130", "Figure"),
	).toBeUndefined();
	expect(at("@RNA-13和set/RNA-130", "RNA-13")).toBeUndefined();
	expect(at("@RNA-130和set/RNA-130", "RNA-130")).toBe("@RNA-130");
	expect(at("@set/RNA-130,set/RNA-130", "set/RNA-130")).toBe("@set/RNA-130");
	const two = "@set/RNA-130和b/RNA-130:3-900 so";
	const reach = (asked: string) =>
		two.slice(0, reachOf(two, wordAt(two, 0), [one], asked));
	expect(reach("set/RNA-130")).toBe("@set/RNA-130");
	const text = "@RNA-13,@set/RNA-130 so";
	expect(at(text, "RNA-13,@set/RNA-130 so")).toBeUndefined();
	expect(nameAt(text, 8, [one], "set/RNA-130")?.words).toBe("@set/RNA-130");
});

test("a number behind a word is of the name, where it is a number", () => {
	const name = (text: string) => wordAt(text, 0).name;
	expect(name("@Figure 1 so")).toBe("Figure 1");
	expect(name("@Figure 1b, so")).toBe("Figure 1b");
	expect(name("@Figure 1. So")).toBe("Figure 1");
	expect(name("@Figure 1,2")).toBe("Figure");
	expect(name("@Figure 1.5 so")).toBe("Figure");
	expect(name("@Figure 1-3 so")).toBe("Figure");
	expect(name("@RNA 1,000 so")).toBe("RNA");
	expect(name("@RNA 1st so")).toBe("RNA");
	expect(name("@RNA 012:2-5, so")).toBe("RNA 012:2-5");
	expect(name("@RNA 012:2-5的")).toBe("RNA 012:2-5");
	expect(name("@Figure 1的")).toBe("Figure 1");
});

test("a name is almost another where only zeros and signs tell them apart", () => {
	const one = { ...picked("RNA-013")[0], within: "Set-2" };
	expect(isAlmost("RNA-13", one)).toBe(true);
	expect(isAlmost("rna 13", one)).toBe(true);
	expect(isAlmost("set-2/RNA-13", one)).toBe(true);
	expect(isAlmost("Set-3/RNA-13", one)).toBe(false);
	expect(isAlmost("RNA-130", one)).toBe(false);
	const mix = picked("Mix 1.05")[0];
	expect(isAlmost("Mix 1.05", mix)).toBe(true);
	expect(isAlmost("Mix 1.5", mix)).toBe(false);
	expect(hasItsNumbers("Set-3/RNA-13", one)).toBe(true);
	expect(hasItsNumbers("RNA-12", one)).toBe(false);
});

test("a name with spaces is asked for with the stretch behind it", () => {
	const clone = { ...picked("Clone 7 of plate B")[0], within: "set-a" };
	const at = (text: string, ...found: Mention[]) =>
		stretchedAt(
			text,
			text.indexOf("@"),
			[clone, ...found],
			text.slice(text.indexOf("@") + 1),
		);
	expect(at("Is @clone 7 of plate B:35-52?")).toBe("clone 7 of plate B:35-52");
	expect(at("@set-a/Clone 7 of plate B:3..5")).toBe(
		"set-a/Clone 7 of plate B:3..5",
	);
	expect(at("@Clone 7 of plate B:7, so")).toBe("Clone 7 of plate B:7");
	const longer = { ...clone, name: "Clone 7 of plate B:7 x" };
	expect(at("@Clone 7 of plate B:7 x:2-3", longer)).toBe(
		"Clone 7 of plate B:7 x:2-3",
	);
	expect(at("@Clone 7 of plate B: so")).toBeUndefined();
	expect(at("@Clone 7 of plate B so")).toBeUndefined();
	expect(at("@RNA-001:3-5", { ...clone, name: "RNA-001" })).toBeUndefined();
});
