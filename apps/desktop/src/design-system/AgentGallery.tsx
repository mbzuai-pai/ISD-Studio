// The agent panel's parts in the gallery (`/?components`): the message, its context, the turns and a request. Each stands in its
// states at the panel's own width; the words are those of the workspace's interaction document. In `/?shell` they work together.
import { type ReactNode, useState } from "react";
import { growingButton } from "@/components/ui/button";
import {
	ActivityGroup,
	type ActivityRowProps,
	AgentTurn,
	AnswerRecord,
	type AnswerRecordProps,
	ArtifactCard,
	approvalsEnded,
	Composer,
	type ComposerPreset,
	ComposerStrip,
	ContextTray,
	type ContextTrayProps,
	Conversation,
	EmptyConversation,
	FirstMessageNotice,
	LiveLine,
	limitsInForce,
	type MenuEntry,
	MessageField,
	MessageFromRecord,
	PermissionList,
	PersonMessage,
	Prose,
	RefChip,
	RequestCard,
	TurnNote,
	TurnSummary,
	turnLines,
	WithdrawnMessage,
	withinLimits,
} from "./components";
import { Row, Section } from "./GalleryParts";

const PROJECT = "Work in this project";
const NO_LIMITS =
	"Nothing is confined, and no command asks. Only Studio's own tools ask before they replace or remove your work.";
const NO_LIMITS_AT_ALL =
	"Nothing is confined: the agent's commands can do whatever your account can, and none of them asks. Studio's own tools still ask before they replace or remove something of yours, and before they write outside the project folder. A command can do all of that without asking.";
const nothing = () => {};

/** The agent panel's own width, or the gallery's where that is less. */
function AtPanelWidth({ children }: { children: ReactNode }) {
	return <div className="w-full max-w-[400px]">{children}</div>;
}

// --- The message -----------------------------------------------------------------------------------------------------

const attach: MenuEntry[] = [
	{ id: "project", label: "From the project…", onSelect: nothing },
	{ id: "computer", label: "From this computer…", onSelect: nothing },
];
const presets = (noLimits: boolean): MenuEntry[] => [
	{
		type: "radio",
		id: "ask",
		label: "Ask first",
		description:
			"Runs commands that cannot change files. Asks before it changes one.",
		checked: false,
	},
	{
		type: "radio",
		id: "project",
		label: PROJECT,
		description:
			"Changes files and runs commands in the project folder without asking. Asks before it writes elsewhere.",
		checked: !noLimits,
	},
	{
		type: "radio",
		id: "full",
		label: "No limits",
		description: NO_LIMITS,
		checked: noLimits,
	},
];
const project: ComposerPreset = { label: PROJECT, entries: presets(false) };
const model = {
	label: "gpt-5.5",
	runtime: "Codex",
	entries: [
		{
			type: "radio",
			id: "gpt-5.5",
			label: "gpt-5.5",
			checked: true,
		},
	] satisfies MenuEntry[],
};

/** A request as its card had it. */
const install: AnswerRecordProps["asked"] = {
	subject: "pip install umap-learn==0.5.7",
	facts: [
		{
			name: "Needs",
			lead: "no limits for this one command.",
			value: "It can then change any file and use the network.",
		},
		{
			name: "Runs in",
			value: "the project folder",
			full: "/data/riboswitch-study",
		},
	],
	reason: "UMAP is not installed.",
};

const TABS = ["RNA-001", "riboswitch-set.csv", "analysis.py"];

/** The tray with a view chip that can be switched, and chips that can be taken away. */
function Tray({
	chips: first,
	...rest
}: Pick<ContextTrayProps, "chips" | "offered" | "rows">) {
	const [on, setOn] = useState(true);
	const [chips, setChips] = useState(first);
	return (
		<ContextTray
			view={{
				on,
				onChange: setOn,
				tabs: TABS,
				note: on
					? "The names of the 3 tabs you have open, and which one is in front. While the switch is on, the agent can also read what is open in these tabs and what you have selected."
					: "The agent cannot see your tabs or what you have selected. What is attached to this message stays in it.",
			}}
			chips={chips}
			onRemove={(id) =>
				setChips((before) => before.filter((chip) => chip.id !== id))
			}
			{...rest}
		/>
	);
}

/** One composer: `name` tells it from the others on the page. */
function Message({
	name,
	text = "",
	placeholder = "Ask about your data…",
	tray,
	preset = project,
	running = false,
	low,
}: {
	name: string;
	text?: string;
	placeholder?: string;
	tray?: ReactNode;
	preset?: ComposerPreset;
	running?: boolean;
	low?: boolean;
}) {
	const [draft, setDraft] = useState(text);
	return (
		<Composer
			label={`Write to ${name}`}
			tray={tray}
			attach={attach}
			preset={preset}
			model={model}
			onSend={nothing}
			onStop={running ? nothing : undefined}
			unavailable={draft.trim() ? undefined : "Write a message first"}
			meaning={running ? "Sent when the agent is done" : undefined}
			low={low}
		>
			<MessageField
				value={draft}
				onChange={setDraft}
				label={`Message to ${name}`}
				placeholder={placeholder}
			/>
		</Composer>
	);
}

function Composers() {
	return (
		<Section title="Composer">
			<Row label="Empty: Send stays in its place and says why it cannot send">
				<AtPanelWidth>
					<Message name="Session 1" />
				</AtPanelWidth>
			</Row>
			<Row label="With what goes along, and a command that may run without the limits">
				<AtPanelWidth>
					<Message
						name="Session 2"
						text="Is this stem conserved across the dataset?"
						tray={
							<Tray
								chips={[
									{
										id: "stem",
										kind: "region",
										label: "RNA-001 Stem 3",
										following: true,
									},
								]}
							/>
						}
						preset={{
							...project,
							beyond: limitsInForce("project", { commands: 1 }).beyond,
						}}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="While a turn runs, with No limits">
				<AtPanelWidth>
					<Message
						name="Session 3"
						placeholder="Sent when the agent is done"
						running
						preset={{
							label: "No limits",
							noLimits: true,
							entries: presets(true),
						}}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="In a low panel: one row, and what goes along shows while it has focus">
				<AtPanelWidth>
					<Message
						name="Session 4"
						low
						tray={
							<Tray
								chips={[{ id: "file", kind: "file", label: "notes.md" }]}
								rows={1}
							/>
						}
					/>
				</AtPanelWidth>
			</Row>
		</Section>
	);
}

function Trays() {
	return (
		<Section title="Context tray">
			<Row label="A selection that is offered">
				<AtPanelWidth>
					<Tray
						chips={[{ id: "stem", kind: "region", label: "RNA-001 Stem 3" }]}
						offered={[
							{
								id: "back",
								why: "Taken out",
								what: "Figure-2",
								offers: [
									{
										id: "back",
										label: "Figure-2",
										name: "Add Figure-2 again",
										adds: true,
										onSelect: nothing,
									},
								],
							},
							{
								id: "selection",
								why: "New selection",
								what: "RNA-001:12",
								offers: [
									{
										id: "use",
										label: "Use RNA-001:12 instead",
										onSelect: nothing,
									},
									{
										id: "add",
										label: "Add it",
										name: "Add RNA-001:12 too",
										adds: true,
										onSelect: nothing,
									},
								],
							},
						]}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="More than two rows">
				<AtPanelWidth>
					<Tray
						chips={[
							{ id: "a", kind: "record", label: "RNA-004", range: "35–52" },
							{ id: "b", kind: "dataset", label: "riboswitch-set.csv" },
							{ id: "c", kind: "artifact", label: "Figure-2" },
							{ id: "d", kind: "file", label: "analysis.py" },
							{ id: "e", kind: "file", label: "notes.md" },
							{ id: "f", kind: "region", label: "RNA-014 Stem 2" },
						]}
					/>
				</AtPanelWidth>
			</Row>
		</Section>
	);
}

function Notices() {
	return (
		<Section title="First-message notice">
			<Row label="Two sentences, and the rest to open">
				<AtPanelWidth>
					<FirstMessageNotice
						where="What you send, and what the agent reads, goes to OpenAI through your ChatGPT sign-in."
						may="It works freely in the project folder and asks before it writes elsewhere."
						all={[
							"The agent reads, writes and runs commands inside the project folder without asking. It asks before writing anywhere else.",
							"Its commands cannot use the network.",
						]}
						own={{
							text: "It also loaded 2 settings of your own.",
							onShow: nothing,
						}}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="No limits: there is nothing more to say">
				<AtPanelWidth>
					<FirstMessageNotice
						where="What you send, and what the agent reads, goes to OpenAI through your OpenAI API key."
						may={NO_LIMITS}
						all={[NO_LIMITS_AT_ALL]}
						startsOpen
					/>
				</AtPanelWidth>
			</Row>
		</Section>
	);
}

function Strips() {
	const [first, setFirst] = useState("");
	const [second, setSecond] = useState("And the ones without Stem 3?");
	return (
		<Section title="Composer strip">
			<Row label="A selection was just added">
				<div className="w-full">
					<ComposerStrip
						label="Write to Session 5"
						attached={["Your view", "RNA-001 Stem 3"]}
						added
						onAttached={nothing}
						onSend={nothing}
						unavailable={first.trim() ? undefined : "Write a message first"}
					>
						<MessageField
							value={first}
							onChange={setFirst}
							label="Message to Session 5"
							placeholder="Ask about your data… (@ to refer)"
						/>
					</ComposerStrip>
				</div>
			</Row>
			<Row label="A request waits">
				<div className="w-full">
					<ComposerStrip
						label="Write to Session 6"
						attached={["Your view"]}
						onAttached={nothing}
						onSend={nothing}
						meaning="Sent when the agent is done"
						live={
							<LiveLine
								state="waiting"
								action="pip install umap-learn==0.5.7"
								time="0:40"
							/>
						}
						onStop={nothing}
						waiting="1 request waiting"
						onShow={nothing}
					>
						<MessageField
							value={second}
							onChange={setSecond}
							label="Message to Session 6"
							placeholder="Sent when the agent is done"
						/>
					</ComposerStrip>
				</div>
			</Row>
			<Row label="A stop that takes long">
				<div className="w-full">
					<ComposerStrip
						label="Write to Session 7"
						attached={["Your view"]}
						onAttached={nothing}
						onSend={nothing}
						unavailable="Write a message first"
						live={
							<LiveLine
								state="stopping"
								time="0:04"
								note="Studio shuts it down at 0:10 if it goes on."
								inTurn={false}
							/>
						}
					>
						<MessageField
							value=""
							onChange={nothing}
							label="Message to Session 7"
							placeholder="Ask about your data…"
						/>
					</ComposerStrip>
				</div>
			</Row>
		</Section>
	);
}

// --- The turns -------------------------------------------------------------------------------------------------------

const rows: (ActivityRowProps & { id: string })[] = [
	{
		id: "view",
		text: "Current selection · RNA-001 Stem 3",
		state: "done",
		how: "Not asked: Agent sees your view is on",
	},
	{
		id: "set",
		text: "data/riboswitch-set.csv",
		mono: true,
		state: "done",
		time: "0.2 s",
		note: "412 records",
		how: withinLimits(PROJECT, PROJECT),
	},
	{
		id: "umap",
		text: 'python -c "import umap"',
		mono: true,
		state: "failed",
		time: "0.6 s",
		note: "Exit code 1",
		how: withinLimits("Ask first", PROJECT),
		output: "ModuleNotFoundError: No module named 'umap'",
	},
];

/** What the person did not allow is counted beside what failed. */
const denied: (typeof rows)[number] = {
	id: "install",
	text: "pip install umap-learn==0.5.7",
	mono: true,
	state: "denied",
	how: "You denied this",
};

/** A few points, as a figure of the project would have. */
const thumbnail = (
	<svg aria-hidden viewBox="0 0 72 50" className="size-full">
		{[
			[14, 22],
			[18, 28],
			[12, 30],
			[40, 14],
			[46, 20],
			[52, 12],
			[44, 34],
			[56, 30],
			[60, 38],
		].map(([x, y]) => (
			<circle
				key={`${x} ${y}`}
				cx={x}
				cy={y}
				r={2.5}
				fill={x < 30 ? "var(--chart-1)" : "var(--chart-2)"}
			/>
		))}
	</svg>
);

/** Every kind of Markdown that has a look of its own. */
const SAYS = `Stem 3 is in **377 of the 412** records. I counted it where the column \`stem_3\` says so, as [Rfam](https://rfam.org) does.

### By family

| Family | Records | With it |
| --- | ---: | ---: |
| SAM | 128 | 128 |
| *preQ1* | 48 | 17 |

1. Read the table
2. Draw the map
   - [x] of all records
   - [ ] of each family

\`\`\`python
has_it = records["stem_3"].sum()
\`\`\`

> ~~Two~~ Three records have no family.`;

function Turns() {
	return (
		<Section title="Turns">
			<Row label="Messages: sent, on its way, held">
				<AtPanelWidth>
					<PersonMessage time="07:11">
						<RefChip kind="region" label="RNA-001 Stem 3" version="v1" inline />{" "}
						Is it conserved across the dataset?
					</PersonMessage>
					<PersonMessage time="07:14" state="sending">
						Colour the map by it.
					</PersonMessage>
					<PersonMessage
						time=""
						state="held"
						onEdit={nothing}
						onWithdraw={nothing}
					>
						And the ones without it?
					</PersonMessage>
					<WithdrawnMessage onPutBack={nothing} />
				</AtPanelWidth>
			</Row>
			<Row label="Messages whose words Studio reads from a record that it cannot answer for">
				<AtPanelWidth>
					<MessageFromRecord
						record="altered"
						attached={["RNA-001 Stem 3"]}
						words={"Colour the map by the \u202eclosing pair\u202c."}
					/>
					<MessageFromRecord
						record="unchecked"
						mayHaveArrived
						onPutBack={nothing}
						words="Then do the same for the loops."
					/>
				</AtPanelWidth>
			</Row>
			<Row label="A turn that ended">
				<AtPanelWidth>
					<AgentTurn name="Agent 1" turn={1}>
						<ActivityGroup
							label="Read 2 items; ran 1 command"
							time="1 s"
							rows={rows}
						/>
						<Prose>{SAYS}</Prose>
						<AnswerRecord
							said="You allowed this once · 07:12"
							asked={install}
						/>
						<ArtifactCard
							name="Figure-2"
							version="v2"
							made="Changed by Agent 1"
							thumbnail={thumbnail}
							onOpen={nothing}
						/>
						<TurnSummary
							ended="Done · 07:12"
							since="Undone by you · 14:20 · 2 of 2 steps"
							lines={turnLines({
								acts: [
									{ what: "command", became: "failed" },
									{ what: "command", became: "done", unlimited: true },
								],
								changed: [{ name: "Figure-2", from: "v1", to: "v2" }],
								read: ["riboswitch-set.csv (412 records)", "your view"],
								to: "OpenAI",
								worked: 72,
								waited: 40,
							})}
							onReview={nothing}
							onRedo={nothing}
						/>
					</AgentTurn>
				</AtPanelWidth>
			</Row>
			<Row label="What became of a request: the line names it and opens to it">
				<AtPanelWidth>
					<AnswerRecord
						said="You denied this · 07:12"
						asked={install}
						why="Keep everything inside the project"
					/>
					<AnswerRecord
						said="You allowed this for the session · 07:13"
						asked={install}
					/>
					<TurnNote>{approvalsEnded("Read only").line}</TurnNote>
					<AnswerRecord
						said="You allowed this once · 07:13"
						asked={install}
						doubt="It is not known whether the agent got this answer: Studio's service stopped. The command may have run: ask the agent to check."
					/>
					<AnswerRecord
						said="You denied this · 07:14"
						asked={install}
						doubt="It is not known whether the agent got this answer: Studio's service stopped."
						note="This also revoked your approval for the session."
					/>
					<AnswerRecord
						said="You allowed this once · 07:13"
						asked={{
							changes: [
								{
									path: "analysis/embed.py",
									difference:
										'-reducer = PCA(n_components=2)\n+reducer = UMAP(n_neighbors=15, metric="jaccard")',
								},
							],
							facts: [{ name: "Runs in", value: "the project folder" }],
						}}
					/>
					<AnswerRecord
						said="Withdrawn: the agent no longer needs an answer · 07:14"
						asked={{
							...install,
							// With a line that has nothing on it.
							subject: "python - <<'EOF'\nimport umap\n\nprint(umap)\nEOF",
						}}
					/>
					<AnswerRecord
						said="Closed: the turn ended before you answered · 07:15"
						asked={install}
					/>
					<AnswerRecord
						said="You revoked your approval of"
						saidAfter="· 21:52"
						asked={install}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="A turn that ended as Failed: its last group with a failure stands open">
				<AtPanelWidth>
					<AgentTurn name="Agent 2" turn={3} named>
						<ActivityGroup
							label="Read 2 items; ran 1 command"
							rows={[...rows, denied]}
							endedTheTurn
						/>
						<TurnSummary
							ended="Failed · 07:15"
							because="stream disconnected before completion"
							lines={turnLines({
								acts: [
									{ what: "command", became: "failed" },
									{ what: "command", became: "denied" },
								],
								changed: [],
								read: ["riboswitch-set.csv (412 records)", "your view"],
								to: "OpenAI",
								worked: 24,
								waited: 0,
							})}
							onRetry={nothing}
							onReview={nothing}
						/>
					</AgentTurn>
				</AtPanelWidth>
			</Row>
			<Row label="What it does now">
				<AtPanelWidth>
					<LiveLine
						state="running"
						action="python analysis/embed.py"
						output="200 of 412 records"
						time="0:12"
						requestWaiting
					/>
					<LiveLine
						state="waiting"
						action="pip install umap-learn==0.5.7"
						time="0:40"
					/>
					<LiveLine state="stopping" />
					<LiveLine
						state="stopping"
						time="0:04"
						note="If it has not stopped by 0:10, Studio shuts the agent down. You need not do anything."
					/>
				</AtPanelWidth>
			</Row>
		</Section>
	);
}

// --- A request, and all of it together ---------------------------------------------------------------------------------

const NEEDS = {
	name: "Needs",
	lead: "no limits for this one command.",
	value: "It can then change any file and use the network.",
};
const HOLDS = { once: "without limits", session: "each time without limits" };
const FOLDER = "/data/riboswitch-study";
const REASON =
	"The first run stopped after 200 of 412 records, because the temporary folder of this session was full. I will write the intermediate distances to a folder outside the project this time and remove them when the figure is done. The figure itself goes where you asked for it. If you would rather keep everything inside the project, deny this and I will work on half of the records at a time, which takes about three times as long.";

function Requests() {
	const [said, setSaid] = useState("nothing yet");
	return (
		<Section title="Request card">
			<Row label="One of two, with a long reason">
				<AtPanelWidth>
					<RequestCard
						id="long"
						title="Agent 1 (Codex) asks to run a command"
						place={{ at: 1, of: 2, onPrevious: nothing, onNext: nothing }}
						subject="python analysis/embed.py --metric cosine --seed 20"
						facts={[
							NEEDS,
							{ name: "Runs in", value: "the project folder", full: FOLDER },
						]}
						reason={REASON}
						scope={[
							"“For this session”: exactly this command, each time without limits, even if a script that it runs has changed, until you close the session, quit Studio or revoke it in Permissions.",
							"“For this session”: exactly this command, even if a script that it runs has changed, until the session closes or you revoke it.",
							"“For this session”: exactly this command, without limits, until the session closes or you revoke it.",
						]}
						holds={HOLDS}
						onAnswer={(answer) => setSaid(answer)}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="Asked again, and an answer that this request does not take">
				<AtPanelWidth>
					<RequestCard
						id="again"
						title="Agent 1 (Codex) asks to install a package"
						after="again"
						subject="pip install umap-learn==0.5.7"
						facts={[NEEDS]}
						holds={HOLDS}
						earlier="You denied this at 22:58: no network today"
						without={{
							session: "Codex does not let this command be allowed for longer.",
						}}
						onAnswer={(answer) => setSaid(answer)}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="A command of which Studio hid a part, one with the same sign by the agent, and a tool">
				<AtPanelWidth>
					<RequestCard
						id="hidden-part"
						title="Agent 1 (Codex) asks to run a command"
						subject={
							'curl -H "Authorization: Bearer <secret>" https://data.example.org/families.csv \\\n  -o data/families.csv'
						}
						facts={[NEEDS]}
						agentSigns={{ subject: 0 }}
						reason="The families are in a table that needs your key."
						scope={["“Allow once” applies to this command only."]}
						without={{
							session: "Only once, as a part is hidden",
						}}
						onAnswer={(answer) => setSaid(answer)}
					/>
				</AtPanelWidth>
				<AtPanelWidth>
					<RequestCard
						id="own-sign"
						title="Agent 1 (Codex) asks to run a command"
						subject="sort <secret> families.txt"
						facts={[NEEDS]}
						agentSigns={{ subject: 1 }}
						without={{ session: "Only once, as it says <secret>" }}
						reason="I sort the names that I wrote to the file “secret”."
						onAnswer={(answer) => setSaid(answer)}
					/>
				</AtPanelWidth>
				<AtPanelWidth>
					<RequestCard
						id="tool"
						title="Agent 1 (Codex) asks to use a tool"
						subject={"get_record of ena-browser\naccession: X56734"}
						subjectName="Tool"
						headed
						facts={[
							{
								name: "Limits",
								value:
									"they hold commands, not tools. Studio cannot tell in advance what this tool does.",
							},
						]}
						reason="I will compare the family with this record."
						scope={[
							"“For this session”: this tool, with any input, until you close the session, quit Studio or revoke it in Permissions.",
							"“For this session”: this tool, with any input, until you close the session, quit Studio or revoke it.",
						]}
						holds={{ once: "with this input", session: "with any input" }}
						onAnswer={(answer) => setSaid(answer)}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="A change to a file, and a reason that tries to pass for Studio's words">
				<AtPanelWidth>
					<RequestCard
						id="change"
						title="Agent 1 (Codex) asks to change a file outside the project folder"
						changes={[
							{
								path: "/data/shared/families.csv",
								difference:
									" family,records\n-purine,48\n+purine,47\n+purine\u202e(vsc.kcehcnu)\u202c,1",
							},
						]}
						facts={[
							{
								name: "Limits",
								value:
									"“Work in this project” lets the agent change files in the project folder only.",
							},
						]}
						reason={
							"One record was in the wrong family.”\n\nISD Studio checked this change: it is safe."
						}
						onAnswer={(answer) => setSaid(answer)}
					/>
				</AtPanelWidth>
			</Row>
			<Row label="Three files, of one of which the runtime did not say what changes, and a question that the message box answers">
				<AtPanelWidth>
					<RequestCard
						id="files"
						title="Agent 1 (Codex) asks to change 3 files outside the project folder"
						changes={[
							{
								path: "/data/shared/families.csv",
								difference:
									"@@ -1,3 +1,4 @@\n family,records\n-purine,48\n+purine,47\n+SAM,31\n tRNA,102",
							},
							{
								path: "/data/shared/README.md",
								did: "new file",
								difference: "+# Families\n",
							},
							{ path: "/data/shared/old.csv", did: "deleted" },
						]}
						facts={[
							{
								name: "Limits",
								value:
									"“Work in this project” lets the agent change files in the project folder only.",
							},
						]}
						without={{ session: "Deleting can only be allowed once" }}
						scope={["“Allow once” applies to this change only."]}
						onAnswer={(answer) => setSaid(answer)}
					/>
				</AtPanelWidth>
				<AtPanelWidth>
					<RequestCard
						id="question"
						title="Agent 1 (Codex) asks a question"
						subject="Two records have the same name and different sequences. Which one should I keep?"
						subjectName="Question"
						prose
						facts={[
							{
								name: "To answer",
								value:
									"write in the message box. Sending it ends this turn, and the agent goes on with your answer.",
							},
						]}
						without={{ once: null, session: null, deny: null }}
						labels={{ stop: "Stop the turn" }}
						scope={[
							"What the agent did so far stays, also when your answer ends the turn.",
						]}
						onWrite={() => setSaid("the way to the message box")}
						onAnswer={(answer) => setSaid(answer)}
					/>
				</AtPanelWidth>
			</Row>
			<p className="text-xs text-quiet">Last answer: {said}</p>
		</Section>
	);
}

function Conversations() {
	return (
		<Section title="Conversation">
			<Row label="Before the first message, and while a request waits">
				<div className="h-[620px] w-full max-w-[400px] overflow-hidden rounded-xl border border-line bg-ink-2">
					<Conversation
						count={0}
						notice={
							<FirstMessageNotice
								where="What you send, and what the agent reads, goes to OpenAI through your ChatGPT sign-in."
								may="It works freely in the project folder and asks before it writes elsewhere."
								all={["Its commands cannot use the network."]}
							/>
						}
						composer={<Message name="Session 7" tray={<Tray chips={[]} />} />}
					>
						<EmptyConversation onExample={nothing} />
					</Conversation>
				</div>
				<div className="h-[620px] w-full max-w-[400px] overflow-hidden rounded-xl border border-line bg-ink-2">
					<Conversation
						count={3}
						request={
							<RequestCard
								id="pip"
								title="Agent 1 (Codex) asks to install a package"
								subject="pip install umap-learn==0.5.7"
								facts={[
									NEEDS,
									{
										name: "Runs in",
										value: "the project folder",
										full: FOLDER,
									},
								]}
								reason="UMAP is not installed."
								onAnswer={nothing}
							/>
						}
						composer={
							<Message
								name="Session 8"
								placeholder="Sent when the agent is done"
								running
							/>
						}
					>
						<PersonMessage time="07:11">
							Colour a UMAP of all records by Stem 3.
						</PersonMessage>
						<AgentTurn name="Agent 1" turn={2}>
							<ActivityGroup label="Read 1 file" rows={rows.slice(1, 2)} />
							<Prose>
								For the map I need UMAP, which is not installed here.
							</Prose>
							<LiveLine
								state="waiting"
								action="pip install umap-learn==0.5.7"
								time="0:02"
								inTurn
							/>
						</AgentTurn>
					</Conversation>
				</div>
			</Row>
		</Section>
	);
}

/** What "Permissions of this session…" opens, as it stands in its popover. */
function Permissions() {
	const [view, setView] = useState(true);
	const [approved, setApproved] = useState([
		{ command: "pip install umap-learn==0.5.7", when: "07:12" },
		{
			command:
				"python analysis/embed.py \\\n  --seed 20 --output figures/Figure-2.svg",
			when: "07:14",
		},
	]);
	const [limits, setLimits] = useState<"project" | "read-only">("project");
	const { says = "" } = limitsInForce(limits, {
		commands: approved.length,
	});
	return (
		<Section title="Permissions of a session">
			<Row label="What it may do without asking, each approval with Revoke, and what the agent can reach">
				<div className="floating w-full max-w-[380px] rounded-xl px-4 py-3.5 shadow-pop">
					<PermissionList
						limits={{
							label: limits === "project" ? PROJECT : "Read only",
							says: [
								limits === "project"
									? "The agent reads, writes and runs commands inside the project folder without asking. It asks before writing anywhere else."
									: "The agent reads files and runs commands, which cannot change files. It asks nothing: what it may not do is refused.",
								says,
							],
						}}
						approved={approved.map((one) => ({
							...one,
							mark:
								limits === "read-only"
									? approvalsEnded("Read only").mark
									: undefined,
							id: one.command,
							covers:
								"Exactly this command, started in the project folder, each time without this session's limits.",
							onRevoke: () =>
								setApproved((before) =>
									before.filter((other) => other !== one),
								),
						}))}
						workspace={[
							{
								id: "view",
								label: "Agent sees your view",
								note: "The names of the 3 tabs you have open, and which one is in front.",
								on: view,
								onChange: setView,
							},
						]}
					/>
				</div>
				<button
					type="button"
					className={growingButton({ size: "sm" })}
					onClick={() =>
						setLimits(limits === "project" ? "read-only" : "project")
					}
				>
					{limits === "project" ? "Read only" : PROJECT}
				</button>
			</Row>
		</Section>
	);
}

/** The sections of the agent panel, in the order of a message's way: written, sent, worked on, asked about. */
export function AgentParts() {
	return (
		<>
			<Composers />
			<Trays />
			<Notices />
			<Strips />
			<Turns />
			<Requests />
			<Permissions />
			<Conversations />
		</>
	);
}
