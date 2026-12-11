# Agent runtime terms: Codex and Claude Code

This is an engineering reading of the public licences, terms and documentation that govern OpenAI Codex and Anthropic Claude Code, as they stood when retrieved on 2026-12-10. It is not legal advice, and it does not replace a lawyer's review or written confirmation from OpenAI or Anthropic. Both providers changed these terms several times during 2026, and several pages carry no date. Read the sources again before each release that depends on them. An independent review re-read every source on the same date, and its corrections are included here. This document answers issue F01 of the [v2.0 plan](v2.0-plan.md) (sections 2, 5 and 11), and [ADR 0001](../adr/0001-agent-runtime-authentication.md) records the resulting decision.

Every conclusion carries one of three labels:

- **Stated**: the licence, terms or official documentation say it.
- **Reading**: our reading of what they say. A provider could read it differently.
- **Unclear**: the sources do not settle it. It is listed under [Questions](#questions-to-put-to-openai-and-anthropic).

References such as [O4] and [A1] point to [Sources](#sources). [L1] is the Codex CLI installed on the review machine. All sources were retrieved on 2026-12-10.

Versions current on that date: Codex CLI and Codex SDK 0.175.0 (npm, 2026-12-09); Claude Code 2.1.337 and the Claude Agent SDK for TypeScript 0.3.337 (npm, 2026-12-04); the Claude Agent SDK for Python 0.2.190 (PyPI, 2026-12-04). The app-server schema was generated with the locally installed Codex CLI 0.160.1.

## Summary

| Integration path | Codex | Claude Code and Claude Agent SDK |
| --- | --- | --- |
| Detect and launch a runtime the user installed | **Permitted.** Stated: Apache-2.0, and the app-server is documented for "a deep integration inside your own product" [O1, O4]. | **Permitted for the user's own, unmodified installation.** Stated for the user signing in [A1]. Whether the Studio maintainers must accept Anthropic's Commercial Terms because Studio "runs" Claude Code is **unclear** [A1]. |
| Bundle the runtime in Studio's installers | **Permitted by the licence** with LICENSE and NOTICE. Stated [O1, O2]. Studio does not bundle it (ADR 0001), an engineering choice. | **Not permitted.** Stated: the CLI is "All rights reserved" [A7]. The Commercial Terms grant use of the services, not redistribution, and forbid duplicating them [A11]. [A1] covers preinstalling or running Claude Code in products such as hosted sandboxes, not shipping it in an installer. Redistribution would need a separate agreement. Reading. |
| Depend on the vendor SDK as a library | **Permitted.** Stated: the Codex SDK is Apache-2.0 [O3]. Not needed: Studio speaks the app-server protocol. | TypeScript SDK: proprietary, Commercial Terms. Stated [A5, A8]. Python SDK: MIT code, but its wheels carry the proprietary CLI. Stated [A9]. Usable only as an optional dependency the user installs; not redistributable. Reading. |
| Runtime signed in with the user's own subscription through the runtime's own flow; Studio starts it as a subprocess | **Permitted for a local, open-source app; never for commercial or hosted services.** Stated [O4]. Whether this covers a *new* integration, since OpenAI recommends Sign in with ChatGPT instead, is **unclear** [O4]. | **Unclear.** The terms do not prevent an end user signing in to the unmodified binary with their own subscription [A1]. But Anthropic's preferred route for third-party tools, "including open-source projects", is an API key or a cloud provider; it may allow certain third-party tools at its discretion and may bill that use to usage credits [A16]. And `claude -p` is documented as the Agent SDK via the CLI [A3, A5]. Stated sources; see section 2. |
| Studio starts the runtime's own subscription login from its interface | **Permitted**, with the same limits as the row above. The app-server's `account/login/start` returns a browser URL or a device code [O4, L1]. Stated. | `/login` is not available in `-p` mode [A3]. `claude auth login` runs Anthropic's browser flow from a shell [A2]. Stated. Studio starting it from its own interface would amount to offering a Claude login, which is **unclear**, so the user runs it in the terminal panel. Reading. |
| Studio's own subscription sign-in, with Studio holding the OAuth tokens | **Permitted for open-source, locally hosted apps** through Sign in with ChatGPT (ChatGPT plan usage), under the SIWC Terms. Stated [O6, O10]. | **Not permitted.** Stated [A1, A5, A12]. |
| Studio passes ChatGPT tokens to the app-server (`chatgptAuthTokens`) | **Not for Studio.** The docs call it experimental, for hosts that already own the auth lifecycle [O4]. The installed schema marks it "FOR OPENAI INTERNAL USE ONLY" [L1]. Stated. | Not applicable. |
| The user's own API key | **Permitted.** Stated [O4, O5]. | **Permitted**, and the preferred path for third-party tools, including open-source projects. Stated [A1, A16]. Max, Ultra and Team plans include monthly API credits that cover `claude -p` run with an API key from the plan's linked Console organization [A17, A18]. Stated. That a key used through Studio draws on them: Reading. |
| The user's own cloud-provider credentials | Amazon Bedrock login exists but is experimental in the app-server. Stated [O4]. | **Permitted**: Amazon Bedrock, Google Cloud's Agent Platform, Microsoft Foundry. Stated [A1, A2]. |
| Claude Agent SDK with subscription credentials | Not applicable. | A third-party product may not offer Claude.ai login or subscription limits, including through the Agent SDK, unless Anthropic has approved it. Stated [A5]. A user's own Agent SDK use on their own plan draws on the plan's limits [A17]. |
| Studio collects, stores, proxies or reuses credentials | Outside SIWC: **not permitted**; accounts may not be shared or made available to others. Stated [O12]. Under SIWC: tokens only through OpenAI's flow and stored only locally, under the user's control. Stated [O10]. | **Not permitted** for Claude.ai credentials and session tokens. Stated [A1]. The user's own API key may be configured for their own use. Stated [A1]. |
| Paid, hosted, resold or pooled subscription use | **Not permitted** through app-server sign-in [O4]. SIWC for paid or remotely hosted apps goes through an OpenAI interest form [O6], and SIWC forbids pooling or sharing plan usage [O10]. Stated. | **Not permitted.** Stated [A1, A12, A16]. |

## 1. Software licences

| Component | Licence | Launch the user's copy | Bundle in Studio's installer | Apache-2.0 project depends on it |
| --- | --- | --- | --- | --- |
| Codex CLI and app-server (`openai/codex`, npm `@openai/codex`) | Apache-2.0, with a NOTICE file that credits Ratatui (MIT) [O1, O2, O3]. | Yes. Stated. | Yes, if Studio ships the licence, the NOTICE and change notices (Apache-2.0 section 4). Stated. The licence grants no trademark rights (section 6) [O1]. | Yes. Stated. |
| Codex SDK (npm `@openai/codex-sdk`) | Apache-2.0 [O3]. | Not applicable. | Yes, on the same conditions. Stated. | Yes. Stated. |
| Claude Code CLI (`anthropics/claude-code`, npm `@anthropic-ai/claude-code`) | "© Anthropic PBC. All rights reserved." Use is subject to the Commercial Terms [A7]. The npm licence field says "SEE LICENSE IN README.md" [A7]. The docs apply the Commercial Terms to Team, Enterprise and API users and the Consumer Terms to Free, Pro, Max and Ultra users [A1]. | Yes, unmodified, with every built-in sign-in method left available [A1]. Stated. Whether Studio's maintainers must accept the Commercial Terms is unclear. | No. The CLI is all rights reserved [A7]. Stated. The Commercial Terms permit use of the services (A.1) and forbid duplicating them (D.4) [A11], and [A1] covers preinstalling or running Claude Code in products such as hosted sandboxes. Redistribution in an installer would need a separate agreement. Reading. | Not applicable: Studio launches the CLI as a separate program. |
| Claude Agent SDK for TypeScript (`@anthropic-ai/claude-agent-sdk`) | "All rights reserved", subject to the Commercial Terms [A8]. The SDK docs say the Commercial Terms govern its use, including in products for your own customers [A5]. | Not applicable. | No. Stated. | Only as an optional dependency that the user installs. Studio cannot redistribute it. Reading. |
| Claude Agent SDK for Python (`claude-agent-sdk`) | MIT for the package code [A9]. Platform wheels bundle the Claude Code CLI binary [A9], which keeps its own terms [A5, A7]. | Not applicable. | Not the wheels, because they contain the CLI. Reading. | The MIT code, yes. Stated. But installing or freezing the wheel brings in the proprietary CLI and the Commercial Terms. Reading. |

Two practical consequences:

- Studio's PyInstaller sidecar and its Python wheel must not include `claude-agent-sdk`, because a frozen build would contain the Claude Code binary. The same applies to the frontend bundle and the TypeScript SDK. Both npm packages pull in their binaries through platform packages: `@anthropic-ai/claude-code-<platform>` and `@anthropic-ai/claude-agent-sdk-<platform>`. `@openai/codex-sdk` depends on `@openai/codex`, which pulls in `@openai/codex-<platform>` [A7, A8, O3]. Reading.
- Codex may legally be bundled, but Studio would then own its updates, its signing and its NOTICE. The v2.0 plan asks Studio to "detect and configure the installed Codex runtime", so ADR 0001 does not bundle it. This is an engineering choice, not a licence requirement.

## 2. Authentication paths

### Codex

Sign-in paths:

- **ChatGPT account.** Codex is included in every ChatGPT plan, "including Free and Go" [O17]. Codex Cloud is limited to eligible paid tiers [O17]. Sign-in uses a browser flow or a device code (beta); device-code login must first be enabled in the account's security settings or by a workspace admin [O5].
- **OpenAI API key.** Billed at API rates. "API keys are still the recommended default for automation" [O5].
- **Codex access tokens.** Enterprise workspaces only, for "trusted scripts, schedulers, and private CI runners" [O5].
- **Organization gateways and Amazon Bedrock.** Bedrock login in the app-server is marked experimental [O4, L1].

The app-server exposes these through `account/login/start` [O4, L1]. The help of CLI 0.160.1 labels the `codex app-server` subcommand itself "[experimental]" [L1].

| Type | What it does | Status |
| --- | --- | --- |
| `apiKey` | The client passes an API key; Codex stores it. | Not marked experimental. |
| `chatgpt` | Codex runs the OAuth flow, stores and refreshes the tokens. The client opens the returned `authUrl` in a browser. | Not marked experimental. |
| `chatgptDeviceCode` | The same, with a verification URL and a one-time code. | Not marked experimental. |
| `chatgptAuthTokens` | The host app supplies and refreshes ChatGPT tokens. | The docs say experimental, "intended for host apps that already own the user's ChatGPT auth lifecycle" [O4]. The schema of CLI 0.160.1 says "[UNSTABLE] FOR OPENAI INTERNAL USE ONLY - DO NOT USE" [L1]. |
| `amazonBedrock`, `amazonBedrockAccessKeys` | Managed Bedrock credentials. | Experimental [O4, L1]. |

What a third-party application may drive:

- **App-server sign-in.** The app-server page says that a local or open-source application built on app-server authentication ["can continue using it, though we recommend migrating to Sign in with ChatGPT"](https://learn.chatgpt.com/docs/app-server), and that app-server authentication "has never been permitted for commercial or hosted services" [O4]. Stated: a local or open-source app may use app-server sign-in, so Studio may start the user's app-server and trigger its `chatgpt` or `chatgptDeviceCode` login; commercial and hosted services may not. Unclear: the sentence is addressed to apps already built, and it does not say whether a new integration such as Studio v2.0 should start there or on Sign in with ChatGPT.
- **Sign in with ChatGPT (SIWC), ChatGPT plan usage.** These docs ["explain ChatGPT plan usage for open-source and locally hosted apps"](https://developers.openai.com/siwc/token-sharing-open-source); paid or remotely hosted apps must use an interest form [O6]. The open-source flow registers the app dynamically and "needs neither a client secret nor a partner API key" [O9]. The app holds the OAuth tokens and passes the access token to its app-server child process through a custom model provider [O7]. Stated. The [SIWC Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) (effective 2026-11-04) then require, among other things [O10]:
  - the app's own name at sign-in, and no impersonation of OpenAI or another project;
  - tokens obtained only through OpenAI's flow, and persistent storage "local and under the user's control";
  - requests that originate from the user's own runtime, for the authenticated user, with express consent before background use;
  - use of the plan only for the connected app, never "general-purpose API access for other tools";
  - no multiple accounts, account rotation, pooling, resale or sharing of plan usage or tokens;
  - no charge: users must be able to use their plan without paying the app;
  - a privacy notice, security measures, and prompt reports of vulnerabilities to OpenAI.
- SIWC is a preview. Hosted Responses tools such as file search, Code Interpreter and hosted MCP are unsupported, and the app must restart the app-server to renew a token [O8]. The UI/UX guidelines ask for a "Continue with ChatGPT" button, a first-use notice and a "Using ChatGPT plan" indicator with a "Manage usage" link [O11].
- **Client identity.** The app-server uses `clientInfo.name` to identify the client "for the OpenAI Compliance Logs Platform"; enterprise integrations should ask OpenAI to add it to a known-clients list [O4]. Under SIWC it is "the request originator for attribution" [O7]. Studio must send its own name. Stated.

Programmatic and automated use:

- The Terms of Use forbid automatically or programmatically extracting data or Output, and circumventing rate limits [O12]. Stated.
- OpenAI recommends the Codex SDK and API keys as the default for CI and automation [O4, O5]. It also documents ChatGPT sign-in on trusted CI runners, as an advanced guide, and Codex access tokens for enterprise automation [O5]. Stated.
- SIWC allows "expressly authorized automations or background processes" with prior consent [O10]. Stated. Interactive Studio sessions that the user starts fit these terms. Unattended batch runs on a ChatGPT plan are a weaker fit, and an API key is the documented choice. Reading.
- The Usage Policies require OpenAI's approval for a "model-access intermediary platform" that lets third parties access OpenAI models directly, but not for an app that integrates models to power its own features [O14]. Studio is the second kind as long as it exposes no general model endpoint. Reading.

### Claude Code

Sign-in paths [A2]:

- **Claude subscription**, through claude.ai login: Pro, Max and Ultra; Team and Enterprise through an admin invitation. Administrators can force the login method and organization. The legal page includes Free among the plans whose purchasers OAuth serves [A1], but the authentication page lists only Pro, Max and Ultra for individuals [A2]. Whether Free accounts can use Claude Code is unclear.
- **Claude Console**, with or without an API key; `ANTHROPIC_API_KEY`; `apiKeyHelper`.
- **Cloud providers**: Amazon Bedrock, Google Cloud's Agent Platform and Microsoft Foundry. Also a self-hosted gateway with corporate SSO.
- **A one-year OAuth token** from `claude setup-token`, for "CI pipelines, scripts, or other environments where interactive browser login isn't available" [A2].

What a third-party application may drive:

- **Product developers.** The legal page says subscription OAuth is "designed to support ordinary use of Claude Code and other native Anthropic applications" [A1]. Developers of products, including those using the Agent SDK, should use API key authentication through Claude Console or a supported cloud provider [A1]. Third-party developers may not offer Claude.ai login in their own applications, or ["route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users"](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) [A1]. Stated.
- **Third-party tools on subscription plans.** The Help Center article on signing in, which the legal page links from its OAuth bullet, says [A16]:
  - the preferred way for third-party tools, "including open-source projects", is an API key through Claude Console or a supported cloud provider, or linked billing in apps that offer it;
  - Anthropic "may at its discretion allow" paid subscribers who have enabled usage credits to use certain third-party tools, and may draw that use from usage credits rather than subscription limits;
  - tools that misrepresent their identity or "route third-party traffic against subscription limits" are prohibited;
  - developers building for others should use API keys or linked billing.

  Stated. If a third-party app may use a subscription at all, Anthropic allows it case by case, and it may cost the user usage credits.
- **The user's own headless use.** The Agent SDK help article says that the Agent SDK, `claude -p` "and third-party app usage still draw from your subscription limits" (update of 2026-06-15) [A17], and `setup-token` is documented for CI pipelines and scripts [A2]. Stated. The Consumer Terms forbid automated or non-human access except with an API key or "where we otherwise explicitly permit it" [A10]. These pages are such a permission, so the Consumer Terms do not stop a user's own `claude -p` on their own plan. Reading. The open question is only whether a third-party product may drive it.
- **Whether Studio may drive a subscription-signed `claude -p` is unclear.** The strongest passages on each side:
  - Stricter: `claude -p` is "the Agent SDK via the CLI" [A3]. The Agent SDK overview tells developers who drive the agent loop from another language to run the CLI as a subprocess with `-p` and JSON output [A5], which is Studio's design. Unless approved, third parties may not offer "claude.ai login or rate limits for their products" [A5]. And the Help Center makes subscription use by third-party tools discretionary [A16].
  - Looser: products that run Claude Code may not remove any built-in sign-in method, "including methods that permit signing in with a Claude account" [A1]. The terms do not prevent a user's own subscription in the unmodified binary, "including where a platform hosts Claude Code" [A1].
  - Both ways: advertised limits "assume ordinary, individual usage of Claude Code and the Agent SDK" [A1]. That limits volume, but it also assumes that individuals use the Agent SDK on subscriptions.

  Our first reading was that the requests are the user's own, from the user's machine and through the official binary, so Studio is not routing requests on the user's behalf. [A16] makes the stricter reading at least as plausible.
- **Running the interactive `claude` in Studio's terminal panel** is ordinary use of Claude Code. Reading. This holds only while the terminal panel is a plain terminal: Studio sends no input to it and reads no output from it. It is the lowest-risk way for a subscription user to work with Claude inside Studio.
- **Agent SDK.** A third-party product may not offer Claude.ai login or subscription limits, including through the Agent SDK, unless Anthropic has approved it [A5]. The SDK documents API keys and cloud providers [A6]. Stated.
- **Monthly API credits.** Since 2026-10-07, Max, Ultra and Team plans include monthly API credits: $100 for Max, $200 for Ultra, and $20 or $100 per Team seat, pooled and capped at $500. Free, Pro and Enterprise plans are not eligible. The credits cover the Agent SDK and `claude -p` run with an API key from the plan's linked Console organization, but not interactive Claude Code [A17, A18]. Nor do they cover Claude on Amazon Bedrock, Google Cloud Vertex AI (the Agent Platform of [A1, A2]) or Microsoft Foundry, or Claude usage in third-party apps that is billed through linked billing [A18]. Stated. Everyone with an API key in that organization draws on the same balance [A18], so a key from it used in Studio's agent panel should draw on the credits. Reading: the credit FAQ covers `claude -p` "when you run them yourself with an API key from your linked Claude Console organization" [A18], and the Supplemental Credit Terms were not read.
- **Usage Policy.** The policy effective 2026-12-08 forbids providing access to Claude through unauthorized means, including services that "route requests through consumer subscriptions" or misrepresent the product or client in use [A12]. Stated. It took effect two days before this review.
- **Announced changes.** `--bare` "will become the default for `-p` in a future release" [A3], and in bare mode Claude Code "never reads OAuth credentials or the system keychain" [A3]. Once that ships, headless runs will not use a subscription login unless a supported flag restores it. Stated (announced, no date). Separately, Anthropic paused a previously announced change to Agent SDK usage on plans on 2026-06-15 [A17]. The article does not describe the change or say whether it will resume.
- **Credential precedence.** When several credentials are present, Claude Code uses the first of: cloud-provider variables, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `apiKeyHelper`, `CLAUDE_CODE_OAUTH_TOKEN` (a subscription token from `setup-token`), an Anthropic profile named in `ANTHROPIC_PROFILE`, and the `/login` sign-in [A2]. In `-p` mode an `ANTHROPIC_API_KEY` in the environment is always used [A2]. Managed `forceLoginMethod` or `forceLoginOrgUUID` settings block `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and `apiKeyHelper` at startup [A2]. `claude auth status` reports the active method as `authMethod` [A2]. Stated. Studio's credential indicator must therefore recognize an inherited `CLAUDE_CODE_OAUTH_TOKEN` as a subscription credential, and on managed machines a key that Studio passes may be refused. Reading.
- **Rate limits.** Pro and Max have a five-hour session limit and a weekly limit, shared across Claude and Claude Code [A15]. Anthropic may enforce its credential rules "without prior notice" [A1].

## 3. What Studio must never do with credentials

From the providers' terms. Every item is stated unless marked otherwise.

Anthropic:

- Never collect, store or intermediate Claude.ai credentials or session tokens. Sign-in must complete through Anthropic's own flow [A1].
- Never offer a Claude.ai login of its own, and never route requests through a consumer plan on a user's behalf [A1, A5, A12]. Never route third-party traffic against subscription limits [A16].
- Never pay for, resell or intermediate Claude usage. Each user authenticates with their own key, plan or cloud credential [A1].
- Never modify the Claude Code binary, and never remove, disable or restrict a sign-in method built into it [A1].
- Never misrepresent the product or client in use [A12, A16].
- Never share a user's login, API key or credentials with anyone else [A10].
- Reading: Studio must not read the Claude Code credential store or keychain entry, and must not accept or store a `claude setup-token` token. That token is a Claude.ai OAuth token.

OpenAI:

- Never share a user's account credentials or make an account available to anyone else [O12]. Under business terms, never share credentials between users or buy, sell or transfer API keys [O15].
- Never ask for ChatGPT passwords or session cookies; obtain SIWC tokens only through OpenAI's flow [O10].
- Store SIWC tokens only locally and under the user's control, never in a remote or managed environment [O10]. Keep them out of browser storage, source control, logs, analytics and support transcripts, and never put them in URLs [O9].
- Never pool, transfer, resell or share plan usage or tokens, or use one user's plan for another user's requests [O10].
- Never circumvent rate or usage limits [O12, O15].
- Reading: Studio must not use `chatgptAuthTokens` [O4, L1], and must not read Codex's credential file. OpenAI says to treat that file "like a password" [O5].

## 4. Names and marks

OpenAI:

- Use OpenAI's name and logo only as the Brand Guidelines allow [O12]. The guidelines allow a logo only where it "directly relates to OpenAI services", and logo use needs permission [O16]. They forbid implying endorsement or sponsorship, showing OpenAI marks more prominently than your own, and using the GPT brand in product names. They do not permit "model names in app titles" [O16]. Stated.
- Under SIWC, use OpenAI names, logos and buttons only as authorized, and use the approved "Continue with ChatGPT" button [O10, O11]. Stated.
- The guidelines say nothing specific about the name "Codex". Studio may name Codex and ChatGPT in plain text to say what a provider runs, for example "Codex (OpenAI)" in the provider list or "works with OpenAI Codex" in the docs. Studio should show no OpenAI logo except the SIWC elements in OpenAI's UI/UX guidelines, which put the ChatGPT logo on the "Continue with ChatGPT" button, the first-use notice and the "Using ChatGPT plan" indicator [O11]. Reading.

Anthropic:

- A product may say accurately, in plain text, that it has Claude Code preinstalled or that it "runs Claude Code" [A1]. It may not use the Claude Code or Anthropic names or logos in its own product, feature or company name, in its logo, or in a way that suggests Anthropic built, endorses or partners with it [A1]. Other uses need written permission under the Trademark Guidelines [A1, A13]. Stated.
- Products built on the Agent SDK may say "Claude Agent", "Claude" inside a menu already labelled "Agents", or "{YourAgentName} Powered by Claude". They may not say "Claude Code" or "Claude Code Agent", or use Claude Code-branded ASCII art or look-alike visuals [A5]. Stated.
- A Studio provider that runs the real `claude` CLI may say in plain text that it runs Claude Code [A1]. Whether it may carry the bare name "Claude Code" as its label is unclear: `claude -p` is documented as the Agent SDK via the CLI [A3], and the Agent SDK branding rules forbid that name [A5]. Until Anthropic answers question 6, Studio describes the provider in the permitted form, as one that "runs Claude Code", and does not use "Claude Code" as the provider's name. A provider built on the Agent SDK would be "Claude Agent". Reading.

## 5. Data

In every path the runtime sends prompts, and any project content the agent reads, to the provider for inference. "Local workflows run on your device; cloud tasks run in OpenAI-managed environments" [O17]. Studio cannot keep data local once a remote model is in use.

| Runtime and sign-in | Governing terms | Training | Retention |
| --- | --- | --- | --- |
| Codex, personal ChatGPT plan (Free, Go, Plus, Pro) | OpenAI Terms of Use and Service Terms [O12, O13] | The user's ChatGPT training setting applies to Codex; on individual plans, content may train models unless the user turns training off [O17, O18]. Feedback ratings can send the whole conversation for training even when training is off [O18]. Stated. | No Codex-specific period found. Unclear. |
| Codex, ChatGPT Business, Enterprise or Edu | Services Agreement [O15] | Not used for training by default [O17, O18, O19]. Stated. | Deleted business conversations are removed within 30 days [O19]. A Codex-specific period was not found. |
| Codex through SIWC plan usage | SIWC Terms, which incorporate the Terms of Use and Service Terms [O10] | Not stated. Requests are sent with `store: false` [O6, O8]. Unclear. | Unclear. |
| Codex, API key | Services Agreement [O15] | Not used for training unless the customer opts in [O15, O19]. Some API content may train safety classifiers [O18]. Stated. | Up to 30 days for abuse monitoring; zero data retention for eligible customers on request [O19]. Stated. |
| Claude Code, Free, Pro, Max or Ultra | Consumer Terms [A1, A4] | Used for training when the model-improvement setting is on [A4]; the Consumer Terms describe it as an opt-out [A10]. Feedback and content flagged for safety review can be used even after opting out [A10]. Stated. | 30 days if training is off; up to 5 years, de-identified, if it is on [A4, A14]. Sessions flagged for a Usage Policy violation: inputs and outputs up to 2 years, trust-and-safety scores up to 7 years. Feedback and bug reports: 5 years [A14]. Transcripts sent with `/feedback`, `/bug` or `/share`: 5 years [A4]. Stated. |
| Claude Code, Team, Enterprise or Console API key | Commercial Terms [A1, A4, A11] | Not used for training unless the organization opts in [A4]. Stated. | 30 days standard; zero data retention per organization on Enterprise after an eligibility check [A4]. For models Anthropic designates as Covered Models, it may retain data for safety review, overriding zero data retention [A19, section F]. Stated. |
| Claude Code through a cloud provider (Bedrock, Agent Platform, Foundry) | The user's existing commercial agreement [A1], and the cloud provider's agreement. Reading. | Not used for training [A4]. Stated. | Set by the cloud provider's agreement; the retention section of [A4] covers only Team, Enterprise and API. Reading. For Covered Models, Anthropic may retain data for safety review, also through cloud platforms [A19, section F]. Stated. |
| Claude Agent SDK with an API key | Commercial Terms [A5] | As for the API above. Reading. | As for the API above, including Covered Models. Reading. |

Other data flows Studio should disclose:

- Claude Code sends usage metrics by default when it uses the Claude API. It sends error reports by default only for Pro, Max and Ultra sign-ins on v2.1.198 or later. Both can be disabled with environment variables, and both are off by default with Bedrock, Agent Platform and Foundry. Session-quality surveys and the WebFetch domain safety check, which sends the requested hostname to Anthropic, run with every provider [A4]. Stated.
- Claude Code keeps session transcripts on the user's machine, in plain text, for 30 days by default (`cleanupPeriodDays`) [A4]. Stated.
- The Codex app-server keeps analytics off unless started with `--analytics-default-enabled`, a flag meant for first-party clients [L1]. Studio should not pass it.

## 6. Usage policies that bear on an RNA and biology workspace

Flags only, without analysis:

- OpenAI's Usage Policies (effective 2026-11-20) prohibit weapons development, including CBRNE. They require human review before automating high-stakes actions in sensitive areas. Their 2026-10-21 changelog clarifies the rule on training other models: OpenAI models and outputs may not be used to prepare training material or signals for models "intended as alternatives to or substitutes for" OpenAI models or services [O14].
- OpenAI's Service Terms say the services are not intended for diagnosing or treating health conditions [O13].
- Anthropic's Usage Policy (effective 2026-12-08) prohibits work on biological weapons and on modifying biological agents to increase lethality, transmissibility or virulence. It also prohibits using outputs to train any AI model without prior authorization from Anthropic [A12]. This is broader than OpenAI's rule, and it is the one that matters for Studio agents that train RNA predictors or probes.
- Anthropic runs real-time safeguards in select domains, and "encountering a block does not by itself indicate a violation" [A12]. It offers a Life Sciences Verification Program for adjusted safeguards [A12]. Studio should report a provider-side block to the user as a block, not as an error of its own.
- Anthropic's high-risk categories include medical recommendations. They exclude internal research and analysis that is not the final recommendation, and lab automation with non-hazardous materials [A12].

## 7. Latest changes and announced changes

Where a page shows only a relative date, the date below is derived from it at retrieval on 2026-12-10.

| Page | Date shown | Announced change |
| --- | --- | --- |
| OpenAI Terms of Use [O12] | Effective 2026-01-01 | None. At least 30 days' notice of materially adverse changes. |
| OpenAI Service Terms [O13] | Updated 2026-11-13 | None. |
| OpenAI Usage Policies [O14] | Effective 2026-11-20; changelog 2026-10-21 | None. |
| OpenAI Services Agreement [O15] | Updated 2025-12-01, effective 2026-01-01 | None. |
| Sign in with ChatGPT Terms [O10] | Effective 2026-11-04 | SIWC plan usage is a preview [O8]. |
| Codex App Server docs [O4] | None shown. The app-server README on GitHub last changed 2026-12-10. | Migration to SIWC recommended; no deadline. |
| Codex Authentication docs [O5], SIWC developer docs [O6–O9, O11], Brand Guidelines [O16] | None shown | None. |
| Help: Using Codex with your ChatGPT plan [O17] | Updated 2026-12-10 (derived) | None. |
| Help: How your data is used [O18] | Updated about 2026-12-04 (derived) | None. |
| OpenAI Enterprise privacy [O19] | Updated 2026-01-08 | None. |
| Codex LICENSE and NOTICE [O1, O2] | Last changed 2025-04-16 and 2026-04-25 | None. |
| Claude Code docs: legal, authentication, headless, data usage [A1–A4]; Agent SDK overview [A5] | None shown | `--bare` to become the default for `claude -p` [A3]; no date. |
| Anthropic Consumer Terms [A10] | Effective 2025-10-08 | None. |
| Anthropic Commercial Terms [A11] | Effective 2025-06-17 | None. Updates take effect 30 days after posting. |
| Anthropic Usage Policy [A12] | Effective 2026-12-08 | None. |
| Anthropic Trademark Guidelines [A13] | Effective 2024-08-01 | None. |
| Anthropic Privacy Center: retention [A14] | 2026-07-01 | None. |
| Claude Help: Claude Code with a Pro, Max or Ultra plan [A15] | Updated 2026-12-09 | None. |
| Claude Help: Log in to your Claude account [A16] | Updated 2026-12-08 | None. |
| Claude Help: Claude Agent SDK with your Claude plan [A17] | 2026-10-30, with updates of 2026-06-15 and 2026-10-07 | A previously announced change to Agent SDK usage on plans, paused on 2026-06-15; it could resume. Monthly API credits from 2026-10-07. |
| Claude Help: Monthly API credits [A18] | Updated 2026-11-17 | None. |
| Anthropic Service Specific Terms [A19] | Effective 2026-08-31 | None. |
| Claude Code LICENSE.md, Agent SDK licences [A7–A9] | Last changed 2025-05-22 (CLI), 2025-09-27 (TypeScript SDK), 2025-06-12 (Python SDK) | None. |

Not read or not available:

- The npm package pages returned HTTP 403 to the fetcher, so licence fields and versions come from the npm registry API.
- `anthropic.com/legal/trademark` returned 404; the Trademark Guidelines page was read instead.
- Not read: OpenAI's EU Terms of Use and Privacy Policy, the Codex enterprise compliance pages, and the end of the Services Agreement (cut off by the fetcher). Also not read: Anthropic's Life Sciences Verification Program, the Supplemental Credit Terms for monthly API credits, and the full text of the Commercial Terms (read in part, including sections A.1, D.2 and D.4).
- Not read: Anthropic's Supported Regions Policy, which Commercial Terms section D.2 incorporates, and OpenAI's supported-countries pages. They matter only if the maintainers are held to the providers' business terms. Read them if Anthropic question 2 is answered yes.

## What this means for Studio

Allowed integration patterns:

1. **Detect, do not bundle.** Find the user's `codex` and `claude`, show their versions, and link to the official installers. Keep both out of Studio's installers, sidecar and wheel, and keep the Claude Agent SDK out as well. Not bundling Codex is an engineering choice; its licence permits bundling.
2. **Codex through the app-server.** Start `codex app-server --listen stdio://` as a child process. Initialize it with Studio's own `clientInfo` (the name `isd_studio` and the title "ISD Studio"), never another client's name. The WebSocket transport is experimental and unsupported, so do not use it [O4].
3. **Codex sign-in owned by Codex.** Read the existing sign-in with `account/read`. Start ChatGPT sign-in with `account/login/start` (`chatgpt` or `chatgptDeviceCode`) and open the returned URL in the system browser. Pass a user's API key once with `apiKey` and let Codex store it. Studio stores no OpenAI credential. Permitted for a local or open-source app, never for a commercial or hosted service [O4].
4. **Codex through SIWC.** OpenAI's recommended path, under the SIWC Terms and UI/UX guidelines. Studio would hold the user's tokens in OS-protected local storage and restart the app-server to renew them. This is the fallback if OpenAI says new integrations must use it.
5. **Claude Code through the user's own `claude`.** Launch the user's unmodified CLI in the project folder (`-p` with stream-JSON input and output).
   - In the agent panel, the supported credential is the user's own API key or cloud credential [A1, A16]. Max, Ultra and Team subscribers are expected to be able to use their plan's monthly API credits through a key from their linked Console organization [A17, A18], pending Anthropic question 8.
   - Subscription sign-in in the agent panel ships only with Anthropic's written confirmation or published terms that expressly cover it [A16]. Plan for `--bare` becoming the default and for the paused plan-usage change resuming [A3, A17].
   - Studio supplies the key to `claude` through the environment or through an `apiKeyHelper` named in `--settings`, and F02 decides which. It writes no `forceLoginMethod` or other managed settings and changes no Claude Code configuration, so no built-in sign-in method is disabled [A1, A2].
6. **User-supplied Anthropic API key.** Studio may keep the user's own Console key in the OS keychain and pass it to `claude` through the environment or an `apiKeyHelper` [A1, A2, A3]. Show that it overrides a subscription login in `-p` mode, recognize an inherited `CLAUDE_CODE_OAUTH_TOKEN` as a subscription credential, and report managed settings that block the key instead of working around them [A2].
7. **Terminal panel.** Let users run interactive `codex` and `claude` in Studio's terminal, including to sign in. The terminal is a plain terminal: Studio sends no input to it and reads no output from it. Under that condition this is ordinary use of each runtime. Reading.
8. **Plain-text names.** Use "Codex" as a text label for the Codex provider. Describe the Claude provider as one that runs Claude Code until Anthropic answers question 6. Use no logos, except the SIWC elements in OpenAI's UI/UX guidelines under SIWC.
9. **Plain data statements.** Tell users, per provider and sign-in, which terms apply, whether their sessions may train models, and how long data is kept (section 5), including Covered Models and the transcripts Claude Code keeps locally. Find out which models are Covered Models before the user guide is written.

Not allowed:

- A Studio-built Claude sign-in. Reading or copying Claude Code or Codex credential stores. Accepting pasted `setup-token` tokens, ChatGPT tokens or cookies.
- The Claude Agent SDK with a subscription, and `chatgptAuthTokens`.
- Proxying requests, exposing a general model endpoint to other tools, sharing one user's plan with another user, routing third-party traffic against subscription limits, or a hosted or multi-user Studio that runs on subscriptions.
- Charging users for using their own plan, or reselling or intermediating usage.
- Modifying the Claude Code binary, removing or restricting its sign-in methods (including through managed settings), or presenting Studio as another client.
- "Claude Code", "Codex", "ChatGPT", "GPT" or "Anthropic" in Studio's own product or feature names. Provider logos without permission.

## Questions to put to OpenAI and Anthropic

Each list can be sent as it stands. ISD Studio is a free, open-source (Apache-2.0) desktop workspace for RNA and biology research. It launches the user's own installed `codex` and `claude` on the user's machine and bundles neither.

OpenAI:

1. May a new, free, local, open-source desktop app use the app-server's own ChatGPT sign-in (`account/login/start` with `chatgpt` or `chatgptDeviceCode`)? Or should it start on Sign in with ChatGPT plan usage? Is there a date after which app-server sign-in stops for such apps?
2. The Codex App Server documentation says app-server authentication "has never been permitted for commercial or hosted services". Studio is Apache-2.0, so others may build paid or hosted versions. Does this rule bind only those distributors? What should our documentation tell them?
3. Under Sign in with ChatGPT plan usage, where requests are sent with `store: false`, does the user's ChatGPT training setting apply, and what retention applies? What retention applies to Codex sessions under a personal ChatGPT plan?
4. Studio sends `clientInfo.name` `isd_studio` to the app-server. Should `isd_studio` be added to the known-clients list for enterprise users?
5. Please confirm that `chatgptAuthTokens` is not for third parties. The Codex App Server documentation calls it experimental. The schema that Codex CLI 0.160.1 generates with `codex app-server generate-json-schema` marks it "FOR OPENAI INTERNAL USE ONLY".
6. May Studio show "Codex" and "ChatGPT" as text in its provider picker and docs? Is there an approved Codex mark for "works with" use?
7. The Sign in with ChatGPT Terms allow "expressly authorized automations or background processes" with prior consent. Does that consent cover a long agent turn that continues while the user is away from the window?

Anthropic:

1. May a free, open-source, local desktop app start the user's own, unmodified `claude -p` with stream-JSON when the user signed in with their own Pro, Max or Ultra subscription through Anthropic's flow? The Claude Code page "Run Claude Code programmatically" describes `claude -p` as "the Agent SDK via the CLI". The Help Center article "Log in to your Claude account" says Anthropic "may at its discretion allow" certain third-party tools on paid plans. Does this case fall under the Agent SDK rule, under that discretionary allowance, or under neither? If it is allowed, does the use draw on the subscription limits or on usage credits, and must the user enable usage credits first?
2. The Claude Code "Legal and compliance" page says that "preinstalling or running Claude Code in your products or services" requires agreeing to the Commercial Terms. If Studio only launches the user's own installation on the user's machine, must the Studio maintainers accept the Commercial Terms?
3. The page "Run Claude Code programmatically" says `--bare` will become the default for `-p`. When it does, will a supported flag keep subscription sign-in available in headless mode? The Help Center article "Use the Claude Agent SDK with your Claude plan" says a change to Agent SDK usage was paused on 2026-06-15. Will it resume, and with what notice?
4. Can Claude Free accounts use Claude Code? The "Legal and compliance" page lists Free among the plans that OAuth serves, but the "Authentication" page lists only Pro, Max and Ultra for individuals.
5. Is there an approval process for subscription use by third-party tools, through `claude -p` or the Agent SDK, for a free, open-source research tool?
6. The "Legal and compliance" page lets a product say in plain text that it "runs Claude Code". The Agent SDK overview forbids products built on the Agent SDK to use the name "Claude Code", and `claude -p` is described as the Agent SDK via the CLI. May Studio label its provider "Claude Code" in plain text when it runs the actual CLI through `claude -p`?
7. Does the Life Sciences Verification Program apply to users who reach Claude Code through a third-party desktop app? Is there guidance for RNA biology tools?
8. The Help Center article "Monthly API credits for Max, Ultra, and Team plans" says the credits cover `claude -p` "when you run them yourself with an API key from your linked Claude Console organization". It also says they do not apply to Claude usage in third-party apps that is billed through linked billing; Studio uses no linked billing. Do they also cover `claude -p` runs that a third-party desktop app starts with such a key?
9. Which models are currently designated Covered Models under section F of the Service Specific Terms?
10. May Studio start `claude auth login` from its own interface, so that Anthropic's own browser sign-in opens from a Studio button? Or would that count as offering Claude.ai login in a third-party application, which the "Legal and compliance" page does not permit? Until we hear back, users run `claude auth login` themselves in Studio's terminal panel.

## Sources

All retrieved 2026-12-10.

| Ref | Title | URL |
| --- | --- | --- |
| O1 | openai/codex repository: README and LICENSE | <https://github.com/openai/codex>, <https://github.com/openai/codex/blob/main/LICENSE> |
| O2 | openai/codex NOTICE | <https://github.com/openai/codex/blob/main/NOTICE> |
| O3 | npm registry metadata for `@openai/codex` and `@openai/codex-sdk` | <https://registry.npmjs.org/@openai/codex>, <https://registry.npmjs.org/@openai/codex-sdk> |
| O4 | Codex App Server (developers.openai.com/codex/app-server redirects here) | <https://learn.chatgpt.com/docs/app-server> |
| O5 | Codex Authentication | <https://learn.chatgpt.com/docs/auth> |
| O6 | Sign in with ChatGPT: ChatGPT plan usage overview | <https://developers.openai.com/siwc/token-sharing-open-source> |
| O7 | Sign in with ChatGPT: Codex app-server | <https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server> |
| O8 | Sign in with ChatGPT: Preview limitations | <https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations> |
| O9 | Sign in with ChatGPT: Registration and sign-in; Accounts and sessions | <https://developers.openai.com/siwc/token-sharing-open-source/sign-in>, <https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions> |
| O10 | Sign in with ChatGPT Terms | <https://openai.com/policies/sign-in-with-chatgpt-terms/> |
| O11 | Sign in with ChatGPT: UI/UX guidelines; Request a client ID | <https://developers.openai.com/siwc/ui-ux-guidelines>, <https://developers.openai.com/siwc/request-client-id> |
| O12 | OpenAI Terms of Use | <https://openai.com/policies/terms-of-use/> |
| O13 | OpenAI Service Terms | <https://openai.com/policies/service-terms/> |
| O14 | OpenAI Usage Policies | <https://openai.com/policies/usage-policies/> |
| O15 | OpenAI Services Agreement | <https://openai.com/policies/services-agreement/> |
| O16 | OpenAI Brand (Design Guidelines) | <https://openai.com/brand/> |
| O17 | OpenAI Help: Using Codex with your ChatGPT plan | <https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan> |
| O18 | OpenAI Help: How your data is used to improve model performance | <https://help.openai.com/en/articles/5722486-how-your-data-is-used-to-improve-model-performance> |
| O19 | OpenAI Enterprise privacy | <https://openai.com/enterprise-privacy/> |
| L1 | Codex CLI 0.160.1 on the review machine: `codex --help`, `codex app-server --help` and the schema from `codex app-server generate-json-schema` | Local; no URL |
| A1 | Claude Code: Legal and compliance | <https://code.claude.com/docs/en/legal-and-compliance> |
| A2 | Claude Code: Authentication; CLI reference | <https://code.claude.com/docs/en/authentication>, <https://code.claude.com/docs/en/cli-reference> |
| A3 | Claude Code: Run Claude Code programmatically | <https://code.claude.com/docs/en/headless> |
| A4 | Claude Code: Data usage | <https://code.claude.com/docs/en/data-usage> |
| A5 | Claude Agent SDK overview (platform.claude.com redirects here) | <https://code.claude.com/docs/en/agent-sdk/overview> |
| A6 | Claude Agent SDK quickstart | <https://code.claude.com/docs/en/agent-sdk/quickstart> |
| A7 | anthropics/claude-code LICENSE.md; npm registry metadata for `@anthropic-ai/claude-code` | <https://github.com/anthropics/claude-code/blob/main/LICENSE.md>, <https://registry.npmjs.org/@anthropic-ai/claude-code> |
| A8 | anthropics/claude-agent-sdk-typescript LICENSE.md; npm registry metadata for `@anthropic-ai/claude-agent-sdk` | <https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/LICENSE.md>, <https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk> |
| A9 | anthropics/claude-agent-sdk-python LICENSE; PyPI `claude-agent-sdk` | <https://github.com/anthropics/claude-agent-sdk-python/blob/main/LICENSE>, <https://pypi.org/project/claude-agent-sdk/> |
| A10 | Anthropic Consumer Terms of Service | <https://www.anthropic.com/legal/consumer-terms> |
| A11 | Anthropic Commercial Terms of Service | <https://www.anthropic.com/legal/commercial-terms> |
| A12 | Anthropic Usage Policy | <https://www.anthropic.com/legal/aup> |
| A13 | Anthropic Trademark Guidelines | <https://www.anthropic.com/legal/trademark-guidelines> |
| A14 | Anthropic Privacy Center: model training and data retention | <https://privacy.claude.com/en/articles/10023580-is-my-data-used-for-model-training>, <https://privacy.claude.com/en/articles/10023548-how-long-do-you-store-my-data> |
| A15 | Claude Help: Use Claude Code with your Pro, Max, or Ultra plan | <https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan> |
| A16 | Claude Help: Log in to your Claude account (section "Authenticating to subscription plans") | <https://support.claude.com/en/articles/13189465-log-in-to-your-claude-account> |
| A17 | Claude Help: Use the Claude Agent SDK with your Claude plan | <https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan> |
| A18 | Claude Help: Monthly API credits for Max, Ultra, and Team plans | <https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans> |
| A19 | Anthropic Service Specific Terms | <https://www.anthropic.com/legal/service-specific-terms> |
