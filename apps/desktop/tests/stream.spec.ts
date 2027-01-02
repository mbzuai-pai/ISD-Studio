import { expect, test } from "@playwright/test";
import { installFixture } from "../src/fixture/runtime";
import { MODULES } from "./components-page";

// The window's side of the shell's stream relay (src/stream.ts), against the fixture's
// stand-in for the shell. The relay itself is tested in src-tauri/src/stream.rs.

test("a stream's events reach whoever opened it, until it is closed", async ({
	page,
}) => {
	await page.addInitScript(installFixture, {});
	await page.goto(`${MODULES}/`);
	const heard = await page.evaluate(async (path) => {
		const { openStream } = (await import(
			/* @vite-ignore */ path
		)) as typeof import("../src/stream");
		const shell = (
			window as unknown as {
				__isdStreams: {
					opened(): { stream: number; projectId: number; query: unknown }[];
					send(stream: number, event: string, data: unknown, id: string): void;
				};
			}
		).__isdStreams;
		const first: unknown[] = [];
		const second: unknown[] = [];
		const closeFirst = await openStream(
			"events",
			{ projectId: 1, query: { after: 0 } },
			(event) => first.push([event.event, event.id, event.data]),
		);
		const closeSecond = await openStream("events", { projectId: 2 }, (event) =>
			second.push([event.event, event.id, event.data]),
		);
		const opened = shell.opened();
		shell.send(opened[0].stream, "revision", { rev: 1 }, "1");
		shell.send(opened[1].stream, "revision", { rev: 7 }, "7");
		await closeFirst();
		shell.send(opened[0].stream, "revision", { rev: 2 }, "2");
		await closeSecond();
		return { opened, first, second, left: shell.opened() };
	}, "/src/stream.ts");
	expect(heard.opened.map((s) => [s.projectId, s.query])).toEqual([
		[1, { after: 0 }],
		[2, undefined],
	]);
	expect(heard.first).toEqual([["revision", "1", { rev: 1 }]]);
	expect(heard.second).toEqual([["revision", "7", { rev: 7 }]]);
	expect(heard.left).toEqual([]);
});
