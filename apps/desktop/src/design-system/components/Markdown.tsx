// The agent's words, drawn (docs/design/workspace-interaction.md, section 3, "Prose"). What they say is read by `markdown.ts`; what
// stands here is only elements of React with text in them, so nothing that an agent writes can become a part of the page.
import { Check, TriangleAlert, WrapText } from "lucide-react";
import {
	createElement,
	Fragment,
	memo,
	type ReactNode,
	useCallback,
	useContext,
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
import {
	fileOf,
	isOurs,
	leadsTo,
	type TableBlock,
	tableAsCells,
	tableAsHtml,
	wordsOf,
} from "../markdownCopy";
import { AgentCommand, AgentText, agentWords } from "./AgentText";
import { WITH_AFTER, WITH_BEFORE } from "./beside";
import { Cite, LooksUpContext } from "./Cited";
import { CopyButton, useCopy } from "./CopyButton";
import { tableSaid } from "./saying";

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
	}) => drawn(children, under),
	(before, now) =>
		before.text === now.text &&
		before.open === now.open &&
		before.under === now.under,
);

// A text that is read again and again as it grows has its parts in the same places: their numbers are their keys.
function Blocks({
	under,
	children,
}: {
	under: number;
	children: readonly Block[];
}) {
	return children.map((block, at) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: see above
		<Fragment key={at}>{drawn(block, under)}</Fragment>
	));
}

function drawn(block: Block, under: number): ReactNode {
	switch (block.kind) {
		case "paragraph":
			return (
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
					<Blocks under={under}>{of}</Blocks>
				</li>
			));
			// An empty line that comes later makes room between the items, and must not make others of them: words in them can be marked.
			const tight = block.loose ? undefined : "";
			return block.start === undefined ? (
				<ul data-tight={tight}>{items}</ul>
			) : (
				<ol data-tight={tight} start={block.start}>
					{items}
				</ol>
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

/** A text in the signs that stand with the link before it, those with the link after it, and the rest. */
function besideLinks(text: string, before?: Inline, after?: Inline) {
	const closes = (before?.kind === "link" && WITH_BEFORE.exec(text)?.[0]) || "";
	const rest = text.slice(closes.length);
	const opens = (after?.kind === "link" && WITH_AFTER.exec(rest)?.[0]) || "";
	return { closes, opens, rest: rest.slice(0, rest.length - opens.length) };
}

function Words({ children }: { children: readonly Inline[] }) {
	const beside = children.map((one, at) =>
		one.kind === "text"
			? besideLinks(one.text, children[at - 1], children[at + 1])
			: undefined,
	);
	return children.map((one, at) => {
		// A line can end on each side of a button: "(" and a full stop would stand alone. The span is there also without them, since the
		// rest may not have been written yet.
		const drawn =
			one.kind === "link" ? (
				<span data-slot="prose-beside">
					{beside[at - 1]?.opens}
					{word(one)}
					{beside[at + 1]?.closes}
				</span>
			) : (
				word(
					one.kind === "text" ? { ...one, text: beside[at]?.rest ?? "" } : one,
				)
			);
		// biome-ignore lint/suspicious/noArrayIndexKey: see `Blocks`
		return <Fragment key={at}>{drawn}</Fragment>;
	});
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
		case "link": {
			const link = (
				<Link to={one.to} picture={one.picture}>
					{one.of}
				</Link>
			);
			return isOurs(one.to) ? (
				<Cite to={one.to} words={wordsOf(one.of)} link={link}>
					<Words>{one.of}</Words>
				</Cite>
			) : (
				link
			);
		}
	}
}

const SHORT = 160;
/**
 * Where a link leads is told before anyone goes there: the words of it are the agent's, and can name another place. A press shows
 * the address, whole, to be read and copied. Nothing opens by itself, and Studio does not open it (not built yet).
 */
function Link({
	to: address,
	picture = false,
	className = "prose-link",
	children,
}: {
	to: string;
	picture?: boolean;
	className?: string;
	children: readonly Inline[];
}) {
	const [copied, copy] = useCopy();
	const file = fileOf(address);
	const to = file ?? address;
	/** Its address says nothing to a person, nor can it be used anywhere else. */
	const isUntold = !file && isOurs(address);
	// "C:\\data" is a path: no address has one letter before its colon.
	const web = !isOurs(address) && /^[a-z][a-z\d+.-]+:/i.test(to);
	const { host, says: named } = leadsTo(address, wordsOf(children));
	// "Figure-1.ai" reads as a place, and is the file's own name.
	const says =
		named && file?.toLowerCase().includes(named.toLowerCase())
			? undefined
			: named;
	const what = isUntold ? "Link" : web ? "Address" : "File";
	/** In the tip too: whoever reads it there need not press to be warned. */
	const warning = says && (
		<span data-slot="prose-link-says" className="mt-1.5 flex gap-1.5">
			<TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
			<span>
				The text says <span className="break-all">{agentWords(says)}</span>, but
				this leads elsewhere.
			</span>
		</span>
	);
	/** Studio's own words come first: what the agent wrote after them is an address or a name, whatever it says. */
	const leads = isUntold ? (
		"Studio cannot tell yet what this is."
	) : host ? (
		<>
			Leads to <strong className="break-all text-chalk">{host}</strong>
		</>
	) : web ? (
		"Address"
	) : (
		"File, as the agent names it"
	);
	/** As much of it as a tip has room for. All of it is there after a press. */
	const short = to.length > SHORT ? `${to.slice(0, SHORT)}…` : to;
	/** Of who gets a mail it is the address alone that is of use elsewhere. */
	const taken = /^mailto:/i.test(to)
		? to.replace(/^mailto:/i, "").replace(/\?.*$/, "")
		: to;
	return (
		<Popover>
			<Tooltip
				content={
					<span>
						{leads}
						{!isUntold && !(host && short === `https://${host}`) && (
							<span className="block break-all text-quiet">
								{agentWords(short)}
							</span>
						)}
						{warning}
					</span>
				}
			>
				<PopoverTrigger asChild>
					<button type="button" data-slot="prose-link" className={className}>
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
					{leads}
					{picture && ". A picture: Studio does not load it."}
				</p>
				{!isUntold && (
					<p
						data-slot="prose-link-to"
						className="mt-0.5 max-h-40 overflow-y-auto break-all font-mono text-xs/[18px] text-chalk select-text"
					>
						<AgentText>{to}</AgentText>
					</p>
				)}
				{warning && <p className="text-sm/[1.4] text-chalk">{warning}</p>}
				{!isUntold && (
					<>
						<button
							type="button"
							onClick={() => copy(taken)}
							className={cn(growingButton({ size: "sm" }), "mt-2")}
						>
							{copied === "copied"
								? "Copied"
								: copied === "failed"
									? "Could not be copied"
									: `Copy ${web ? "address" : "path"}`}
						</button>
						<span role="status" className="sr-only">
							{copied &&
								(copied === "failed" ? "Could not be copied" : "Copied")}
						</span>
					</>
				)}
			</PopoverContent>
		</Popover>
	);
}

/** The same for words of Studio's own that lead to a page. */
export const PageLink = ({
	to,
	children,
}: {
	to: string;
	children: string;
}) => (
	<Link
		to={to}
		className="rounded-[3px] text-left underline decoration-outline decoration-1 underline-offset-3 hover:text-chalk aria-expanded:text-chalk"
	>
		{[{ kind: "text", text: children }]}
	</Link>
);

/** What stands above code and a table: what it is, and what can be done with it. */
function Bar({ name, children }: { name?: ReactNode; children?: ReactNode }) {
	return (
		<div className="prose-bar">
			<span className="min-w-0 flex-1 truncate">{name}</span>
			{children && <span className="flex shrink-0">{children}</span>}
		</div>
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
									className="aria-pressed:bg-fill-hover aria-pressed:text-chalk forced-colors:aria-pressed:border"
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

function Table({ table }: { table: TableBlock }) {
	const { align, head, rows, open } = table;
	const at = (i: number) => ({ textAlign: align[i] ?? "left" }) as const;
	const looksUp = useContext(LooksUpContext);
	const said = () => tableSaid(table, (uri) => looksUp?.known(uri));
	return (
		<div data-slot="prose-table" className="prose-table">
			<Bar>
				{!open && (
					<CopyButton
						label="Copy table"
						text={() => tableAsCells(said())}
						html={() => tableAsHtml(said())}
					/>
				)}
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
								{/* One for all that are not there: a wide table with short rows would have more of them than letters. */}
								{row.length < head.length && (
									<td colSpan={head.length - row.length} />
								)}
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
				// To the ends of its lines, and not to those of all that was said.
				onKeyDown={(event) => {
					const { key, currentTarget: el, target } = event;
					if (target !== el || !more || (key !== "Home" && key !== "End"))
						return;
					if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
						return;
					event.preventDefault();
					el.scrollLeft = key === "Home" ? 0 : el.scrollWidth;
				}}
				onScroll={look}
				className="prose-wide overflow-x-auto"
			>
				{children}
			</div>
		</div>
	);
}
