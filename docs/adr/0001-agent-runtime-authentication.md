# ADR 0001: Agent runtime authentication and distribution

- **Status:** Proposed
- **Date:** 2026-12-10
- **Issue:** F01 (M0)
- **Evidence:** [Agent runtime terms](../development/agent-runtime-terms.md), read from primary sources on 2026-12-10 and checked by an independent review on the same date

## Context

ISD Studio v2.0 runs OpenAI Codex (through its app-server) and Anthropic Claude Code as agent providers. It promises to bring the user's own subscription "where officially permitted" ([v2.0 plan](../development/v2.0-plan.md), sections 2 and 5). F01 reviewed the licences, sign-in rules and distribution terms of both runtimes. The findings that shape this decision:

- **Codex** is Apache-2.0. OpenAI lets a local or open-source app keep using the app-server's own ChatGPT sign-in, recommends moving to Sign in with ChatGPT (SIWC), and has never permitted app-server sign-in for commercial or hosted services. SIWC's plan usage for open-source, locally hosted apps lets the app hold the tokens, but only locally, for its own features, free of charge and under the SIWC Terms. The CLI labels the `app-server` subcommand experimental.
- **Claude Code** and the TypeScript Agent SDK are proprietary, and no source grants a right to redistribute them. The MIT-licensed Python SDK ships wheels that contain the CLI. Anthropic forbids third parties to offer a Claude.ai login, to route requests through consumer plans, or to handle Claude.ai credentials. A third-party product may not offer Claude.ai login or subscription limits, including through the Agent SDK, unless Anthropic has approved it. Anthropic's preferred route for third-party tools, including open-source projects, is an API key or a cloud provider. It may allow certain third-party tools on paid plans at its discretion, and may bill that use to usage credits. The terms do not prevent a user from signing in to the unmodified Claude Code binary with their own subscription.
- **Monthly API credits.** Max, Ultra and Team plans include monthly API credits that cover `claude -p` and the Agent SDK when run with an API key from the plan's linked Console organization.
- **Open questions.** Whether Studio may drive a subscription-signed `claude -p` is unclear. The docs call `-p` "the Agent SDK via the CLI" (review, section 2), and `--bare`, which ignores subscription logins, will become its default. Whether a new integration may still start on app-server sign-in is also unclear.
- **Data.** On both providers' consumer plans, sessions may be used for training according to the user's setting. Business and API use is not used for training by default. Anthropic may retain data on models it designates as Covered Models for safety review, overriding zero data retention.

## Decision

Studio v2.0 supports these paths:

| Runtime | Distribution | Sign-in Studio supports | Who holds the credentials |
| --- | --- | --- | --- |
| Codex | Detect the user's installed `codex`; link to the official installer. Do not bundle it. | The Codex-managed ChatGPT sign-in through `account/login/start` (`chatgpt` or `chatgptDeviceCode`), opened in the system browser. An OpenAI API key passed once through `account/login/start` (`apiKey`). Any sign-in the user already made in Codex. | Codex. Studio stores no OpenAI credential. |
| Claude Code | Detect the user's installed, unmodified `claude`; link to the official installer. Do not bundle it. | Agent panel: the user's own Anthropic API key, which on Max, Ultra and Team plans is expected to draw on the plan's monthly API credits when it comes from the linked Console organization (pending Anthropic question 8); or the user's own cloud-provider credentials (Bedrock, Agent Platform, Foundry). The user's own subscription (agent panel: gated by condition 4). Terminal panel: whatever the user sets up in `claude` through Anthropic's own flow. | Claude Code, or the OS keychain for the user's own API key. Studio never holds Claude.ai credentials. |

The supported way to use Claude in the agent panel is the user's own API key or cloud-provider credentials, including the plan's monthly API credits through such a key for the plans that have them (expected, pending Anthropic question 8).

Conditions on these paths:

1. Studio talks to Codex over `codex app-server --listen stdio://` and to Claude Code through `claude -p` with stream-JSON. It identifies itself by its own name: `clientInfo.name` is `isd_studio`. It never presents itself as another client.
2. Before the first session, Studio shows each provider's active credential, governing terms and training default (review, section 5). The indicator treats an inherited `CLAUDE_CODE_OAUTH_TOKEN` as a subscription credential and may ask `claude auth status`. If subscription use ever ships in the agent panel, Studio says that Anthropic may charge it to usage credits. Where managed settings block an API key, Studio reports it and does not work around it.
3. Studio uses "Codex" and "ChatGPT" only as plain-text labels for the runtimes it launches. Until Anthropic answers the naming question (review, Anthropic question 6), it describes the Claude provider as one that "runs Claude Code" (review, section 4) and does not use "Claude Code" as the provider's name. It shows no provider logos, except the SIWC elements in OpenAI's guidelines if SIWC is adopted. These names appear in no Studio product or feature name.
4. Two paths are release gates for v2.0.0. Development continues on both.
   - Subscription sign-in in the agent panel ships only if Anthropic confirms it in writing, or publishes terms that expressly cover a third-party app launching the user's own `claude -p` (review, Anthropic question 1). Until then the agent panel requires an API key or cloud credential, and subscription users run `claude` in the terminal panel. Studio supplies the key through the environment. It does not write `forceLoginMethod` or other managed settings, does not change Claude Code configuration, and keeps the terminal path open. The terminal panel is a plain terminal: Studio does not send input to it or read output from it.
   - Codex app-server sign-in ships unless OpenAI says a new integration must use SIWC (OpenAI question 1). In that case Studio adopts SIWC plan usage, with tokens in the OS keychain, under the SIWC Terms and UI guidelines.
   - The gates differ because the texts differ. OpenAI expressly lets local or open-source apps continue with app-server sign-in and forbids only commercial and hosted use. Anthropic prefers API keys for third-party tools, including open-source ones, and grants subscription use case by case. OpenAI's sentence can also be read as addressed only to apps already built. Studio takes the permissive reading for Codex and keeps SIWC ready as the fallback.

Studio v2.0 refuses these paths:

- Bundling Claude Code or the Claude Agent SDK in Studio's installers, Python sidecar, wheel or frontend; their terms do not permit it. Not bundling Codex is an engineering choice, since its licence permits it.
- The Claude Agent SDK with subscription credentials. V2.0 does not depend on the Agent SDK at all.
- A Studio-built Claude sign-in. Reading, copying or proxying the credential stores of Codex or Claude Code. Accepting pasted `claude setup-token` tokens, ChatGPT tokens or cookies. Codex's `chatgptAuthTokens` mode.
- Hosted, multi-user or paid use of anyone's subscription. Routing third-party traffic against subscription limits. Exposing a general model endpoint to other tools. Charging for, reselling or pooling provider usage.
- Modifying the Claude Code binary, or removing or restricting any of its sign-in methods, including through managed settings.

## Consequences

- The plan's "bring your own subscription" holds for Codex through app-server sign-in. For Claude, Max, Ultra and Team subscribers are expected to be able to use their plan's monthly API credits through an API key from their linked Console organization in the agent panel (pending Anthropic question 8). Subscription sign-in there waits on condition 4, and it never holds through the Agent SDK. Users without an eligible plan use an API key or a cloud provider.
- F02 (credential management) stays small. Studio stores at most the user's own Anthropic API key in the OS keychain, and SIWC tokens only if the Codex gate forces SIWC. It must never log or transmit either.
- A02 and A03 prototype exactly these paths. A06 adds the sign-in status, credential indicator and data statement. The terminal panel (B07) is the subscription fallback for Claude Code and stays a plain terminal.
- F09 adds a packaging check: no `codex` or `claude` binary in any Studio artifact, and no package matching `@openai/codex`, `@openai/codex-<platform>`, `@openai/codex-sdk`, `@anthropic-ai/claude-code`, `@anthropic-ai/claude-code-<platform>`, `@anthropic-ai/claude-agent-sdk`, `@anthropic-ai/claude-agent-sdk-<platform>` or `claude-agent-sdk`.
- The user guide states, per provider and sign-in, where project data goes, which terms apply, whether sessions may train models and how long data is kept, including Covered Models and the transcripts Claude Code keeps locally. Before it is written, find out which models are Covered Models.
- Studio is Apache-2.0, so others may build commercial or hosted versions. Those versions cannot rely on app-server sign-in or on consumer subscriptions, and the documentation says so.
- Terms move quickly: Anthropic's Usage Policy changed on 2026-12-08 and OpenAI's Service Terms on 2026-11-13. Before each release, re-read the review's sources. Revise this ADR if a gate is answered, a path is withdrawn, `--bare` becomes the default for `claude -p`, or Anthropic resumes the paused change to Agent SDK and `claude -p` plan usage.
