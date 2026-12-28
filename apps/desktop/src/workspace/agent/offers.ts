// What a runtime offers before there is a session of it, in Studio's words (docs/design/workspace-interaction.md, sections 2, 8 and
// 10): where a message goes and on whose sign-in, which terms hold for that, and what is missing, with the one step that helps.
// Nothing here asks or draws.
import type { ProviderAuth, ProviderOffer } from "@/agent-bridge/types";
import type { AgentSession, Missing, Page, Terms } from "./session";

export type Offer = AgentSession["runtime"] & {
	id: string;
	can?: ProviderOffer["capabilities"];
	missing?: Omit<Missing, "looking" | "lookAgain" | "looked"> & {
		/** What Studio did to find out, at this time. */
		looked: (when: string) => string;
	};
};

const TERMS_OF_USE: Page = {
	label: "OpenAI Terms of Use",
	href: "https://openai.com/policies/terms-of-use/",
};
const SERVICE_TERMS: Page = {
	label: "OpenAI Service Terms",
	href: "https://openai.com/policies/service-terms/",
};
const SERVICES_AGREEMENT: Page = {
	label: "OpenAI Services Agreement",
	href: "https://openai.com/policies/services-agreement/",
};
const DATA_USE: Page = {
	label: "How OpenAI uses your data",
	href: "https://help.openai.com/en/articles/5722486-how-your-data-is-used-to-improve-model-performance",
};
const PRIVACY: Page = {
	label: "OpenAI's privacy for organizations",
	href: "https://openai.com/enterprise-privacy/",
};

// From section 5 of docs/development/agent-runtime-terms.md, and read again with it before each release (A06).
const PERSONAL: Omit<Terms, "method"> = {
	under: [TERMS_OF_USE, SERVICE_TERMS],
	training:
		"May be used for training unless you turned that off in ChatGPT. Feedback that you give can be used even then.",
	source: DATA_USE,
};
const BUSINESS: Omit<Terms, "method"> = {
	under: [SERVICES_AGREEMENT],
	training: "Not used for training by default.",
	source: PRIVACY,
};
const KEY: Terms = {
	method: "API key",
	under: [SERVICES_AGREEMENT],
	training: "Not used for training unless your organization opted in.",
	source: PRIVACY,
};
const PERSONAL_PLANS = ["free", "go", "plus", "pro"];
const BUSINESS_PLANS = ["team", "business", "enterprise", "edu"];

const capital = (word: string) => word[0].toUpperCase() + word.slice(1);

type Known = {
	name: string;
	to: string;
	/** What stands after "through" where nobody can say more. */
	through: string;
	signIn: string;
	/** What installs this version, what that needs, and where their makers say how else. */
	install: (version: string) => string;
	needs: string;
	/** Whose account the person needs for it. */
	account: string;
	pages: readonly Page[];
	/** What the sign-in is called, by the runtime's own name for its kind. */
	signedInAs: (
		auth: Pick<ProviderAuth, "method" | "plan">,
	) => { through: string; short: string; terms: readonly Terms[] } | undefined;
};
const KNOWN: Record<string, Known> = {
	codex: {
		name: "Codex",
		to: "OpenAI",
		through: "your Codex sign-in",
		signIn: "codex login",
		install: (version) => `npm install -g @openai/codex@${version}`,
		needs: "It needs npm, which comes with Node.js.",
		account:
			"You sign in to it with your ChatGPT account, or with an API key from OpenAI.",
		pages: [
			{ label: "Get Node.js", href: "https://nodejs.org/en/download" },
			{ label: "Codex on GitHub", href: "https://github.com/openai/codex" },
		],
		signedInAs: ({ method, plan }) => {
			if (method === "apiKey")
				return { through: "your own API key", short: "API key", terms: [KEY] };
			if (method !== "chatgpt") return undefined;
			const isKnown = [...PERSONAL_PLANS, ...BUSINESS_PLANS].includes(
				plan ?? "",
			);
			const named = isKnown && plan ? `ChatGPT ${capital(plan)}` : "ChatGPT";
			return {
				through: "your ChatGPT sign-in",
				short: named,
				terms: isKnown
					? [
							{
								method: `ChatGPT sign-in (${capital(plan ?? "")})`,
								...(BUSINESS_PLANS.includes(plan ?? "") ? BUSINESS : PERSONAL),
							},
						]
					: [
							{ method: "ChatGPT on a plan of your own", ...PERSONAL },
							{ method: "ChatGPT of an organization", ...BUSINESS },
						],
			};
		},
	},
};

export const sentenceOf = (words: string) => {
	const text = words.trim();
	const begun = text && text[0].toUpperCase() + text.slice(1);
	return /[.!?…]$/.test(begun) ? begun : `${begun}.`;
};

/** By its numbers: "0.99.0" is before "0.160.1". */
function isBefore(version: string, other: string) {
	const [a, b] = [version, other].map((one) => one.split(/[.-]/).map(Number));
	const at = a.findIndex((part, i) => part !== b[i]);
	return at >= 0 && a[at] < b[at];
}

/** Whoever has never used one is told which app that is. */
const IN_TERMINAL =
	"Open a terminal (on a Mac, the app that is called Terminal), paste this and press Enter:";
/** What is missing for a session of it, if anything is. What only may be missing keeps nobody from trying: the runtime then says it. */
function missingFrom(
	offer: ProviderOffer,
	{ name, to, signIn, install, needs, account, pages }: Known,
): Offer["missing"] {
	const { status, auth, problems, tested_version: tested } = offer;
	const looked = (when: string) =>
		`Studio looked at ${when}, where ${name} is usually installed and where your terminal finds it.`;
	if (!status)
		return {
			looked,
			title: `Studio could not look for ${name}`,
			says: sentenceOf(problems.status ?? "It could not be read"),
			waits: `Studio has not found ${name} yet`,
		};
	const step = (before: string) =>
		tested
			? {
					says: `${before} ${needs} ${IN_TERMINAL}`,
					command: install(tested),
				}
			: { says: `${before} ${needs}` };
	if (!status.installed)
		return {
			looked,
			title: `${name} is not on this computer`,
			...step(
				`The agent is ${name}, which ${to} makes and you install yourself. ${account}`,
			),
			pages,
			waits: `${name} is not installed`,
		};
	if (!status.supported)
		return {
			looked,
			title: !status.version
				? `${name} does not say which version it is`
				: tested && isBefore(status.version, tested)
					? `${name} ${status.version} is too old for Studio`
					: `Studio does not work with ${name} ${status.version} yet`,
			...step(
				tested
					? `It was tested with ${name} ${tested}. Install that version, in the way that you installed yours.`
					: sentenceOf(status.problems.join(". ")),
			),
			pages,
			waits: `Studio needs another version of ${name}`,
		};
	if (auth?.state === "signed-out")
		return {
			looked: (when) =>
				`Studio asked ${name} at ${when} whether you are signed in.`,
			title: `${name} is not signed in`,
			says: auth.how_to_sign_in
				? sentenceOf(auth.how_to_sign_in)
				: `Studio does not see your password or keep your sign-in. ${IN_TERMINAL}`,
			command: auth.how_to_sign_in ? undefined : signIn,
			waits: `${name} is not signed in`,
		};
	return undefined;
}

/** The offers that this window has words for. A runtime that is newer than the window is left out. */
export const offersOf = (all: readonly ProviderOffer[]): Offer[] =>
	all.flatMap((offer): Offer[] => {
		const known = KNOWN[offer.provider];
		if (!known) return [];
		const { name, to } = known;
		const { auth, models, problems } = offer;
		const isIn = auth?.state === "signed-in";
		const account = isIn ? known.signedInAs(auth) : undefined;
		const missing = missingFrom(offer, known);
		const isThere = offer.status?.installed && offer.status.supported;
		return [
			{
				id: offer.provider,
				name,
				to,
				head: `${name} · ${
					!isThere
						? "not ready"
						: (account?.short ??
							(auth?.state === "signed-out"
								? "not signed in"
								: isIn
									? "signed in"
									: "sign-in unknown"))
				}`,
				where: `What you send, and what the agent reads, goes to ${to} through ${account?.through ?? known.through}.`,
				terms: account?.terms ?? [],
				models: (models ?? []).map(({ id, label }) => ({ id, label })),
				model: models?.find((model) => model.default)?.id,
				noModels: models ? undefined : problems.models,
				can: offer.capabilities,
				missing,
			},
		];
	});

/** What this runtime offers, or what can be said of it before it was asked. */
export const offerOf = (
	all: readonly Offer[] | undefined,
	id: string,
): Offer => {
	const one = all?.find((offer) => offer.id === id);
	if (one) return one;
	const { name, to, through } = KNOWN[id] ?? {
		name: id,
		to: "its provider",
		through: `your sign-in to ${id}`,
	};
	return {
		id,
		name,
		to,
		where: `What you send, and what the agent reads, goes to ${to} through ${through}.`,
		terms: [],
		models: [],
	};
};
