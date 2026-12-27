// The agent's words, drawn (docs/design/workspace-interaction.md, section 3, "Prose"). What they say is read by `markdown.ts`; what
// stands here is only elements of React with text in them, so nothing that an agent writes can become a part of the page.
import { Check, Copy, TriangleAlert, WrapText } from "lucide-react";
import {
	createElement,
	Fragment,
	memo,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button, growingButton } from "@/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { type Block, type Inline, pieces } from "../markdown";
import { AgentCommand, AgentText, agentWords } from "./AgentText";

export type MarkdownProps = {
	/** As the agent wrote it. */
	children: string;
	/** More of it is on its way: what stands open at its end is drawn as if it were closed there. */
	live?: boolean;
	/** The level of the heading that it stands under: the headings in it are below that. */
	under?: number;
};

export function Markdown({ children, live = false, under = 3 }: MarkdownProps) {
	const all = useMemo(() => pieces(children, live), [children, live]);
	return all.map(({ block, text }, at) => (
		<Piece
			// biome-ignore lint/suspicious/noArrayIndexKey: see `Blocks`
			key={at}
			text={text}
			open={live && at === all.length - 1}
			under={under}
		>
			{block}
		</Piece>
	));
}

/** A block goes by its text: one that stands as it stood is not drawn again while more is written below it. */
const Piece = memo(
	({
		under,
		children,
	}: {
		text: string;
		/** More of it may come. */
		open: boolean;
		under: number;
		children: Block;
	}) => drawn(children, under, false),
	(before, now) =>
		before.text === now.text &&
		before.open === now.open &&
		before.under === now.under,
);

// A text that is read again and again as it grows has its parts in the same places: their numbers are their keys.
function Blocks({
	under,
	tight = false,
	children,
}: {
	under: number;
	/** The items of a list without empty lines: their words are no paragraphs of their own. */
	tight?: boolean;
	children: readonly Block[];
}) {
	return children.map((block, at) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: see above
		<Fragment key={at}>{drawn(block, under, tight)}</Fragment>
	));
}

function drawn(block: Block, under: number, tight: boolean): ReactNode {
	switch (block.kind) {
		case "paragraph":
			return tight ? (
				<Words>{block.of}</Words>
			) : (
				<p>
					<Words>{block.of}</Words>
				</p>
			);
		case "heading":
			return createElement(
				`h${Math.min(6, under + block.level)}`,
				{ "data-level": block.level },
				<Words>{block.of}</Words>,
			);
		case "rule":
			return <hr />;
		case "quote":
			return (
				<blockquote>
					<Blocks under={under}>{block.of}</Blocks>
				</blockquote>
			);
		case "code":
			return (
				<Code language={block.language} open={block.open}>
					{block.text}
				</Code>
			);
		case "table":
			return <Table table={block} />;
		case "list": {
			const items = block.items.map(({ done, of }, at) => (
				<li
					// biome-ignore lint/suspicious/noArrayIndexKey: see above
					key={at}
					data-task={done === undefined ? undefined : ""}
				>
					{done !== undefined && <Box done={done} />}
					<Blocks under={under} tight={!block.loose}>
						{of}
					</Blocks>
				</li>
			));
			return block.start === undefined ? (
				<ul>{items}</ul>
			) : (
				<ol start={block.start}>{items}</ol>
			);
		}
	}
}

/** What an agent ticked. It is no control: nobody ticks it here. */
function Box({ done }: { done: boolean }) {
	return (
		<span data-slot="task-box" className="task-box">
			{done && <Check aria-hidden />}
			<span className="sr-only">{done ? "Done: " : "Not done: "}</span>
		</span>
	);
}

function Words({ children }: { children: readonly Inline[] }) {
	return children.map((one, at) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: see `Blocks`
		<Fragment key={at}>{word(one)}</Fragment>
	));
}

function word(one: Inline): ReactNode {
	switch (one.kind) {
		case "text":
			return (
				<AgentText prose grows>
					{one.text}
				</AgentText>
			);
		case "code":
			return (
				<code>
					<AgentText prose grows>
						{one.text}
					</AgentText>
				</code>
			);
		case "break":
			return <br />;
		case "strong":
		case "em":
		case "del":
			return createElement(one.kind, null, <Words>{one.of}</Words>);
		case "link":
			return (
				<Link to={one.to} picture={one.picture}>
					{one.of}
				</Link>
			);
	}
}

/** The words alone, as they are read. */
const wordsOf = (all: readonly Inline[]): string =>
	all
		.map((one) =>
			"text" in one ? one.text : one.kind === "break" ? " " : wordsOf(one.of),
		)
		.join("");

/** An address in the words of a link. "umap.py" and "README.md" are files, though there are countries with these names. */
const NAMES_A_PLACE =
	/(?:https?:\/\/|\bwww\.)([^\s/?#]+)|\b((?:[a-z\d-]+\.)+(?:com|org|net|edu|gov|int|info|io|ai|eu|uk|ac|de|fr|ch|cn|jp))\b(?!\.[a-z\d])/i;
const plainHost = (host: string) =>
	host
		.toLowerCase()
		.replace(/^.*@/, "")
		.replace(/^www\./, "")
		.replace(/:\d*$/, "");

/** Where an address leads, and the place that its words name instead, if they do. */
export function leadsTo(to: string, words: string) {
	const url = /^https?:/i.test(to) && URL.canParse(to) ? new URL(to) : null;
	/** Of a page, or of who gets a mail. */
	const place = url?.host ?? /^mailto:[^@?]*@([^?]+)/i.exec(to)?.[1];
	const [, first, second] = NAMES_A_PLACE.exec(words) ?? [];
	const says = first ?? second;
	const named = says && plainHost(says);
	return {
		host: url?.host,
		/** "rcsb.org" for a link that leads to a part of rcsb.org is no other place. */
		says:
			named && !(place && `.${plainHost(place)}`.endsWith(`.${named}`))
				? says
				: undefined,
	};
}

/**
 * Where a link leads is told before anyone goes there: the words of it are the agent's, and can name another place. A press shows
 * the address, whole, to be read and copied. Nothing opens by itself, and Studio does not open it (not built yet).
 */
function Link({
	to,
	picture = false,
	children,
}: {
	to: string;
	picture?: boolean;
	children: readonly Inline[];
}) {
	const [copied, copy] = useCopy();
	// "C:\\data" is a path: no address has one letter before its colon.
	const web = /^[a-z][a-z\d+.-]+:/i.test(to);
	const { host, says } = leadsTo(to, wordsOf(children));
	const what = web ? "Address" : "File";
	return (
		<Popover>
			<Tooltip content={<span className="break-all">{agentWords(to)}</span>}>
				<PopoverTrigger asChild>
					<button type="button" data-slot="prose-link" className="prose-link">
						{picture && "Picture: "}
						<Words>{children}</Words>
					</button>
				</PopoverTrigger>
			</Tooltip>
			<PopoverContent
				aria-label={what}
				collisionPadding={8}
				className="w-max max-w-[min(360px,calc(100vw-24px))] px-3 py-2.5 text-sm"
			>
				<p className="text-xs text-quiet">
					{host ? (
						<>
							Leads to <strong className="text-chalk">{host}</strong>
						</>
					) : web ? (
						"Address"
					) : (
						"File, as the agent names it"
					)}
					{picture && ". A picture: Studio does not load it."}
				</p>
				<p
					data-slot="prose-link-to"
					className="mt-0.5 max-h-40 overflow-y-auto break-all font-mono text-xs/[18px] text-chalk select-text"
				>
					<AgentText>{to}</AgentText>
				</p>
				{says && (
					<p
						data-slot="prose-link-says"
						className="mt-1.5 flex gap-1.5 text-sm/[1.4] text-chalk"
					>
						<TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
						<span>
							Its words name another place:{" "}
							<span className="break-all">{agentWords(says)}</span>
						</span>
					</p>
				)}
				<button
					type="button"
					onClick={() => copy(to)}
					className={cn(growingButton({ size: "sm" }), "mt-2")}
				>
					{copied === "copied"
						? "Copied"
						: copied === "failed"
							? "Could not be copied"
							: `Copy ${web ? "address" : "path"}`}
				</button>
			</PopoverContent>
		</Popover>
	);
}

/** What stands above code and a table: what it is, and what can be done with it. */
function Bar({ name, children }: { name: ReactNode; children?: ReactNode }) {
	return (
		<div className="prose-bar">
			<span className="min-w-0 truncate">{name}</span>
			{children && <span className="flex shrink-0">{children}</span>}
		</div>
	);
}

/** Copy, which says what became of it. */
function CopyButton({ label, text }: { label: string; text: () => string }) {
	const [copied, copy] = useCopy();
	const said =
		copied && (copied === "failed" ? "Could not be copied" : "Copied");
	return (
		<>
			<Tooltip content={said ?? label}>
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={label}
					onClick={() => copy(text())}
				>
					{copied === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
				</Button>
			</Tooltip>
			<span role="status" className="sr-only">
				{said}
			</span>
		</>
	);
}

function Code({
	language,
	open,
	children,
}: {
	language?: string;
	/** It is being written: half of it is nothing to copy. */
	open?: boolean;
	children: string;
}) {
	const [wraps, setWraps] = useState(false);
	/** A line of it is longer than the panel is wide. */
	const [long, setLong] = useState(false);
	return (
		<div data-slot="prose-code" className="prose-code">
			<Bar name={language ? <AgentText prose>{language}</AgentText> : "Code"}>
				{!open && (
					<>
						{(long || wraps) && (
							<Tooltip content={wraps ? "Do not wrap lines" : "Wrap lines"}>
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label="Wrap lines"
									aria-pressed={wraps}
									className="aria-pressed:bg-fill-hover aria-pressed:text-chalk"
									onClick={() => setWraps(!wraps)}
								>
									<WrapText aria-hidden />
								</Button>
							</Tooltip>
						)}
						<CopyButton label="Copy code" text={() => children} />
					</>
				)}
			</Bar>
			<Wide
				name={language ? `Code: ${agentWords(language)}` : "Code"}
				onWide={setLong}
			>
				{wraps ? (
					<pre data-wraps="">
						<AgentCommand>{children}</AgentCommand>
					</pre>
				) : (
					<pre>
						<AgentText grows>{children}</AgentText>
					</pre>
				)}
			</Wide>
		</div>
	);
}

/** With a tab between two cells, as a spreadsheet takes it. */
const asCells = ({ head, rows }: Pick<TableBlock, "head" | "rows">) =>
	[head, ...rows]
		.map((row) =>
			row.map((cell) => wordsOf(cell).replace(/\s+/g, " ").trim()).join("\t"),
		)
		.join("\n");

type TableBlock = Extract<Block, { kind: "table" }>;
function Table({ table }: { table: TableBlock }) {
	const { align, head, rows, open } = table;
	const at = (i: number) => ({ textAlign: align[i] ?? "left" }) as const;
	return (
		<div data-slot="prose-table" className="prose-table">
			<Bar name="Table">
				{!open && <CopyButton label="Copy table" text={() => asCells(table)} />}
			</Bar>
			<Wide name="Table">
				<table>
					<thead>
						<tr>
							{head.map((cell, i) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: see `Blocks`
								<th key={i} scope="col" style={at(i)}>
									<Words>{cell}</Words>
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{rows.map((row, n) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: see `Blocks`
							<tr key={n}>
								{row.map((cell, i) => (
									// biome-ignore lint/suspicious/noArrayIndexKey: see `Blocks`
									<td key={i} style={at(i)}>
										<Words>{cell}</Words>
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</Wide>
		</div>
	);
}

/** What can be wider than the panel: it scrolls by itself, and is a stop for the keyboard only while there is something to scroll. */
function Wide({
	name,
	onWide,
	children,
}: {
	name: string;
	/** Told whether there is something to scroll. */
	onWide?: (wide: boolean) => void;
	children: ReactNode;
}) {
	const box = useRef<HTMLDivElement>(null);
	/** On which sides there is more. */
	const [more, setMore] = useState<"" | "left" | "right" | "both">("");
	const look = useCallback(() => {
		const el = box.current;
		if (!el) return;
		const left = el.scrollLeft > 1;
		const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 1;
		setMore(left && right ? "both" : left ? "left" : right ? "right" : "");
		onWide?.(left || right);
	}, [onWide]);
	useLayoutEffect(() => {
		const el = box.current;
		if (!el) return;
		look();
		const observer = new ResizeObserver(look);
		for (const one of [el, ...el.children]) observer.observe(one);
		return () => observer.disconnect();
		// The code is another element when its lines wrap.
	});
	return (
		// The ring stands round it: within it, it would fade where the text does.
		<div className="prose-edge">
			{/* biome-ignore lint/a11y/useSemanticElements: it is a few words that scroll, not a set of fields */}
			<div
				ref={box}
				role="group"
				aria-label={name}
				tabIndex={more ? 0 : undefined}
				data-more={more || undefined}
				onScroll={look}
				className="prose-wide overflow-x-auto"
			>
				{children}
			</div>
		</div>
	);
}

/** What became of the last press on Copy, for two seconds. */
function useCopy() {
	const [state, setState] = useState<"copied" | "failed">();
	const timer = useRef<number>(undefined);
	useEffect(() => () => window.clearTimeout(timer.current), []);
	const copy = async (text: string) => {
		try {
			await navigator.clipboard.writeText(text);
			setState("copied");
		} catch {
			setState("failed");
		}
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => setState(undefined), 2000);
	};
	return [state, copy] as const;
}
