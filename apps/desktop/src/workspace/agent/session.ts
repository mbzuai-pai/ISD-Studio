// What the agent panel draws, and what a session has to offer it. The stand-in at /?shell is one such session; the service's
// events are to make the other.
import type { ReactNode } from "react";
import type {
	ActivityRowProps,
	ComposerLine,
	LimitsId,
	Mention,
	MessageEdit,
	Offered,
	RefChipProps,
	Refers,
	RequestAnswer,
} from "@/design-system/components";
import type { Part as KnownPart } from "../returnedWords";
import type { About } from "./about";

export type Chip = RefChipProps & { id: string };
export type Words = {
	text: string;
	chips: Chip[];
	/** What is known of them where they came back once already: it goes with them. */
	parts?: readonly KnownPart[];
	/** What "@" names in them. */
	mentions?: readonly Mention[];
};
/** What a request is about: a command that the runtime asks for, or a change that Studio asks about before its own tool makes it. */
export type Ask = {
	/** What it is named by in one line: the command, the paths, the tool. */
	command: string;
	/** Left out for a command that is to start in the project's folder. */
	about?: About;
	/** The runtime's own line for it, where its kind has no words of Studio's. */
	says?: string;
	reason: string;
	/** How many of the `<secret>`s in the command the agent wrote itself, where the bridge knows it (`agent_signs`). */
	own?: number;
};
export type Request = Ask & {
	id: string;
	/** The limits that the session had when it was asked: the card and its record name them. Left out where nobody told them. */
	under?: LimitsId;
	after?: "next" | "again";
	/** What happened to an answer that was given before: the person's own denial, or an approval that could not answer. */
	earlier?: string;
	/** The answers that it takes. Left out, it takes them all. */
	answers?: readonly RequestAnswer[];
};
export type Row = ActivityRowProps & {
	id: string;
	/** What the live line says before its text while it runs, where it is no command: "Changing", "Using" (`LiveLine`). */
	doing?: string;
	/** Nobody was asked, because that preset allowed it. */
	preset?: string;
	/** It is a command, and the session's limits held it or did not. */
	ran?: "within" | "without";
	/** It asked, and ran without the person's answer or against it. */
	unasked?: boolean;
	/** What was read, for the summary. */
	read?: string;
	/** The files that it changed, as the runtime reported them. */
	files?: readonly {
		path: string;
		/** Of one that was moved: where it was. */
		was?: string;
		did: "Created" | "Changed" | "Deleted" | "Moved";
	}[];
	/** It can change a file and need not tell. */
	mayWrite?: boolean;
};
export type Part =
	/** What the agent said, in its Markdown. `live`: more of it is on its way. */
	| { id: string; kind: "prose"; text: string; live?: boolean }
	/** What the person wrote while it ran, and it took. */
	| { id: string; kind: "sent"; words: Words; at: string }
	| {
			id: string;
			kind: "group";
			label: string;
			time?: string;
			rows: Row[];
	  }
	/** What became of a request, and which it was. */
	| {
			id: string;
			kind: "record";
			said: string;
			saidAfter?: string;
			of: Pick<Request, "command" | "about" | "says" | "under" | "own"> & {
				reason?: string;
			};
			became:
				| "allowed"
				| "unknown"
				| "denied"
				/** It was allowed as well, and could not be done. */
				| "cancelled"
				/** Nothing is known of what was asked, or there was nothing to do. */
				| "closed"
				| "revoked";
			/** It went on without the answer: its own row is what the summary counts. */
			ranAnyway?: boolean;
			/** What they answered to a question in their own words, where that is more than a name. */
			answer?: string;
			why?: string;
			/** The words in which the agent was given it, in the person's name. */
			whyAs?: string;
			/** What Studio cannot vouch for: whether the agent got the answer. */
			doubt?: string;
			/** What else came of the answer. */
			note?: string;
			/** A reason that was written and went to nobody. */
			whyNotSent?: string;
			/** The approval for the session that it gave. */
			approval?: string;
	  }
	/** What changed for the session and nobody answered: approvals that ended with tighter limits. */
	| { id: string; kind: "note"; text: string }
	/** A version that the turn made. */
	| {
			id: string;
			kind: "artifact";
			name: string;
			from: string;
			version: string;
			thumbnail?: ReactNode;
	  };
/** An approval for the session. `since` is the limits whose first turn ended its force, for good. */
export type Approval = {
	id: string;
	command: string;
	/** As its request had them: they say what it covers. */
	about?: About;
	own?: number;
	under?: LimitsId;
	when: string;
	since?: LimitsId;
};
/** Words of a message that Studio read from a record it cannot answer for. */
export type FromRecord = {
	words: Words;
	/** The turn that it waited for: it stands under that one, and not under what comes later. */
	after: number;
	sentSince?: boolean;
	mayHaveArrived: boolean;
	record: "altered" | "unchecked";
};
export type Turn = {
	n: number;
	at: string;
	words: Words;
	parts: Part[];
	state: "running" | "waiting" | "done" | "stopped" | "failed" | "interrupted";
	/** The session was closed or broke off since: what was opened in it until then is not open any more. */
	past?: boolean;
	/** There is no turn yet: the session has first to begin, or to be opened again. "Starting Codex…" */
	starts?: string;
	/** What it does now, while it runs; and the command, if it is one that runs. */
	action?: string;
	now?: Row;
	/** The limits that it has. Left out where nobody told them. */
	limits?: LimitsId;
	/** When the state began, for a turn that the person started; one that was there from the start has a clock that stands. */
	since?: number;
	clock?: string;
	/** When Stop was pressed, where the runtime takes long to end. */
	stopping?: number;
	ended?: string;
	/** The runtime's error, in its own words. */
	because?: string;
	/** What is known of its changes is what the runtime reported: Studio did not look at the folder, or not at all of it. */
	reportedOnly?: boolean;
	/** What Studio found when it looked at the project folder after it (ADR 0021). */
	folder?: {
		/** All of it, a part, or none, which is said as well: until it is told nobody knows. */
		looked: "all" | "part" | "none";
		files: readonly {
			path: string;
			isGone: boolean;
			/** Whether the folder did not have it before, or it was written over. Left out where that is not known. */
			isNew?: boolean;
		}[];
		/** So many are not named. */
		more: number;
		/** Another session's turn ran meanwhile: some of it can be its doing. */
		isShared: boolean;
	};
	/** Something may have changed a file, and nothing in the turn tells of it. */
	unheard?: boolean;
	/** Studio had to shut the runtime down to end it. */
	forced?: boolean;
	/** The person ended it by answering its question in the message box, which begins the next one. */
	byAnswer?: boolean;
	/** In seconds, once it has ended and where they are known: how long it worked, and how long it waited for the person. */
	worked?: number;
	waited?: number;
	/** The addresses that it reached with an approval for the session: no record tells of these. */
	reached?: readonly string[];
	/** What the person did after it had ended. */
	after?: Part[];
	/** What is still asked about jobs: Studio knows of them, and no record says so yet. */
	asks?: readonly ("run" | "cancel")[];
};

/** The limits and the model of a turn. */
export type Choice = { limits: LimitsId; model: string };

/** A provider's own page. */
export type Page = { label: string; href: string };
/** The terms that hold for a sign-in, and whether what is sent may be used for training. */
export type Terms = {
	method: string;
	under: readonly Page[];
	training: string;
	/** Where the provider says that. */
	source: Page;
};
/** What keeps a session from beginning, with the one step that helps, which the person takes somewhere else. */
export type Missing = {
	title: string;
	says: string;
	/** What the person gives in a terminal, word for word. Studio installs nothing and signs nobody in. */
	command?: string;
	/** Where the makers of the runtime, and of what it needs, say how it is installed. */
	pages?: readonly Page[];
	/** When and where Studio looked last. */
	looked?: string;
	/** What Send waits for. */
	waits: string;
	looking: boolean;
	lookAgain: () => void;
};

/** What the panel needs of a session. It keeps nothing of it itself. */
export interface AgentSession {
	/** What it is called, here and wherever it is named. */
	name: string;
	/** What runs it, and who gets what is sent and read. */
	runtime: {
		name: string;
		/** Whose servers answer: "OpenAI". */
		to: string;
		/** Where the words go and by whose sign-in, before the first message. */
		where: string;
		models: readonly { id: string; label: string }[];
		/** What it runs with where nothing else is chosen or known. */
		model?: string;
		/** The runtime with its sign-in in short, over its models: "Codex · ChatGPT". */
		head?: string;
		/** Why its models are not listed. */
		noModels?: string;
		/** One for each case, where Studio cannot tell which it is. */
		terms?: readonly Terms[];
	};
	/** The project's folder. */
	folder: string;

	turns: readonly Turn[];
	last: Turn | undefined;
	/** It runs or waits. */
	busy: boolean;
	/** Stop was pressed, and the turn has not ended yet: there is nothing more to press. */
	stopping: boolean;
	/** Nothing is told of the session at the moment: what runs and waits here is as it was last known. */
	untold?: boolean;
	/** How many seconds after Stop Studio shuts the runtime down, where it goes on. */
	shutsDownAfter: number;
	stop: () => void;
	/** The person closes the session: a message that is on its way does not open it again. */
	letsGo?: () => void;
	retry: (words: Words) => void;

	requests: readonly Request[];
	/** Which of them is shown. */
	at: number;
	setAt: (at: number) => void;
	/** The requests whose answers are on their way, by ID. */
	answering?: ReadonlySet<string>;
	/** Those whose answers did not arrive, or may not have, by ID, and what is known of it. They can be answered again. */
	notArrived?: Readonly<Record<string, string>>;
	/** `answer`: the name of what they chose, or their own words, where the request is a question that takes them. */
	answer: (
		request: Request,
		what: RequestAnswer,
		why?: string,
		answer?: string,
	) => void;
	/** The reason that is being written for this request. */
	writeReason: (request: Request, why: string) => void;
	/** Where such a reason goes if the turn cannot take it: to the message field, or else to the record of the request. */
	reasonComesBack: boolean;

	/** The runtime does not have the conversation any more, or the project not the session: it can only be read. */
	isRead?: boolean;
	/** Studio has not read yet what the session runs with: nothing here says it, and no message goes there. */
	reads?: boolean;
	/** What the running turn has, or the next one while none runs. */
	limits: LimitsId;
	noLimits: boolean;
	/** Those that it cannot be given, each with the reason. */
	cannot: Partial<Record<LimitsId, string>>;
	/** Its ID among the models. */
	model: string;
	/** What is chosen for the next turn, where that is something else. */
	chosen: Partial<Choice>;
	/** The name of the limits that are chosen for the next turn, where they are tighter and end what is allowed until then. */
	tighter: string;
	choose: (what: Partial<Choice>) => void;
	approvals: readonly (Omit<Approval, "since"> & {
		/** Why it does not count, or will not. */
		mark?: string;
		ended: boolean;
	})[];
	revoke: (approval: string) => void;

	draft: string;
	setDraft: (text: string, edit?: MessageEdit) => void;
	/** What stands under the message field. */
	lines: readonly ComposerLine[];
	placeholder: string;
	/** What Send does now, where it is not to send at once. */
	meaning?: string;
	/** Why Send does nothing now. */
	unavailable?: string;
	send: () => void;
	/** What stands there has words in it that were the answer to another question than the one that is shown. */
	strays?: boolean;
	/** How many messages went out that a turn answers at once. */
	sent: number;
	/** The turns go to their end. */
	toTheEnd: () => void;
	/** Says it to whoever listens and does not look. */
	say: (text: string) => void;
	/** Nothing was said yet. */
	first: boolean;
	/** What was said is still being read. */
	opening?: boolean;
	/** It could not be read. */
	unread?: boolean;
	missing?: Missing;

	/** Nothing can go with a message, no view and no selection either: the panel offers none and speaks of none. Left out, it can. */
	attaches?: false;
	/** Whether the agent may see the person's view, and the names of the tabs in it. */
	view: boolean;
	setView: (on: boolean) => void;
	tabs: readonly string[];
	chips: readonly Chip[];
	pin: (chip: string, pinned: boolean) => void;
	remove: (chip: string) => void;
	offered: Offered[];
	/** A selection went into the message by itself, a moment ago. */
	added: boolean;
	/** A new one when what it gives has changed, and not else: the turns are drawn again for it. */
	peekOf: (chip: Chip) => RefChipProps["peek"];
	/** What "@" finds in the message field. Left out, nothing is behind it and nothing speaks of it. */
	refers?: Refers;

	/** The answer to a question, while the turn that asked ends: it goes out by itself. */
	onItsWay: Words | null;
	/** The message that waits for the turn to end. */
	held: Words | null;
	editHeld: () => void;
	withdraw: () => void;
	withdrawn: Words | null;
	putBack: () => void;
	readBack: FromRecord | null;
	putReadBack: () => void;

	/** What leads out of the panel. What is left out is not offered. */
	opens: Partial<{
		artifact: (name: string) => void;
		review: () => void;
		undo: () => void;
		history: () => void;
		/** What can be attached from elsewhere. */
		projectFiles: () => void;
		computerFiles: () => void;
		viewOnce: () => void;
		/** A first message, for this project's data. */
		example: string;
	}>;
}
