# Agent runtime terms: Codex and Claude Code

This is an engineering reading of the public licences, terms and documentation that govern OpenAI Codex and Anthropic Claude Code, as they stood when retrieved on 2026-12-10. It is not legal advice, and it does not replace a lawyer's review or written confirmation from OpenAI or Anthropic. Both providers changed these terms several times during 2026, and several pages carry no date. Read the sources again before each release that depends on them. It answers issue F01 of the [v2.0 plan](v2.0-plan.md) (sections 2, 5 and 11), and [ADR 0001](../adr/0001-agent-runtime-authentication.md) records the resulting decision.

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
| Bundle the runtime in Studio's installers | **Permitted by the licence** with LICENSE and NOTICE. Stated [O1, O2]. Studio does not bundle it (ADR 0001). | **Not permitted** without accepting the Commercial Terms and their conditions. Stated: the CLI is "All rights reserved" [A7], and preinstalling it requires the Commercial Terms [A1]. |
| Depend on the vendor SDK as a library | **Permitted.** Stated: the Codex SDK is Apache-2.0 [O3]. Not needed: Studio speaks the app-server protocol. | TypeScript SDK: proprietary, Commercial Terms. Stated [A5, A8]. Python SDK: MIT code, but its wheels carry the proprietary CLI. Stated [A9]. Usable only as an optional dependency the user installs; not redistributable. Reading. |
| Runtime signed in with the user's own subscription through the runtime's own flow; Studio starts it as a subprocess | **Permitted for a local, open-source app; never for commercial or hosted services.** Stated [O4]. Whether this covers a *new* integration, since OpenAI recommends Sign in with ChatGPT instead, is **unclear** [O4]. | **Permitted in our reading.** The terms do not prevent an end user signing in to the unmodified binary with their own subscription. Stated [A1]. But `claude -p` is documented as "the Agent SDK via the CLI" [A3], and product developers "should use API key authentication" [A1]. Together these make headless subscription use **unclear**. |
| Studio starts the runtime's own subscription login from its interface | **Permitted**, with the same limits as the row above. The app-server's `account/login/start` returns a browser URL or a device code [O4, L1]. Stated. | **No such interface.** `/login` is not available in `-p` mode [A3]. Studio can open a terminal where the user runs `claude` and signs in. Reading. Studio may not offer its own Claude login. Stated [A1, A5]. |
| Studio's own subscription sign-in, with Studio holding the OAuth tokens | **Permitted for open-source, locally hosted apps** through Sign in with ChatGPT (ChatGPT plan usage), under the SIWC Terms. Stated [O6, O10]. | **Not permitted.** Stated [A1, A5, A12]. |
| Studio passes ChatGPT tokens to the app-server (`chatgptAuthTokens`) | **Not for Studio.** The docs call it experimental, for hosts that already own the auth lifecycle [O4]. The installed schema marks it "FOR OPENAI INTERNAL USE ONLY" [L1]. Stated. | Not applicable. |
| The user's own API key | **Permitted.** Stated [O4, O5]. | **Permitted**, and the documented path for products. Stated [A1, A5]. |
| The user's own cloud-provider credentials | Amazon Bedrock login exists but is experimental in the app-server. Stated [O4]. | **Permitted**: Amazon Bedrock, Google Cloud's Agent Platform, Microsoft Foundry. Stated [A1, A2]. |
| Claude Agent SDK with subscription credentials | Not applicable. | **Not permitted** unless Anthropic has approved it. Stated [A5]. |
| Studio collects, stores, proxies or reuses credentials | Outside SIWC: **not permitted**; accounts may not be shared or made available to others. Stated [O12]. Under SIWC: tokens only through OpenAI's flow and stored only locally, under the user's control. Stated [O10]. | **Not permitted** for Claude.ai credentials and session tokens. Stated [A1]. The user's own API key may be configured for their own use. Stated [A1]. |
| Paid, hosted, resold or pooled subscription use | **Not permitted** through app-server sign-in [O4]. SIWC for paid or remotely hosted apps goes through an OpenAI interest form [O6], and SIWC forbids pooling or sharing plan usage [O10]. Stated. | **Not permitted.** Stated [A1, A12]. |

## 1. Software licences

| Component | Licence | Launch the user's copy | Bundle in Studio's installer | Apache-2.0 project depends on it |
| --- | --- | --- | --- | --- |
| Codex CLI and app-server (`openai/codex`, npm `@openai/codex`) | Apache-2.0, with a NOTICE file that credits Ratatui (MIT) [O1, O2, O3]. | Yes. Stated. | Yes, if Studio ships the licence, the NOTICE and change notices (Apache-2.0 section 4). Stated. The licence grants no trademark rights (section 6) [O1]. | Yes. Stated. |
| Codex SDK (npm `@openai/codex-sdk`) | Apache-2.0 [O3]. | Not applicable. | Yes, on the same conditions. Stated. | Yes. Stated. |
| Claude Code CLI (`anthropics/claude-code`, npm `@anthropic-ai/claude-code`) | "© Anthropic PBC. All rights reserved." Use is subject to the Commercial Terms [A7]. The npm licence field says "SEE LICENSE IN README.md" [A7]. The docs apply the Commercial Terms to Team, Enterprise and API users and the Consumer Terms to Free, Pro, Max and Ultra users [A1]. | Yes, unmodified, with every built-in sign-in method left available [A1]. Stated. Whether Studio's maintainers must accept the Commercial Terms is unclear. | No, unless the distributor accepts the Commercial Terms and their conditions [A1]. Stated. | Not applicable: Studio launches the CLI as a separate program. |
| Claude Agent SDK for TypeScript (`@anthropic-ai/claude-agent-sdk`) | "All rights reserved", subject to the Commercial Terms [A8]. The SDK docs say the Commercial Terms govern its use, including in products for your own customers [A5]. | Not applicable. | No. Stated. | Only as an optional dependency that the user installs. Studio cannot redistribute it. Reading. |
| Claude Agent SDK for Python (`claude-agent-sdk`) | MIT for the package code [A9]. Platform wheels bundle the Claude Code CLI binary [A9], which keeps its own terms [A5, A7]. | Not applicable. | Not the wheels, because they contain the CLI. Reading. | The MIT code, yes. Stated. But installing or freezing the wheel brings in the proprietary CLI and the Commercial Terms. Reading. |

Two practical consequences:

- Studio's PyInstaller sidecar and its Python wheel must not include `claude-agent-sdk`, because a frozen build would contain the Claude Code binary. The same applies to the frontend bundle and the TypeScript SDK. Reading.
- Codex may legally be bundled, but Studio would then own its updates, its signing and its NOTICE. The v2.0 plan asks Studio to "detect and configure the installed Codex runtime", so ADR 0001 does not bundle it.

## 2. Authentication paths

### Codex

Sign-in paths:

- **ChatGPT account.** Codex is included in every ChatGPT plan, "including Free and Go" [O17]. Codex Cloud is limited to eligible paid tiers [O17]. Sign-in uses a browser flow or a device code (beta); device-code login must first be enabled in the account's security settings or by a workspace admin [O5].
- **OpenAI API key.** Billed at API rates. "API keys are still the recommended default for automation" [O5].
- **Codex access tokens.** Enterprise workspaces only, for "trusted scripts, schedulers, and private CI runners" [O5].
- **Organization gateways and Amazon Bedrock.** Bedrock login in the app-server is marked experimental [O4, L1].

The app-server exposes these through `account/login/start` [O4, L1]:

| Type | What it does | Status |
| --- | --- | --- |
| `apiKey` | The client passes an API key; Codex stores it. | Stable. |
| `chatgpt` | Codex runs the OAuth flow, stores and refreshes the tokens. The client opens the returned `authUrl` in a browser. | Stable. |
| `chatgptDeviceCode` | The same, with a verification URL and a one-time code. | Stable. |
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
- OpenAI points CI and job automation to the Codex SDK and API keys, not to the app-server or a ChatGPT plan [O4, O5]. Stated.
- SIWC allows "expressly authorized automations or background processes" with prior consent [O10]. Stated. Interactive Studio sessions that the user starts fit these terms. Unattended batch runs on a ChatGPT plan are a weaker fit, and an API key is the documented choice. Reading.
- The Usage Policies require OpenAI's approval for a "model-access intermediary platform" that lets third parties access OpenAI models directly, but not for an app that integrates models to power its own features [O14]. Studio is the second kind as long as it exposes no general model endpoint. Reading.

### Claude Code

Sign-in paths [A2]:

- **Claude subscription**, through claude.ai login: Pro, Max and Ultra; Team and Enterprise through an admin invitation. Administrators can force the login method and organization. The legal page includes Free among the plans whose purchasers OAuth serves [A1], but the authentication page lists only Pro, Max and Ultra for individuals [A2]. Whether Free accounts can use Claude Code is unclear.
- **Claude Console**, with or without an API key; `ANTHROPIC_API_KEY`; `apiKeyHelper`.
- **Cloud providers**: Amazon Bedrock, Google Cloud's Agent Platform and Microsoft Foundry. Also a self-hosted gateway with corporate SSO.
- **A one-year OAuth token** from `claude setup-token`, for "CI pipelines, scripts, or other environments where interactive browser login isn't available" [A2].

What a third-party application may drive:

- The legal page says subscription OAuth is "designed to support ordinary use of Claude Code and other native Anthropic applications" [A1]. Developers of products, "including those using the Agent SDK, should use API key authentication through Claude Console or a supported cloud provider" [A1]. Anthropic ["does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users"](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) [A1]. Stated.
- The same section adds that this does not ["prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription"](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use), including where a platform hosts Claude Code under the conditions for products [A1]. Stated.
- Our reading is that Studio may start the user's own `claude`, signed in by the user through Anthropic's flow. The requests are the user's own, from the user's machine and through the official binary. This is not Studio routing requests on the user's behalf.
- Two points pull the other way, so headless subscription use is **unclear**:
  - The programmatic-usage page says it ["covers using the Agent SDK via the CLI (`claude -p`)"](https://code.claude.com/docs/en/headless) [A3]. The Agent SDK page says that, unless approved, third parties may not offer "claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK" [A5].
  - Subscription limits "assume ordinary, individual usage of Claude Code and the Agent SDK" [A1], and the Consumer Terms forbid access "through automated or non-human means, whether through a bot, script, or otherwise" except with an API key or where Anthropic explicitly permits it [A10].
- **Running the interactive `claude` in Studio's terminal panel** is ordinary use of Claude Code. Reading. It is the lowest-risk way for a subscription user to work with Claude inside Studio.
- **Agent SDK.** Only API keys and cloud providers [A5, A6]; subscription login is not allowed "Unless previously approved" [A5]. Stated.
- **Usage Policy.** The policy effective 2026-12-08 forbids providing access to Claude "through unauthorized means, including services that route requests through consumer subscriptions or misrepresent the product or client being used" [A12]. Stated. It took effect two days before this review.
- **Announced change.** `--bare` "will become the default for `-p` in a future release" [A3], and in bare mode Claude Code "never reads OAuth credentials or the system keychain" [A3]. Once that ships, headless runs will not use a subscription login unless a supported flag restores it. Stated (announced, no date).
- **Credential precedence.** In `-p` mode an `ANTHROPIC_API_KEY` in the environment is always used [A2]. Stated. Studio should therefore show which credential a session uses.
- **Rate limits.** Pro and Max have a five-hour session limit and a weekly limit, shared across Claude and Claude Code [A15]. Anthropic may enforce its credential rules "without prior notice" [A1].

## 3. What Studio must never do with credentials

From the providers' terms. Every item is stated unless marked otherwise.

Anthropic:

- Never collect, store or intermediate Claude.ai credentials or session tokens. Sign-in must complete through Anthropic's own flow [A1].
- Never offer a Claude.ai login of its own, and never route requests through a consumer plan on a user's behalf [A1, A5, A12].
- Never pay for, resell or intermediate Claude usage. Each user authenticates with their own key, plan or cloud credential [A1].
- Never modify the Claude Code binary, and never remove, disable or restrict a sign-in method built into it [A1].
- Never misrepresent the product or client in use [A12].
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
- The guidelines say nothing specific about the name "Codex". Studio may name Codex and ChatGPT in plain text to say what a provider runs, for example "Codex (OpenAI)" in the provider list or "works with OpenAI Codex" in the docs. Studio should show no OpenAI logo except the approved SIWC button. Reading.

Anthropic:

- A product may "accurately say, in plain text, that your product has Claude Code preinstalled or that it runs Claude Code" [A1]. It may not use the Claude Code or Anthropic names or logos in its own product, feature or company name, in its logo, or in a way that suggests Anthropic built, endorses or partners with it [A1]. Other uses need written permission under the Trademark Guidelines [A1, A13]. Stated.
- Products built on the Agent SDK may say "Claude Agent", "Claude" inside a menu already labelled "Agents", or "{YourAgentName} Powered by Claude". They may not say "Claude Code" or "Claude Code Agent", or use Claude Code-branded ASCII art or look-alike visuals [A5]. Stated.
- So a Studio provider that runs the real `claude` CLI may be labelled "Claude Code" in plain text. A provider built on the Agent SDK may not; it would be "Claude Agent". Reading.

## 5. Data

In every path the runtime sends prompts, and any project content the agent reads, to the provider for inference. "Local workflows run on your device; cloud tasks run in OpenAI-managed environments" [O17]. Studio cannot keep data local once a remote model is in use.

| Runtime and sign-in | Governing terms | Training | Retention |
| --- | --- | --- | --- |
| Codex, personal ChatGPT plan (Free, Go, Plus, Pro) | OpenAI Terms of Use and Service Terms [O12, O13] | The user's ChatGPT training setting applies to Codex; on individual plans, content may train models unless the user turns training off [O17, O18]. Feedback ratings can send the whole conversation for training even when training is off [O18]. Stated. | No Codex-specific period found. Unclear. |
| Codex, ChatGPT Business, Enterprise or Edu | Services Agreement [O15] | Not used for training by default [O17, O18, O19]. Stated. | Deleted business conversations are removed within 30 days [O19]. A Codex-specific period was not found. |
| Codex through SIWC plan usage | SIWC Terms, which incorporate the Terms of Use and Service Terms [O10] | Not stated. Requests are sent with `store: false` [O6, O8]. Unclear. | Unclear. |
| Codex, API key | Services Agreement [O15] | Not used for training unless the customer opts in [O15, O19]. Some API content may train safety classifiers [O18]. Stated. | Up to 30 days for abuse monitoring; zero data retention for eligible customers on request [O19]. Stated. |
| Claude Code, Free, Pro, Max or Ultra | Consumer Terms [A1, A4] | Used for training when the model-improvement setting is on [A4]; the Consumer Terms describe it as an opt-out [A10]. Feedback and content flagged for safety review can be used even after opting out [A10]. Stated. | 5 years if training is allowed, 30 days if not [A4, A14]. Stated. |
| Claude Code, Team, Enterprise, Console API key or cloud provider | Commercial Terms [A1, A4, A11]; for a cloud provider, also that provider's agreement. Reading. | Not used for training unless the organization opts in [A4]. Stated. | 30 days standard; zero data retention per organization on Enterprise after an eligibility check [A4]. Stated. |
| Claude Agent SDK | Commercial Terms [A5] | As for the API above. Reading. | As for the API above. Reading. |

Other data flows Studio should disclose:

- Claude Code sends usage metrics and error reports unless they are disabled with environment variables. They are off by default with Bedrock, Agent Platform and Foundry [A4].
- The Codex app-server keeps analytics off unless started with `--analytics-default-enabled`, a flag meant for first-party clients [L1]. Studio should not pass it.

## 6. Usage policies that bear on an RNA and biology workspace

Flags only, without analysis:

- OpenAI's Usage Policies (effective 2026-11-20) prohibit weapons development, including CBRNE. They require human review before automating high-stakes actions in sensitive areas. Their 2026-10-21 changelog clarifies restrictions on using OpenAI models and outputs to train other models [O14]. Studio agents that train predictors or probes should keep this in view.
- OpenAI's Service Terms say the services are not intended for diagnosing or treating health conditions [O13].
- Anthropic's Usage Policy (effective 2026-12-08) prohibits work on biological weapons and on modifying biological agents to increase lethality, transmissibility or virulence. It also prohibits using outputs to train AI models without authorization [A12].
- Anthropic runs real-time safeguards in select domains, and "encountering a block does not by itself indicate a violation" [A12]. It offers a Life Sciences Verification Program for adjusted safeguards [A12]. Studio should report a provider-side block to the user as a block, not as an error of its own.
- Anthropic's high-risk categories include medical recommendations. They exclude internal research and analysis that is not the final recommendation, and lab automation with non-hazardous materials [A12].

## 7. Latest changes and announced changes

| Page | Date shown | Announced change |
| --- | --- | --- |
| OpenAI Terms of Use [O12] | Effective 2026-01-01 | None. At least 30 days' notice of materially adverse changes. |
| OpenAI Service Terms [O13] | Updated 2026-11-13 | None. |
| OpenAI Usage Policies [O14] | Effective 2026-11-20; changelog 2026-10-21 | None. |
| OpenAI Services Agreement [O15] | Updated 2025-12-01, effective 2026-01-01 | None. |
| Sign in with ChatGPT Terms [O10] | Effective 2026-11-04 | SIWC plan usage is a preview [O8]. |
| Codex App Server docs [O4] | None shown. The app-server README on GitHub last changed 2026-12-10. | Migration to SIWC recommended; no deadline. |
| Codex Authentication docs [O5], SIWC developer docs [O6–O9, O11], Brand Guidelines [O16] | None shown | None. |
| Help: Using Codex with your ChatGPT plan [O17] | "Updated: 6 hours ago" on 2026-12-10 | None. |
| Help: How your data is used [O18] | "Updated: 6 days ago" on 2026-12-10 | None. |
| OpenAI Enterprise privacy [O19] | Updated 2026-01-08 | None. |
| Codex LICENSE and NOTICE [O1, O2] | Last changed 2025-04-16 and 2026-04-25 | None. |
| Claude Code docs: legal, authentication, headless, data usage [A1–A4]; Agent SDK overview [A5] | None shown | `--bare` to become the default for `claude -p` [A3]; no date. |
| Anthropic Consumer Terms [A10] | Effective 2025-10-08 | None. |
| Anthropic Commercial Terms [A11] | Effective 2025-06-17 | None. Updates take effect 30 days after posting. |
| Anthropic Usage Policy [A12] | Effective 2026-12-08 | None. |
| Anthropic Trademark Guidelines [A13] | Effective 2024-08-01 | None. |
| Claude Help: Claude Code with a Pro, Max or Ultra plan [A15] | "Updated today" on 2026-12-10 | None. |
| Claude Code LICENSE.md, Agent SDK licences [A7–A9] | Last changed 2025-05-22 (CLI), 2025-09-27 (TypeScript SDK), 2025-06-12 (Python SDK) | None. |

Not read or not available:

- The npm package pages returned HTTP 403 to the fetcher, so licence fields and versions come from the npm registry API.
- `anthropic.com/legal/trademark` returned 404; the Trademark Guidelines page was read instead.
- Not read: OpenAI's EU Terms of Use and Privacy Policy, the Codex enterprise compliance pages, and the end of the Services Agreement (cut off by the fetcher). Also not read: Anthropic's Supported Regions Policy and Life Sciences Verification Program, and the full text of the Commercial Terms (read in part).

## What this means for Studio

Allowed integration patterns:

1. **Detect, do not bundle.** Find the user's `codex` and `claude`, show their versions, and link to the official installers. Keep both out of Studio's installers, sidecar and wheel, and keep the Claude Agent SDK out as well.
2. **Codex through the app-server.** Start `codex app-server --listen stdio://` as a child process. Initialize it with Studio's own `clientInfo` (for example the name `isd_studio` and the title "ISD Studio"), never another client's name. The WebSocket transport is experimental and unsupported, so do not use it [O4].
3. **Codex sign-in owned by Codex.** Read the existing sign-in with `account/read`. Start ChatGPT sign-in with `account/login/start` (`chatgpt` or `chatgptDeviceCode`) and open the returned URL in the system browser. Pass a user's API key once with `apiKey` and let Codex store it. Studio stores no OpenAI credential. Permitted for a local or open-source app, never for a commercial or hosted service [O4].
4. **Codex through SIWC.** OpenAI's recommended path, under the SIWC Terms and UI/UX guidelines. Studio would hold the user's tokens in OS-protected local storage and restart the app-server to renew them. This is the fallback if OpenAI says new integrations must use it.
5. **Claude Code through the user's own `claude`.** Launch the user's unmodified CLI in the project folder (`-p` with stream-JSON input and output). It uses whatever the user configured in Claude Code itself. Studio never reads or writes Claude.ai credentials.
   - An API key or cloud credential is permitted [A1].
   - A subscription signed in through `claude` is permitted in our reading [A1] but unclear for headless use [A3, A5]. Gate it behind Anthropic's answer, and plan for `--bare` becoming the default.
6. **User-supplied Anthropic API key.** Studio may keep the user's own Console key in the OS keychain and pass it to `claude` through the environment or an `apiKeyHelper` [A1, A2]. Show that it overrides a subscription login in `-p` mode [A2].
7. **Terminal panel.** Let users run interactive `codex` and `claude` in Studio's terminal, including to sign in. This is ordinary use of each runtime.
8. **Plain-text names.** Use "Codex" and "Claude Code" as text labels for providers that run those runtimes. Use no logos except the approved "Continue with ChatGPT" button under SIWC.
9. **Plain data statements.** Tell users, per provider and sign-in, which terms apply and whether their sessions may train models (section 5).

Not allowed:

- A Studio-built Claude sign-in. Reading or copying Claude Code or Codex credential stores. Accepting pasted `setup-token` tokens, ChatGPT tokens or cookies.
- The Claude Agent SDK with a subscription, and `chatgptAuthTokens`.
- Proxying requests, exposing a general model endpoint to other tools, sharing one user's plan with another user, or a hosted or multi-user Studio that runs on subscriptions.
- Charging users for using their own plan, or reselling or intermediating usage.
- Modifying the Claude Code binary, removing its sign-in methods, or presenting Studio as another client.
- "Claude Code", "Codex", "ChatGPT", "GPT" or "Anthropic" in Studio's own product or feature names. Provider logos without permission.

## Questions to put to OpenAI and Anthropic

OpenAI:

1. May a new, free, local, open-source desktop app use the app-server's own ChatGPT sign-in (`account/login/start` with `chatgpt` or `chatgptDeviceCode`)? Or should it start on Sign in with ChatGPT plan usage? Is there a date after which app-server sign-in stops for such apps?
2. Studio is Apache-2.0, so others may build paid or hosted versions. Does the "never permitted for commercial or hosted services" rule bind only those distributors? What should our documentation tell them?
3. Under SIWC plan usage (`store: false`), does the user's ChatGPT training setting apply, and what retention applies? What retention applies to Codex sessions under a personal ChatGPT plan?
4. Should ISD Studio's `clientInfo.name` be added to the known-clients list for enterprise users?
5. Please confirm that `chatgptAuthTokens` is not for third parties. The docs call it experimental; the generated schema says internal use only.
6. May Studio show "Codex" and "ChatGPT" as text in its provider picker and docs? Is there an approved Codex mark for "works with" use?
7. Does SIWC consent to "background processes" cover a long agent turn that continues while the user is away from the window?

Anthropic:

1. May a free, open-source, local desktop app start the user's own, unmodified `claude -p` with stream-JSON when the user signed in with their own Pro, Max or Ultra subscription through Anthropic's flow? Or does the description of `claude -p` as "the Agent SDK via the CLI" put this under the Agent SDK rule?
2. If Studio only launches the user's own installation on the user's machine, must the Studio maintainers accept the Commercial Terms as a product that "runs Claude Code"?
3. When `--bare` becomes the default for `-p`, will a supported flag keep subscription sign-in available in headless mode?
4. Can Claude Free accounts use Claude Code? The legal page and the authentication page differ.
5. Is there an approval process for subscription use with the Agent SDK for a free, open-source research tool?
6. May Studio label its provider "Claude Code" in plain text when it runs the actual CLI?
7. Does the Life Sciences Verification Program apply to users who reach Claude Code through a third-party desktop app? Is there guidance for RNA biology tools?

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
| L1 | Codex CLI 0.160.1 on the review machine: `codex app-server --help` and the schema from `codex app-server generate-json-schema` | Local; no URL |
| A1 | Claude Code: Legal and compliance | <https://code.claude.com/docs/en/legal-and-compliance> |
| A2 | Claude Code: Authentication | <https://code.claude.com/docs/en/authentication> |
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
