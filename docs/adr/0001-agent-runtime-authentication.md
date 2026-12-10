# ADR 0001: Agent runtime authentication and distribution

- **Status:** Proposed
- **Date:** 2026-12-10
- **Issue:** F01 (M0)
- **Evidence:** [Agent runtime terms](../development/agent-runtime-terms.md), read from primary sources on 2026-12-10

## Context

ISD Studio v2.0 runs OpenAI Codex (through its app-server) and Anthropic Claude Code as agent providers. It promises to bring the user's own subscription "where officially permitted" ([v2.0 plan](../development/v2.0-plan.md), sections 2 and 5). F01 reviewed the licences, sign-in rules and distribution terms of both runtimes. The findings that shape this decision:

- **Codex** is Apache-2.0. OpenAI lets a local or open-source app keep using the app-server's own ChatGPT sign-in, recommends moving to Sign in with ChatGPT (SIWC), and has never permitted app-server sign-in for commercial or hosted services. SIWC's plan usage for open-source, locally hosted apps lets the app hold the tokens, but only locally, for its own features, free of charge and under the SIWC Terms.
- **Claude Code** and the TypeScript Agent SDK are proprietary and governed by Anthropic's Commercial Terms. The MIT-licensed Python SDK ships wheels that contain the CLI. Anthropic forbids third parties to offer a Claude.ai login, to route requests through consumer plans, to handle Claude.ai credentials, or to use subscriptions with the Agent SDK. It does not prevent a user from signing in to the unmodified Claude Code binary with their own subscription.
- **Open questions.** Whether Studio may drive a subscription-signed `claude -p` is unclear: the docs call `-p` "the Agent SDK via the CLI", and `--bare`, which ignores subscription logins, will become its default. Whether a new integration may still start on app-server sign-in is also unclear.
- **Data.** On both providers' consumer plans, sessions may be used for training according to the user's setting. Business and API use is not used for training by default.

## Decision

Studio v2.0 supports these paths:

| Runtime | Distribution | Sign-in Studio supports | Who holds the credentials |
| --- | --- | --- | --- |
| Codex | Detect the user's installed `codex`; link to the official installer. Do not bundle it. | The Codex-managed ChatGPT sign-in through `account/login/start` (`chatgpt` or `chatgptDeviceCode`), opened in the system browser. An OpenAI API key passed once through `account/login/start` (`apiKey`). Any sign-in the user already made in Codex. | Codex. Studio stores no OpenAI credential. |
| Claude Code | Detect the user's installed, unmodified `claude`; link to the official installer. Do not bundle it. | Whatever the user set up in Claude Code through Anthropic's own flow: an Anthropic API key, cloud-provider credentials (Bedrock, Agent Platform, Foundry), or their own subscription. Optionally, the user's own Anthropic API key kept in the OS keychain and passed to `claude` through its environment. | Claude Code, or the OS keychain for the user's own API key. Studio never holds Claude.ai credentials. |

Conditions on these paths:

1. Studio talks to Codex over `codex app-server --listen stdio://` and to Claude Code through `claude -p` with stream-JSON. It identifies itself by its own name, for example `clientInfo.name` `isd_studio`. It never presents itself as another client.
2. Studio shows the active credential, the governing terms and the training default for each provider before the first session (review, section 5).
3. Studio uses "Codex", "ChatGPT" and "Claude Code" only as plain-text labels for the runtimes it launches. It shows no provider logos, and these names appear in no Studio product or feature name.
4. Two paths are release gates for v2.0.0. Development continues on both.
   - Claude Code subscription use in Studio's agent panel ships only if Anthropic confirms it (review, Anthropic question 1), or if a re-read of the terms before release settles it. Otherwise the panel requires an API key or cloud credential, and subscription users run `claude` in Studio's terminal panel.
   - Codex app-server sign-in ships unless OpenAI says a new integration must use SIWC (OpenAI question 1). In that case Studio adopts SIWC plan usage, with tokens in the OS keychain, under the SIWC Terms and UI guidelines.

Studio v2.0 refuses these paths:

- Bundling Codex, Claude Code or the Claude Agent SDK in Studio's installers, Python sidecar, wheel or frontend.
- The Claude Agent SDK with subscription credentials. V2.0 does not depend on the Agent SDK at all.
- A Studio-built Claude sign-in. Reading, copying or proxying the credential stores of Codex or Claude Code. Accepting pasted `claude setup-token` tokens, ChatGPT tokens or cookies. Codex's `chatgptAuthTokens` mode.
- Hosted, multi-user or paid use of anyone's subscription. Exposing a general model endpoint to other tools. Charging for, reselling or pooling provider usage.
- Modifying the Claude Code binary, or removing or restricting any of its sign-in methods.

## Consequences

- The plan's "bring your own subscription" holds for Codex and, pending Anthropic's answer, for Claude Code through its own CLI. It never holds through the Agent SDK. Users without an eligible plan use an API key or a cloud provider.
- F02 (credential management) stays small. Studio stores at most the user's own Anthropic API key in the OS keychain, and SIWC tokens only if the Codex gate forces SIWC. It must never log or transmit either.
- A02 and A03 prototype exactly these paths. A06 adds the sign-in status, credential indicator and data statement. The terminal panel (B07) is the subscription fallback for Claude Code.
- F09 adds a packaging check: no `codex` or `claude` binary and no `claude-agent-sdk` or `@anthropic-ai/claude-agent-sdk` in any Studio artifact.
- The user guide states, per provider and sign-in, where project data goes, which terms apply and whether sessions may train models.
- Studio is Apache-2.0, so others may build commercial or hosted versions. Those versions cannot rely on app-server sign-in or on consumer subscriptions, and the documentation says so.
- Terms move quickly: Anthropic's Usage Policy changed on 2026-12-08 and OpenAI's Service Terms on 2026-11-13. Before each release, re-read the review's sources. Revise this ADR if a gate is answered, a path is withdrawn, or `--bare` becomes the default for `claude -p`.
