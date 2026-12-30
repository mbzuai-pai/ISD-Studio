import { expect, test } from "@playwright/test";
import {
<<<<<<< origin/main
	halfRange,
=======
	goesOnWith,
	halfRange,
	isNameOf,
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
	labelOf,
	type Mention,
	mentionsIn,
	type Referable,
	restOf,
	spokenOf,
	typedAt,
	wholeOf,
	wordsFor,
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
<<<<<<< origin/main
	// A name of its own that has the sign.
	expect(halfRange("chr1:1", { ...one, name: "chr1:100-200" })).toBeUndefined();
=======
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
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
});

test("only the end of a reference goes with it, and nothing else that stands behind the caret", () => {
	const all = picked("RNA-012:35-52", "Clone 7 of B");
	expect(restOf("2:35-52 long?", all)).toBe("2:35-52");
	expect(restOf(":35-52", all)).toBe(":35-52");
	expect(restOf(" 7 of B, too", all)).toBe(" 7 of B");
	expect(restOf("now and then", all)).toBe("");
	expect(restOf(":35-521", all)).toBe("");
	expect(restOf("", all)).toBe("");
	expect(restOf("2:35-52", [])).toBe("");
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
