import { expect, test } from "@playwright/test";
import {
	completeMention,
	findFiles,
	findInSequences,
	type ListQuery,
	listFiles,
	listResources,
	meantBy,
	ReadRefusal,
	readArray,
	readArrays,
	readFigure,
	readPicture,
	readResource,
	readSequences,
	readStructure,
	readTable,
	readText,
	resolveReference,
} from "../src/workspace-protocol/client";

// The window's client of the workspace's reads (src/workspace-protocol/client.ts) against a
// stand-in for the shell; no page is needed. What the shell does with each read is tested in
// src-tauri/src/reads.rs.

/** Stands in for the shell while `run` calls it, and gives what it was asked. */
async function asked(
	answer: () => Promise<unknown>,
	run: () => Promise<unknown>,
) {
	const calls: unknown[] = [];
	Object.assign(globalThis, {
		window: {
			__TAURI_INTERNALS__: {
				invoke: (command: string, args: unknown) => {
					// as it crosses to the shell, where what is undefined is left out
					calls.push([command, JSON.parse(JSON.stringify(args))]);
					return answer();
				},
			},
		},
	});
	try {
		await run();
	} finally {
		Reflect.deleteProperty(globalThis, "window");
	}
	return calls;
}

test("each function asks the shell for its own read and gives the answer", async () => {
	const answer = { rev: 1 };
	const got: unknown[] = [];
	const calls = await asked(
		() => Promise.resolve(answer),
		async () => {
			got.push(
				await readStructure(3, "a"),
				await readStructure(3, "a", "r"),
				await readFigure(3, "a"),
				await readResource(3, "a"),
				await listResources(3, { kind: "record", dataset: 4, after: 100 }),
				await resolveReference(3, "@x"),
				await listFiles(3),
				await listFiles(3, { folder: "a/b", after: "n", limit: 5 }),
				await findFiles(3, "fold change"),
				await findFiles(3, "x", 20),
			);
		},
	);
	const call = (read: string, query: object) => [
		"workspace_read",
		{ read, projectId: 3, query },
	];
	expect(calls).toEqual([
		call("structure", { ref: "a" }),
		call("structure", { ref: "a", of: "r" }),
		call("figure", { ref: "a" }),
		call("resource", { ref: "a" }),
		call("resources", { kind: "record", dataset: 4, after: 100 }),
		call("resolve", { q: "@x" }),
		call("files", {}),
		call("files", { folder: "a/b", after: "n", limit: 5 }),
		call("files", { find: "fold change" }),
		call("files", { find: "x", limit: 20 }),
	]);
	expect(got).toEqual(Array(10).fill(answer));
});

test("a mention that is typed is asked with its @ and how many to list", async () => {
	const answer = { matches: [], more: false };
	let got: unknown;
	const calls = await asked(
		() => Promise.resolve(answer),
		async () => {
			got = await completeMention(3, "RNA-0", 8);
		},
	);
	expect(calls).toEqual([
		[
			"workspace_read",
			{ read: "resolve", projectId: 3, query: { q: "@RNA-0", complete: 8 } },
		],
	]);
	expect(got).toEqual(answer);
});

test("a record behind its dataset is asked as typed, and a shared ID is said", async () => {
	const uri = "isd://p/dataset/1/record/RNA-001";
	const answer = {
		matches: [{ ref: { uri }, state: "current", shared: true }],
		more: false,
	};
	let shared: boolean | undefined;
	const calls = await asked(
		() => Promise.resolve(answer),
		async () => {
			const got = await completeMention(3, "tRNA-controls/RNA-0", 8);
			shared = got.matches[0].shared;
		},
	);
	const query = { q: "@tRNA-controls/RNA-0", complete: 8 };
	expect(calls).toEqual([
		["workspace_read", { read: "resolve", projectId: 3, query }],
	]);
	expect(shared).toBe(true);
});

test("what was meant by a name that stands there is asked for by itself", async () => {
	const ref = { uri: "isd://p/dataset/1/record/RNA-013" };
	const answer = { matches: [], more: false, near: [{ ref }] };
	let near: unknown;
	const calls = await asked(
		() => Promise.resolve(answer),
		async () => {
			near = (await meantBy(3, "RNA-13", 8)).near;
		},
	);
	const query = { q: "@RNA-13", complete: 8, near: 1 };
	expect(calls).toEqual([
		["workspace_read", { read: "resolve", projectId: 3, query }],
	]);
	expect(near).toEqual([{ ref }]);
});

test("an answer that is no longer wanted does not arrive", async () => {
	const outcome = async (
		signal: AbortSignal,
		answer: () => Promise<unknown>,
	) => {
		let caught: unknown;
		const calls = await asked(answer, async () => {
			caught = await completeMention(3, "a", 8, signal).then(
				() => "answered",
				(error) => (error as Error).name,
			);
		});
		return [caught, calls.length];
	};
	const wanted = new AbortController();
	expect(await outcome(wanted.signal, () => Promise.resolve({}))).toEqual([
		"answered",
		1,
	]);
	// given up before it was asked: nothing is asked
	const before = new AbortController();
	before.abort();
	expect(await outcome(before.signal, () => Promise.resolve({}))).toEqual([
		"AbortError",
		0,
	]);
	// given up while the service was at it: neither an answer nor a refusal arrives
	for (const answer of [
		() => Promise.resolve({}),
		() => Promise.reject({ status: 503, detail: "Later" }),
	]) {
		const during = new AbortController();
		expect(
			await outcome(during.signal, () => {
				during.abort();
				return answer();
			}),
		).toEqual(["AbortError", 1]);
	}
});

test("a page of a table is asked as the route takes it, and dropped where given up", async () => {
	const answer = { total: 0 };
	const got: unknown[] = [];
	const calls = await asked(
		() => Promise.resolve(answer),
		async () => {
			got.push(
				await readTable(3, { ref: "a" }),
				await readTable(3, { ref: "a", down: false, whole: false }),
				await readTable(3, { ref: "a", row: 7, whole: true }),
				await readTable(3, {
					ref: "a",
					from: 400,
					limit: 500,
					sort: 0,
					down: true,
					find: "RNA-200",
				}),
				await readTable(3, { ref: "a", places: [17, 121, 64] }),
			);
		},
	);
	const call = (query: object) => [
		"workspace_read",
		{ read: "table", projectId: 3, query },
	];
	const all = { ref: "a", from: 400, limit: 500, sort: 0, find: "RNA-200" };
	expect(calls).toEqual([
		call({ ref: "a" }),
		call({ ref: "a" }),
		call({ ref: "a", row: 7, whole: 1 }), // the shell takes numbers, no booleans
		call({ ...all, down: 1 }),
		call({ ref: "a", places: "17,121,64" }),
	]);
	expect(got).toEqual(Array(5).fill(answer));
	const given = new AbortController();
	let caught: unknown;
	const during = await asked(
		() => {
			given.abort();
			return Promise.resolve(answer);
		},
		async () => {
			caught = await readTable(3, { ref: "a" }, given.signal).catch(
				(error) => (error as Error).name,
			);
		},
	);
	expect([caught, during.length]).toEqual(["AbortError", 1]);
	const before = await asked(
		() => Promise.resolve(answer),
		async () => {
			await expect(readTable(3, { ref: "a" }, given.signal)).rejects.toThrow();
		},
	);
	expect(before).toHaveLength(0);
});

test("a picture that a document names is asked with both, and dropped where given up", async () => {
	const answer = { ref: null };
	const named = { ref: "a", path: "figures/Loss #1.png" };
	let got: unknown;
	const calls = await asked(
		() => Promise.resolve(answer),
		async () => {
			got = await readPicture(3, named);
		},
	);
	expect(calls).toEqual([
		["workspace_read", { read: "picture", projectId: 3, query: named }],
	]);
	expect(got).toEqual(answer);
	const given = new AbortController();
	let caught: unknown;
	const during = await asked(
		() => {
			given.abort();
			return Promise.resolve(answer);
		},
		async () => {
			caught = await readPicture(3, named, given.signal).catch(
				(error) => (error as Error).name,
			);
		},
	);
	expect([caught, during.length]).toEqual(["AbortError", 1]);
	const before = await asked(
		() => Promise.resolve(answer),
		async () => {
			await expect(readPicture(3, named, given.signal)).rejects.toThrow();
		},
	);
	expect(before).toHaveLength(0);
});

test("lines of a text file are asked as the route takes them, and dropped where given up", async () => {
	const answer = { lines_in_file: 0 };
	const got: unknown[] = [];
	const calls = await asked(
		() => Promise.resolve(answer),
		async () => {
			got.push(
				await readText(3, { ref: "a" }),
				await readText(3, { ref: "a", only: false, whole: false }),
				await readText(3, {
					ref: "a",
					from: 7,
					limit: 10_000,
					find: "loss",
					near: 2_000_000,
					only: true,
					whole: true,
				}),
			);
		},
	);
	const call = (query: object) => [
		"workspace_read",
		{ read: "text", projectId: 3, query },
	];
	expect(calls).toEqual([
		call({ ref: "a" }),
		call({ ref: "a" }),
		call({
			ref: "a",
			from: 7,
			limit: 10_000,
			find: "loss",
			near: 2_000_000,
			only: 1,
			whole: 1,
		}),
	]);
	expect(got).toEqual(Array(3).fill(answer));
	const given = new AbortController();
	let caught: unknown;
	const during = await asked(
		() => {
			given.abort();
			return Promise.resolve(answer);
		},
		async () => {
			caught = await readText(3, { ref: "a" }, given.signal).catch(
				(error) => (error as Error).name,
			);
		},
	);
	expect([caught, during.length]).toEqual(["AbortError", 1]);
});

test("the arrays of a file and one of them are asked as the routes take them", async () => {
	const answer = { arrays: [] };
	const got: unknown[] = [];
	const calls = await asked(
		() => Promise.resolve(answer),
		async () => {
			got.push(
				await readArrays(3, "a"),
				await readArray(3, { ref: "a" }),
				await readArray(3, {
					ref: "a",
					name: "layer.0",
					at: [3, 0],
					from: 400,
					limit: 1000,
					left: 7,
					across: 200,
				}),
				await readArray(3, { ref: "a", summary: false }),
				await readArray(3, { ref: "a", summary: true }),
				await readArray(3, {
					ref: "a",
					limit: 1280,
					across: 5120,
					down: 10,
					along: 40,
				}),
			);
		},
	);
	const call = (read: string, query: object) => [
		"workspace_read",
		{ read, projectId: 3, query },
	];
	expect(calls).toEqual([
		call("arrays", { ref: "a" }),
		call("array", { ref: "a" }),
		call("array", {
			ref: "a",
			name: "layer.0",
			at: "3,0",
			from: 400,
			limit: 1000,
			left: 7,
			across: 200,
		}),
		// values at once is asked for as 0; to wait for the summary is what goes unsaid
		call("array", { ref: "a", summary: 0 }),
		call("array", { ref: "a" }),
		call("array", {
			ref: "a",
			limit: 1280,
			across: 5120,
			down: 10,
			along: 40,
		}),
	]);
	expect(got).toEqual(Array(6).fill(answer));
	for (const read of [
		(signal: AbortSignal) => readArrays(3, "a", signal),
		(signal: AbortSignal) => readArray(3, { ref: "a" }, signal),
	]) {
		const given = new AbortController();
		let caught: unknown;
		const during = await asked(
			() => {
				given.abort();
				return Promise.resolve(answer);
			},
			async () => {
				caught = await read(given.signal).catch(
					(error) => (error as Error).name,
				);
			},
		);
		expect([caught, during.length]).toEqual(["AbortError", 1]);
		const before = await asked(
			() => Promise.resolve(answer),
			async () => {
				await expect(read(given.signal)).rejects.toThrow();
			},
		);
		expect(before).toHaveLength(0);
	}
});

test("the sequences of a file and a motif in them are asked as the routes take them", async () => {
	const answer = { rows: [] };
	const got: unknown[] = [];
	const calls = await asked(
		() => Promise.resolve(answer),
		async () => {
			got.push(
				await readSequences(3, { ref: "a" }),
				await readSequences(3, {
					ref: "a",
					from: 400,
					limit: 100,
					left: 1_000_000,
					across: 60,
					find: "RNA 1",
				}),
				await findInSequences(3, { ref: "a", what: "GGNNYA" }),
				await findInSequences(3, { ref: "a", what: "GG", both: false }),
				await findInSequences(3, {
					ref: "a",
					what: "GG",
					nth: 3,
					both: true,
					after: "3:120",
					until: "3:400",
					limit: 1000,
				}),
				// more than the service takes: enough of it for the service to say so
				await findInSequences(3, { ref: "a", what: "A".repeat(20_000) }),
			);
		},
	);
	const call = (read: string, query: object) => [
		"workspace_read",
		{ read, projectId: 3, query },
	];
	expect(calls).toEqual([
		call("sequences", { ref: "a" }),
		call("sequences", {
			ref: "a",
			from: 400,
			limit: 100,
			left: 1_000_000,
			across: 60,
			find: "RNA 1",
		}),
		call("sequences/find", { ref: "a", what: "GGNNYA" }),
		call("sequences/find", { ref: "a", what: "GG" }),
		call("sequences/find", {
			ref: "a",
			what: "GG",
			nth: 3,
			both: 1,
			after: "3:120",
			until: "3:400",
			limit: 1000,
		}),
		call("sequences/find", { ref: "a", what: "A".repeat(5001) }),
	]);
	expect(got).toEqual(Array(6).fill(answer));
	const given = new AbortController();
	given.abort();
	const before = await asked(
		() => Promise.resolve(answer),
		async () => {
			await expect(
				readSequences(3, { ref: "a" }, given.signal),
			).rejects.toThrow();
			await expect(
				findInSequences(3, { ref: "a", what: "GG" }, given.signal),
			).rejects.toThrow();
		},
	);
	expect(before).toHaveLength(0);
});

// The type checker reads this one: an expected error that does not come fails `tsc`.
test("a list is asked only as the route takes it", () => {
	const taken: ListQuery[] = [
		{ kind: "record", dataset: 1 },
		{ kind: "artifact" },
		{ kind: "artifact", experiment: 1 },
		{ kind: "dataset", after: 1, limit: 2 },
	];
	const refused: ListQuery[] = [
		// @ts-expect-error records are those of a dataset
		{ kind: "record" },
		// @ts-expect-error only records have a dataset
		{ kind: "artifact", dataset: 1 },
		// @ts-expect-error only artifacts are listed by experiment
		{ kind: "dataset", experiment: 1 },
		// @ts-expect-error only artifacts are listed by experiment
		{ kind: "record", dataset: 1, experiment: 1 },
	];
	expect([taken.length, refused.length]).toEqual([4, 4]);
});

for (const [what, rejection, status, detail] of [
	[
		"the service's",
		{ status: 404, code: null, detail: "It is not there", record: null },
		404,
		"It is not there",
	],
	[
		"Tauri's own",
		"command workspace_read not found",
		null,
		"command workspace_read not found",
	],
] as const)
	test(`${what} refusal reaches the caller as data, asked once`, async () => {
		let caught: unknown;
		const calls = await asked(
			() => Promise.reject(rejection),
			async () => {
				caught = await readResource(3, "a").catch((error) => error);
			},
		);
		expect(caught).toBeInstanceOf(ReadRefusal);
		const { message } = caught as ReadRefusal;
		expect({ ...(caught as ReadRefusal), message }).toMatchObject({
			status,
			detail,
			message: detail,
		});
		expect(calls).toHaveLength(1);
	});
