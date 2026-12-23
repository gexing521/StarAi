# 11. Provider & Model System

### Persistent reasoning (Astra)

The local composer can opt one foreground GPT-6.3 Astra task into persistent
reasoning on a managed account or an explicit Responses endpoint. The option
defaults off and never changes the stored thinking ladder. Managed requests use
the authenticated `/pg/responses` route instead of Chat Completions. The main
turn sends the hosted clock, encrypted reasoning include and a 24h deadline,
without fixed effort or priority. Replay the original ordered output before tool
results; retain the cutoff after compaction and never request automatic renewal.
The state lives only for this prompt, not queued work, delegates or app restarts.

## 1. Goal

PI-Desktop must support **all major market model vendors and models** that users commonly need, without hardcoding a tiny allowlist as product ceiling.

Strategy:

> **Universal provider coverage via models.dev model metadata + pi-ai transport adapters + OpenAI-compatible escape hatch.**

We do **not** re-implement every vendor SDK ourselves.  
We standardize on pi’s multi-provider layer and add product-level configuration, catalog, and UX.

## 2. Coverage principle

### Must support
1. First-party major vendors
2. Popular aggregators / gateways
3. Any OpenAI-compatible endpoint
4. User-defined custom providers
5. Continuous model catalog refresh

### Product promise
- Users can connect practically any mainstream vendor/model available through:
  - native pi provider integrations
  - OpenAI-compatible APIs
  - custom provider definitions

### Explicit non-promise
- Guaranteeing every obscure vendor’s proprietary non-standard protocol without an adapter
- Shipping offline full world-model matrix forever without catalog updates

## 3. Architecture

```text
Settings / UI
  → ProviderConfigStore (Rust host DB)
  → AgentRuntime (Node/pi)
      ├─ built-in vendor providers (via pi-ai)
      ├─ openai-compatible provider
      └─ custom provider definitions
  → ModelCatalogService
      ├─ models.dev snapshot (published chat metadata)
      ├─ runtime/provider discovery (IDs only for custom/dynamic models)
      └─ Rust-owned provider cache
```

## 4. Provider types

| type | description | examples |
|---|---|---|
| `native` | first-class vendor integration via pi-ai | openai, anthropic, google, bedrock, mistral, etc. |
| `openai_compatible` | any OpenAI Chat Completions/Responses compatible gateway | OpenRouter, Together, Groq, Fireworks, DeepSeek, local gateways, corporate proxies |
| `custom` | user-defined provider based on known protocol profile | private deployments, regional gateways |

Protocol profiles (MVP):

1. `openai`
2. `anthropic`
3. `google`
4. `openai_compatible`
5. `bedrock` (if enabled by runtime support)
6. `custom_http` (advanced/experimental later)

On first sign-in, StarAI selects `gpt-6.2-astra` in the GPT service's
`gpt顶级渠道` billing group when the signed-in account can use that pair for chat.
If Astra is unavailable, it prefers another chat model in the same group before trying another
chat route. Subsequent catalog refreshes honor the user's saved selection.
When a prompt needs a managed route while the account catalog is syncing,
launch waits for publication. A chat using the app default then resolves its
provider and model from the published settings. Chats with an explicit
provider keep their binding. Custom providers can launch during account sync.
If no publication was pending and the selected managed provider is missing
(or the chat has no provider preference and no enabled providers), launch
can republish the signed-in account directory once before starting the turn.
Concurrent launches share recovery. Recovery never opens a sign-in window,
replays a message or substitutes a different group for a pinned provider.
If the managed default cannot be resolved after publication, launch stops
rather than sending the message to an unrelated custom provider.
When an empty chat inherits a model, sending waits for that chat's model
selection to be saved. A failed save leaves the prompt available to retry.

Host Core sets `supportsImages: true` when reading each StarAI-managed binding
listed in its group's `chatModels`. This applies to cached and newly published
chat IDs regardless of models.dev coverage. It does not change chat eligibility,
custom providers, attachment limits, or the upstream model's actual capabilities.

StarAI-managed domestic groups use a 1,000,000-token context window for all
models in that group. Outside domestic groups, the existing model-name rule
remains: Claude models use 1,000,000 tokens and other models use 256,000.
Domestic group detection follows the shared service classifier, including its
media/international-service precedence. Each account catalog sync replaces older
saved windows, upgrading domestic groups and restoring other groups if needed. The output limit remains
catalog-owned with a 64,000-token fallback; published request-safety ceilings
and upstream limits still apply.

Without an explicit model/session effort, StarAI domestic groups (the shared
service classifier) default to `max`, while Claude groups and all other
groups/providers default to `high`. The default is clamped to the model's enabled
thinking ladder. Explicit session/model choices remain authoritative.

For signed-in StarAI accounts, Electron Main sends chat to
`https://starlinkaisite.com/pg/chat/completions` with the model and group from
the bound account route. All groups, including Claude, use `User-Agent: StarAI`,
`Origin`, `X-StarAI-Client: starai-desktop`, and `X-StarAI-Version` when a
client version is configured. `Accept` is `text/event-stream` for streaming
turns and `application/json` otherwise.

Group classification does not change messages, metadata, tool names, tool
choices or responses. The runtime uses the standard Chat Completions format
for tool-result images across groups. Electron Main does not add a client
persona, billing attribution or installation identity. Local diagnostic
session IDs do not become upstream Claude Code headers or metadata.

Managed chat can replay the serialized request once after a pre-dispatch HTTP
401 JSON response with `success: false` and top-level `AUTH_TOKEN_EXPIRED` code.
Concurrent requests share session renewal. Replays require the same login ID,
account and session revision and a live request. Other 401s, cancellations and
started streams never trigger this recovery. A terminal managed authentication
error prompts session recovery rather than API key configuration. Custom
provider authentication and media submission are unchanged.

Both the chat error card and top chat notice identify a managed HTTP 403 as an
access denial without pointing users to API key settings. The error details
include the relay-generated `X-Oneapi-Request-Id` when available, while an
aborted connection returns HTTP 401 without surfacing upstream trace IDs. The
transport discards the upstream error body.

OpenCode Go is exposed as a named `opencode_go` API-style preset. It remains
inside the `openai_compatible` provider path: the preset fixes the endpoint to
`https://opencode.ai/zen/go/v1`, uses Bearer API-key authentication, discovers
models from `/models`, and sends chat turns through pi-ai's OpenAI Chat
Completions adapter. It does not create a second transport or a closed model
allowlist. Agent-runtime injects OpenCode routing headers on every LLM
request (session turns, subagents, context-compaction summaries, prompt
enhancement, and plugin one-shots): `x-opencode-session` is the durable
conversation id (or a per-call UUID when the caller has no session),
`x-opencode-client` is `pi-desktop`, and `User-Agent` is
`pi-desktop/<APP_VERSION>` unless the row sets `headers["User-Agent"]`. A custom OpenAI-compatible row whose base URL
host is `opencode.ai` receives the same headers. pi-ai is not relied on to
emit `x-opencode-session`. Each provider row (AI service or OAuth account)
may set optional `headers`; empty keeps adapter defaults. A fetch wrapper is
the last writer so Codex and Anthropic cannot overwrite them. pi-ai's Google
adapters (`google-generative-ai`, `google-vertex`) reject any `fetch` that is
not `globalThis.fetch`, so a request bound for them carries none — the merged
`headers` still reach the SDK client — and a caller-supplied `fetch` is cleared
rather than wrapped (issue #1072). Because those adapters never see the wrapper and never call
`onResponse`, such a row reports no captured HTTP status and no captured
transport cause: `Retry-After` falls back to the bounded backoff ladder, and
the issue-234 transport diagnostics and rebuild do not fire for it.

Session identity follows the endpoint's owner. On `openai-completions` and
`anthropic-messages`, a row whose base URL host is not a published vendor host
receives the session-affinity headers and, on Chat Completions, a
`prompt_cache_key` body key. Custom Chat Completions defaults to the adapter's
`openai-nosession` format: `x-session-affinity` and `x-client-request-id`,
without the `session_id` header rejected by strict gateways (issue #2278).
Explicit model `compat` settings still take precedence. A custom
`openai-responses` row keeps the
adapter's existing session headers and cache key, and also receives the
hyphenated `x-session-affinity` alias so a reverse proxy can route it after
dropped underscore headers. A published vendor host and the OpenCode path
keep their current request bytes (issue #1634;
`03-runtime/02-agent-runtime.md` §6.3).

When an OAuth vendor is rebuilt around a local provider-row id, runtime keeps
the native pi-ai transport metadata instead of treating the row as a generic
OpenAI endpoint. GitHub Copilot requests retain the pinned model's IDE identity
headers, including `Editor-Version`, `Editor-Plugin-Version`, and
`Copilot-Integration-Id`; agent-runtime adds the context-sensitive
`X-Initiator`, `Openai-Intent`, and image-request header. The local row id still
owns auth binding and transcript identity, and user-supplied provider headers
remain the final override.

Copilot Anthropic Messages (Claude) requests carry the per-request OAuth token
as `Authorization: Bearer` with `X-Api-Key` removed, because pi-ai
only selects Copilot Bearer auth when `model.provider` is `github-copilot`.
OpenAI-style Copilot wire APIs keep signing the token as the request key; all
wires retain per-request auth resolution and the account-specific `baseUrl`.

Zhipu / GLM and Z.AI are named OpenAI-compatible endpoint presets among a
short preset-backed Service list of first-party vendors (including Xiaomi).
The add-provider Service picker persists the matching provider `vendorKey` and uses the published endpoint without
showing Name, Base URL, or API format on the named-service path. Chat turns
still use the selected pi-ai adapter (`chat_completions`, `responses`,
`anthropic_messages`, `google_generative_ai`, or `opencode_go`). Zhipu / Z.AI
Completions requests use `thinkingFormat: "zai"` and `zaiToolStream: true`.
Mistral Chat Completions requests suppress pi-ai's OpenAI-only `store` field,
which the endpoint rejects with HTTP 422 (`extra_forbidden`, #2539). Detection
uses the configured Mistral host or named `vendorKey`; custom rows pointed at
Mistral are covered, while unrelated custom endpoints and OpenAI keep their
existing request bodies. DeepSeek-family compatibility remains layered on top
for Mistral-hosted DeepSeek models.
DeepSeek-family Completions requests set
`requiresReasoningContentOnAssistantMessages: true` when the row's `vendorKey`,
base URL, model id, or catalog `family` identifies DeepSeek. pi-ai only
auto-detects `provider === "deepseek"` or a `deepseek.com` URL, and PI-Desktop
stores a UUID as `model.provider`, so aggregators and custom gateways would
otherwise omit `reasoning_content` on assistant turns that produced no thinking.
Non-official DeepSeek endpoints also set `requiresNonEmptyReasoningReplay` so
missing reasoning is filled with a documented placeholder instead of `""`
(OpenCode / third-party relays reject empty echoes after compaction; see
ADR 0256 / #296). Official `deepseek.com` rows keep empty-string fill (#223).
Every replayed assistant row carries one reasoning field, named after the
newest row with real reasoning; real reasoning under another name is moved to
it, so only rows with no reasoning are filled, and a leading echo of the
placeholder in stored thinking is neither shown nor replayed (D677, #1945).
Custom relay rows default to `supportsReasoningEffort: false` because DeepSeek-family relays
were reported rejecting the generic OpenAI `reasoning_effort` field (#1664).
Official `deepseek.com` rows leave the flag to pi-ai, which sends
`reasoning_effort` (low / high / max) next to `thinking: {type: "enabled"}` as
DeepSeek documents, so the selected thinking level reaches the wire (#1821,
D672). StarAI-managed DeepSeek rows use the same two wire fields for models
with a published effort ladder. V4 Flash and Pro use low, high and max when
catalog metadata is missing. The managed picker uses the actual effort values,
so a catalog toggle cannot add a synthetic medium level. An explicit per-model
`supportsReasoningEffort` selection overrides the automatic effort flag.

Anthropic Messages requests set `forceAdaptiveThinking: true` when the
models.dev record publishes a reasoning `effort` option and no
`budget_tokens` option (for example Opus 4.7+, Opus 5.x, Fable). Those models
reject `thinking.type=enabled` with HTTP 400, and the model's published
reasoning options determine that wire shape.
Models that still publish `budget_tokens`, including those that also publish
`effort`, keep budget thinking by default. A reasoning-enabled non-OAuth
generic model config with no `thinkingProtocol` or reasoning options
also defaults to adaptive thinking when its id contains `claude` and the wire
API is Anthropic Messages; this covers unpublished Claude relay ids whose
metadata is missing. Live-only OAuth vendor rows keep their existing fallback.
An explicit `ModelBinding.thinkingProtocol` selection (`legacy` or `adaptive`)
takes priority, followed by an explicit per-model
`compat.forceAdaptiveThinking` value, then catalog metadata or the Claude-id
fallback. For catalog-published models, model settings display the protocol
derived from the same effort/budget metadata.

An Anthropic Messages row the catalog cannot identify (for example a custom
gateway URL serving an id several publishers list) still falls back to the
generic model shape, but takes `reasoning_options` and the derived
`thinkingLevelMap` from Anthropic's own models.dev record when that record
has exactly the same model id. Which thinking shape a Claude id accepts is a
property of the model, not of the deployment, so only those two fields
transfer; limits and modalities stay generic, and aliases, renamed ids, other
wire APIs, and non-Claude ids served over the Anthropic protocol are unchanged
(#990).

## 5. Built-in vendor matrix (ship intent)

> Chat model metadata follows the bundled/in-memory models.dev catalog. Provider
> adapters, OAuth identities and wire transport remain available through pi-ai,
> and the OpenAI-compatible path stays open for unpublished models.

### Tier A — always exposed in UI
- OpenAI
- Anthropic
- Google Gemini
- OpenAI-Compatible (generic)

### Tier B — expose when runtime supports / enable by default if present in pi-ai
- AWS Bedrock
- Azure OpenAI / OpenAI on Azure
- Mistral
- xAI
- DeepSeek
- Groq
- Together
- Fireworks
- Cohere
- Perplexity
- OpenRouter
- Moonshot / Kimi
- Zhipu / GLM
- MiniMax
- Baichuan
- Qwen / DashScope
- 01.AI / Yi
- SiliconFlow
- NVIDIA NIM
- Ollama (local)
- LM Studio (local OpenAI-compatible)
- vLLM / TGI / LocalAI / LiteLLM gateways (via OpenAI-compatible)

### Tier C — user custom
Any vendor not listed but reachable by:
- OpenAI-compatible base URL
- custom headers
- custom auth scheme

## 6. Model support policy

### 6.1 No hard model allowlist ceiling
PI-Desktop must not permanently restrict users to a short fixed model list.

### 6.2 Catalog responsibilities

1. The bundled and explicitly refreshed models.dev snapshot owns published
   chat-model limits, modalities, reasoning metadata, display names and prices.
   The selected provider's official record has priority; if it has no record,
   another publisher is used only when the exact match is safe and unambiguous.
   The resolver uses the application's named publisher/endpoint identities;
   it does not claim a fixed 39-provider set when the checked-in preset keys
   and aliases do not produce that count.
2. Startup is cache-only and disables ambient environment/file credentials.
   models.dev requests carry no provider credentials. Each configured OAuth
   account has its own Host credential store; same-vendor rows cannot borrow
   one another's credentials.
3. Live endpoint/account discovery owns the selectable IDs. A successful OAuth
   list governs available chat models; a failed list preserves the last usable
   IDs. A live-only ID without a models.dev record stays generic; it never
   inherits chat limits, reasoning or price from a pi-ai sibling.
4. Settings exposes published metadata separately from explicit binding
   overrides. Effective chat limits and thinking are resolved for sessions,
   delegates and compaction. Explicit user limits remain pinned, and no saved
   data is rewritten.
5. Chat, image and classifier models are selected by operation type even when
   they share a model ID. pi-ai remains responsible for OAuth, wire identity,
   transport and typed non-chat operations that models.dev does not describe.
   PI-Desktop's optional Jev integration uses pi-ai's built-in
   `typesafe/jev-latest` classifier directly; it is never listed or selectable
   as a chat provider/model, and it owns no provider row even though it is
   added from the same service chooser. The key is checked against TypeSafe
   over that same System One address before settings keeps it, so a saved key
   and an explicit Jev setting together mean Agent mode receives the on-demand
   `JevClassify` tool.
6. Free-form IDs remain configurable. Conservative generic metadata applies
   when no published model matches; explicit user overrides remain supported.
   Unknown relay metadata uses exact final-segment matching and an unambiguous
   publisher. Conflicting third-party records stay generic. No deployment,
   date or thinking suffix is removed to manufacture a match.
7. Settings catalog refresh calls models.dev explicitly. The bundled snapshot
   provides reproducible offline metadata. Refresh does not replace endpoint
   discovery or account entitlements.
8. PDF capability remains metadata; attachments use bounded file references
   until the runtime supports a native PDF content block. Image capability is
   resolved against the effective selected binding before transport.

### 6.3 Model families to cover
Catalog and custom model entry must support common capability classes:

- text chat / coding models
- reasoning / thinking models
- long-context models
- vision / multimodal input models
- tool-calling capable models
- JSON/structured output capable models (where provider supports)

### Hosted-search message and budget contract

- Search content and progress events are declared adapter types, not disguised
  client tool calls. A search result or Responses search item does not require
  `name` or `arguments`. Existing replay records remain compatible: a stored
  record this app wrote without replay ids degrades to "no replay" for that
  message instead of failing the turn, so pre-upgrade history stays usable.
- Replay and token estimation share the search-phase interpretation. Valid
  usage covers its prefix once; zero or invalidated usage triggers a complete
  estimate which includes search replay data. Display rounds and streaming
  scratch must not duplicate that data. Estimates are not billing guarantees.
  This applies to main-agent and native pi-session compaction as well as output
  budgets. When a target model is known, estimates follow that adapter's existing
  model-switch replay boundary. Compaction serialization includes search replay
  projections in the summary request, without treating them as client tool calls.
  The compacted prefix becomes a generated text summary; raw search in the
  retained tail follows the existing replay policy. No lossless summary is promised.
- Rebuilding an unchanged context must preserve system-prefix semantics.
  Actual instruction or tool-declaration changes remain visible to usage
  validation. System sections and tool additions/removals cannot be discarded.
- Search followed by a local tool, Task, a new user prompt, or restart recovery
  must exercise the same contract. Dependency upgrades must run the offline
  adapter and bundled-sidecar continuation regressions, not only UI tests.

## 7. Configuration schema

```ts
type ProviderAuthKind =
  | "api_key"
  | "api_key_and_base_url"
  | "bearer"
  | "azure_api_key"
  | "aws_sdk_default"
  | "custom_headers"
  | "oauth" // vendor subscription account, credential owned by Electron main
  | "none" // local no-auth

type ProviderConfig = {
  id: string                    // uuid/ulid
  name: string                  // display name
  vendorKey: string             // openai/anthropic/google/openrouter/custom/...
  type: "native" | "openai_compatible" | "custom"
  protocol: "openai" | "anthropic" | "google" | "openai_compatible" | "bedrock" | "custom_http"
  enabled: boolean
  baseUrl?: string
  authKind: ProviderAuthKind
  secretRef?: string            // pointer into secret store
  headers?: Record<string, string> // optional outbound headers; empty keeps adapter defaults
  apiStyle?:
    | "chat_completions"
    | "opencode_go"
    | "responses"
    | "anthropic_messages"
    | "google_generative_ai"
    | "openai_codex_responses" // vendor account only
    | "pi_messages"            // vendor account only
    | "auto"
  compatibility?: {
    supportsTools?: boolean
    supportsVision?: boolean
    supportsStreaming?: boolean
    supportsReasoning?: boolean
    supportedThinkingLevels?: ThinkingLevel[]
  }
  defaultModelId?: string
  models: ModelBinding[]        // selected models and per-model settings
  createdAt: string
  updatedAt: string
}

type UserModelConfig = {
  id: string                    // provider-local model id/slug
  displayName: string
  providerId: string
  contextWindow?: number
  maxOutputTokens?: number
  capabilities?: Array<"text" | "tools" | "vision" | "reasoning" | "json">
  pricingHint?: string
  hidden?: boolean
}

type ModelBinding = {
  id: string
  contextWindow: number
  /** Where `contextWindow` came from; absent on records older than the marker,
   * which then resolve through the historical rule (see
   * `13-model-catalog-and-selection.md` §9.1). */
  contextWindowSource?: "catalog" | "user"
  maxTokens: number
  thinkingLevels: ThinkingLevel[]
  defaultThinkingLevel: SessionThinkingLevel | null
  thinkingProtocol?: "legacy" | "adaptive"
  availableForSubagents?: boolean // opt-in for AI-driven delegation
  fastModeAllowed?: boolean // opt-in for the session /fast switch (ADR 0334)
}

type SelectedModelRef = {
  providerId: string
  modelId: string
}

type ThinkingLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
```

The compatibility fields above are retained as a persisted-schema compatibility
surface for older clients. PI-Desktop no longer reads them as runtime model
overrides. `ModelInfo` reasoning support and supported thinking levels describe
the resolved models.dev record; effective provider/session capability comes from
the exact `ModelBinding`. Unknown free-form ids start with the generic shape and
no inferred reasoning capability; an empty binding level array is the generic
seed, while a non-empty explicit binding may opt into or disable levels.

The provider dialog persists one `ModelBinding` for every selected model. The
first binding is the effective model for current conversations and legacy
runtime consumers. Conversation-level model switching and routing across the
array remain future work. A legacy provider with only `defaultModelId` is
materialized as one fallback binding on host read and upgraded to `models` on
the next provider write.

`ModelBinding.fastModeAllowed` (boolean, default false, ADR 0334): lets the
session `/fast` switch request OpenAI's priority service tier
(`service_tier: "priority"`) for this model. Model settings enable the checkbox
only for Responses wires: `openai_codex_responses` (ChatGPT subscription; the
tier spends plan limits faster) and `responses` (billed per token at the tier's
higher price; a relay may ignore or rebill the field). The launcher sends
`fastMode: true` to the sidecar only when the session switch is on and the
stored binding allows it; the runtime adds the field to main-turn requests whose
resolved wire is `openai-codex-responses` or `openai-responses`. Subagents,
compaction, and one-shot requests keep the default tier. A trusted extension
that moves the runtime to one of its own models clears the switch, because that
model has no binding to opt in; the next launch re-applies it from the
session's stored binding.

`ModelBinding.availableForSubagents` (boolean, default false): opt-in flag that
makes the model available for AI-driven subagent delegation. When enabled, the
model appears in the delegation catalog injected into the parent agent's system
prompt. The parent agent can then select it via the Task tool's `model`
parameter. Resolving a model for a definition pin does not imply this opt-in.
The launch payload carries the permitted override keys separately as
`subagentModelKeys`; definition-only bindings remain available solely through
normal pin resolution, including when `Task.model` repeats that definition's
own pin key. On-demand matching uses unique provider id/vendor/name lookup and
must not overwrite a pin with another account's credentials. If vendor/model aliases collide across accounts, the
opted-in account uses its exact provider ID as the override key. Selection priority remains Task.model → definition pin
→ session model (D278; ADR subagent-model-opt-in). The opt-in governs every entry point that lets the AI pick a model
for delegated work, not only `Task.model`: a `session/collaboration/spawn` `modelKey` naming a model without it is
refused with `PERMISSION_DENIED`, while omitting the key, or naming the default model's own key, still inherits.

## 8. Secrets

- API keys stored via secure storage (`SECRET_*` APIs)
- Provider config stores only `secretRef` / hasSecret boolean
- Renderer never receives raw key in list APIs
- Optional key validation call: `providers.testConnection`
- A vendor-account row stores an OAuth grant instead of a key; `hasSecret`
  covers either credential and `hasOauth` distinguishes them (§8a)

## 8a. Vendor-account (OAuth) providers

A provider row can be authenticated by a vendor subscription — Claude Pro/Max,
ChatGPT Plus/Pro, Copilot and the rest of pi-ai's OAuth vendors — instead of a
pasted key (ADR 0095, D237, D240). The offered vendors are derived from
`models.getProviders().filter(p => p.auth.oauth)`, so the list follows the pin
rather than a hardcoded table, and `registerBunOAuthFlows()` runs once at
startup because pi-ai loads flows through a dynamic import electron-vite
cannot bundle.

Electron main owns the login conversation and the credential; the renderer sees
only events and a non-secret account label. Every login creates a fresh provider
row with `authKind: "oauth"`; the row id is the account identity even when
several rows share the same `vendorKey`. Electron main creates one pi-ai model
collection and one `CredentialStore` scope per row, mapping the vendor id to
`secret:provider:<rowId>:oauth`. It then fills `baseUrl`, `apiStyle` and
`defaultModelId` from that account's own catalog. A vendor catalog response
contains every local row as an account, including disconnected/orphaned rows so
the user can remove them explicitly.

Request auth is resolved **per request**, not at launch:

```text
sidecar request
  → runtime provider binding (`resolveAuth` injected at launch)
  → host-proxy `provider.resolveAuth` { sessionId, providerId }
  → Electron main (answered locally, never forwarded to host-core)
      · binding table check → PROVIDER_NOT_BOUND on a mismatch
      · row-scoped pi-ai `models.getAuth(vendorKey)` → refresh under that row's lock only if expired
  → short-lived ModelAuth { apiKey?, headers?, baseUrl? }
```

Two consequences worth stating: a vendor access token lives about an hour, so
nothing may be cached in the payload or the runtime; and because the row's
`apiKey` stays `""` and the injected resolver is a function, runtime identity
(`matches()`) is stable, so an OAuth session reuses its warm runtime across
turns instead of rebuilding it. The sidecar therefore never holds the refresh
token, and holds an access token only for the provider its session is bound to.

Model discovery for such a row reads the signed-in account's own model list,
and the connection test still proves the account by resolving auth. pi-ai
(`models.getAvailable`, including that vendor's `filterModels`) is the fallback
when the account request fails or the payload is not a model list. The probe
is the endpoint that vendor actually publishes:

- ChatGPT Plus/Pro (`openai-codex`): `GET {base}/codex/models?client_version=…`,
  with the account id taken from the access token. The endpoint requires
  `client_version` and hides models whose minimum Codex client is newer, so
  the value is a pinned Codex CLI version (`CODEX_MODELS_CLIENT_VERSION`) that
  is bumped when an account model goes missing (0.169.1 since `gpt-6.2-sol` and
  `gpt-6.2-astra` require 0.166.0, #2411). A `{ data: [...] }` payload is
  not accepted. A newly published id such as `gpt-6-luna` is selectable
  without a client update when that response includes it.
- GitHub Copilot: `GET {base}/models` with the pinned IDE identity headers and
  `X-GitHub-Api-Version`. Only ids with `model_picker_enabled === true` (and
  not policy-disabled) are kept. An id the pin does not know is added only when
  its family already maps to one wire API.
- Anthropic: `GET {base}/v1/models` with the Claude Code OAuth headers
  (`x-app: cli`, OAuth beta) when the token is an OAuth access token.
- Kimi, Meta, xAI and OpenRouter: `GET {base}/models` (Anthropic-style `/v1`
  for Kimi). xAI still drops image and video generators.
- Radius keeps its gateway catalog refresh and is not probed again.

A failed account request logs the HTTP status and a short, single-line
excerpt of the response body with the request's credentials and any
token-shaped value removed, so an upstream contract change is diagnosable
from the provider log.

Image, video, speech and embedding ids are dropped from chat-model discovery. A
live-only chat ID without a models.dev record keeps generic limits and thinking
metadata; it never inherits those fields from a Pi sibling. Published
models.dev reasoning options determine supported levels and wire effort, while
the selected pi-ai adapter still handles transport. Pi's OAuth account list
cannot add an id the account endpoint did not return. A vendor
may span wire APIs — Copilot serves Anthropic, Chat Completions and Responses
models — so the row's `apiStyle` follows the selected model.
Deleting a row calls the normal host `providers.delete` path, which removes its
OAuth secret and metadata; it never logs out or deletes another row with the
same vendor key.

### Anthropic token endpoint rate limits

Every token request sends pi-ai's own `User-Agent` (`pi (<platform> <release>;
<arch>)`). Electron Main replaces the global `fetch` with `net.fetch`, whose
default is Chromium's browser `User-Agent`; the token endpoint answers browser
and `claude-code/` agents with a 429 `rate_limit_error` on every attempt, so
without an explicit agent sign-in could never succeed (issue #1337). A custom
`User-Agent` on the provider row still overrides it.

The pinned pi-ai 1.1.0 patch gives Anthropic authorization-code exchange and
refresh a shared, bounded token-request policy: retry only an explicit HTTP
429, at most three total requests. Wait at least 1 s then 2 s, or longer when
`Retry-After` gives delta seconds or an HTTP date. A server delay beyond the
remaining budget ends the attempt; it is never shortened to fit. Malformed or
missing hints use the bounded exponential fallback.

One 30 s helper deadline covers requests, response-body reads and waits, and
all use the original caller signal. An earlier caller deadline wins; pi-ai's
existing refresh operation has a 15 s limit inside the credential-store lock.
Cancellation also stops pending waits. The patch does not move refresh outside
that lock: failed attempts leave the stored credential unchanged, and a
successful rotated grant is written once.

Network failures, interrupted bodies, 5xx and `invalid_grant` are not replayed:
the result of a non-idempotent token request may be ambiguous. An explicit
`invalid_grant` stops even if a response is labelled 429. HTTP/token-JSON
failures expose a bounded recovery message rather than raw response bodies,
URLs or embedded stacks. Login guidance tells the user to wait, close the
failed dialog and start sign-in again; refresh guidance suggests waiting before
retrying and signing in again if the problem continues. HTTP 429 alone does
not prove whether a code was consumed, so no expiry claim is made.

This uses the existing repository dependency-patch mechanism; OAuth endpoints,
PKCE, credential ownership, IPC and storage schemas are unchanged.

## 9. Model catalog service

```ts
interface ModelCatalogService {
  listProviders(): Promise<ProviderDescriptor[]>
  listModels(filter?: ModelQuery): Promise<ModelDescriptor[]>
  refreshCatalog(options?: { providerId?: string }): Promise<RefreshResult>
  resolveModel(ref: SelectedModelRef): Promise<ResolvedModel>
  upsertUserModel(model: UserModelConfig): Promise<void>
}
```

### ModelDescriptor

```ts
type ModelDescriptor = {
  providerId: string
  vendorKey: string
  modelId: string
  displayName: string
  source: "bundled" | "discovered" | "user"
  catalogSource?: "models.dev"
  capabilities: Array<"text" | "tools" | "vision" | "reasoning" | "json">
  contextWindow?: number
  maxOutputTokens?: number
  deprecated?: boolean
  tags?: string[]
  supportedThinkingLevels?: ThinkingLevel[]
}
```

## 10. UI requirements

### Settings → Agent → Providers
- add built-in vendor quickly
- add OpenAI-compatible endpoint
- add custom provider
- edit base URL/headers
- set/replace/delete key
- set optional custom headers in Advanced (empty keeps adapter defaults);
  copy the same normalized JSON used for persistence
- sign in to / out of a vendor account, and see which account a row uses
- edit a vendor account's non-secret label, custom headers, and default model
- enable/disable provider
- test connection
- select multiple models and edit each binding's context window, output limit,
  and enabled thinking levels; catalog metadata supplies the initial values for
  both API providers and signed-in vendor accounts. The picker always exposes
  the seven canonical levels: published levels seed known models, while any
  explicit selection is retained for a proxy or newly released model. Both
  surfaces present this through the same picker, so a vendor account editor
  offers the same per-binding editing as an API provider editor
- keep model cards compact by default, expand metadata/configuration on demand,
  and keep dialog actions outside the independently scrollable content
- do not expose raw catalog compatibility internals or provider secrets
- Settings → Models → Providers can scan and copy provider/model rows from
  Claude Code, Codex, OpenCode, Pi, and CC Switch. The Pi scan also reads
  `auth.json` API keys and Pi's cached `models-store.json` catalog, so
  providers connected through `pi /login` are listed even when `models.json`
  has no block for them. The inline scan is explicit. Stored API keys are
  copied into the host secret store; OAuth/subscription grants are not. An
  equivalent provider (normalized URL + API style + same credential) is
  skipped on re-import. Different credentials at one endpoint remain
  independent providers. No protocol or schema version bump
  (D342 / ADR 0179 / ADR 0188 / D645).

### Model selector
- search all models across enabled providers
- group by provider/vendor
- show capability badges (tools/vision/reasoning)
- allow “refresh models”
- allow custom model id entry

### Empty/error states
- no provider configured
- key missing
- model not found
- provider unauthorized
- catalog refresh failed (still allow manual model id)

## 11. Runtime resolution algorithm

When starting a turn with `(providerId, modelId)`:

1. Load the Host provider row; fail for a missing or disabled explicit account.
2. Resolve credentials only for that account. OAuth refresh remains per request.
3. Resolve the typed chat model from the account Pi collection, with conservative
   generic fallback for explicitly configured unknown compatible IDs.
4. Apply the central effective binding projection and clamp thinking with Pi's
   public capability helper. Preserve native costs and unknown-price provenance.
5. Build the transport with the actual vendor/model identity and the configured
   endpoint. Anthropic roots normalize a trailing `/v1` because its adapter
   appends `/v1/messages`. Delegates use the same account/binding resolution.
6. Stream with cancellation and separate answer/thinking events. Attribute usage
   to each physical request operation, including retries, and translate errors
   to shared AppError codes. Replay aggregation deduplicates operation IDs.

An unavailable saved account never silently falls back to the default account.

## 12. Compatibility tiers

| tier | meaning |
|---|---|
| full | tools + streaming + vision verified/expected |
| standard | chat streaming expected |
| limited | best-effort via compatible gateway |
| unknown | user custom, no guarantees |

UI may show tier hints, but must not hard-block unknown models by default.

## 13. Refresh & update policy

1. Use the bundled models.dev snapshot at startup without network or ambient
   credentials.
2. Settings may explicitly refresh models.dev metadata in memory.
3. Provider endpoint discovery preserves configured IDs and Host caches; OAuth
   live discovery publishes account entitlements through the same Models owner.
4. Failed refresh retains available metadata and configured bindings.
5. Release catalog changes arrive through the reviewed models.dev snapshot;
   pi-ai version pins continue to control transport and OAuth behavior.

## 14. Local / offline model support

Supported via OpenAI-compatible local servers:

- Ollama (native if pi supports it, otherwise OpenAI-compatible proxy)
- LM Studio
- vLLM / TGI / LocalAI / LiteLLM proxies
- other local gateways

Requirements:

- custom base URL
- auth may be `none`
- manual model id entry always available
- catalog refresh may use `/v1/models` when available; otherwise user-defined models

## 15. Failure taxonomy (provider domain)

Canonical codes live in [08-error-codes](08-error-codes.md); reserved detail
codes map to a canonical parent until emitted (§3.7 there).

| code | status | meaning | user-facing guidance |
|---|---|---|---|
| `PROVIDER_UNAUTHORIZED` | live | invalid/expired key or denied auth | re-enter secret / check account |
| `PROVIDER_RATE_LIMITED` | live | 429 / quota | retry later / switch model |
| `PROVIDER_SECRET_MISSING` | live | enabled provider without secret | complete setup |
| `MODEL_NOT_CONFIGURED` | live | no selected model or provider rejects selected model with 404 | select or configure an available model |
| `PROVIDER_ERROR` | live | other upstream provider failure | retry / inspect details |
| `NETWORK_ERROR` | live | provider endpoint cannot be reached | check network and base URL |
| `STREAM_FAILED` | live | stream dropped mid-turn | retry turn |
| `PROVIDER_BASE_URL_INVALID` | reserved → `PROVIDER_ERROR` | malformed or unreachable base URL | fix endpoint |
| `PROVIDER_PROTOCOL_MISMATCH` | reserved → `PROVIDER_ERROR` | wrong protocol for endpoint | switch protocol profile |
| `PROVIDER_MODEL_NOT_FOUND` | reserved → `MODEL_NOT_CONFIGURED` | model id unknown for provider | refresh catalog or custom id |
| `PROVIDER_TIMEOUT` | reserved → `TIMEOUT` | network or server timeout | retry / check network |
| `PROVIDER_UNSUPPORTED_CAPABILITY` | reserved → `PROVIDER_ERROR` | tools/vision/reasoning unsupported | switch model or disable feature |
| `PROVIDER_DISABLED` | reserved → `MODEL_NOT_CONFIGURED` | provider exists but disabled | enable provider |

## 16. OpenAI-compatible first-class path

Any vendor can be onboarded without a native SDK if it exposes OpenAI-compatible APIs.

Required fields:
- `baseUrl`
- auth (`api_key` / `bearer` / `none` / custom headers)
- model id (catalog or free-form)

Optional:
- `apiStyle` (`chat_completions` | `opencode_go` | `responses` | `auto`)
- compatibility flags
- `headers` (optional outbound HTTP headers; empty keeps adapter defaults)

For the OpenAI Chat Completions adapter, system instructions use the
standard `system` role by default. This keeps arbitrary compatible gateways
interoperable because some upstream routes reject the newer `developer` role,
including reasoning-model routes. A resolved model record may explicitly set
`compat.supportsDeveloperRole: true` when its endpoint is known to accept that
role; this override is model-scoped and does not change other providers.

A catalog entry may additionally pin a model-level wire API (for example,
`api: "openai-responses"`). A custom endpoint uses its saved provider-wide
`apiStyle` first because that field records the format the user selected for
that gateway; published model metadata cannot silently retarget it. Other
provider rows may use a model-level pin when its protocol family is compatible,
so responses-only models under an `opencode_go` provider use the Responses
adapter instead of Chat Completions. Foreign catalog wire APIs (such as
`google-generative-ai` or `anthropic-messages` matched on an OpenAI-compatible
relay) do not replace the provider's configured wire style (issue #1310).
Without a model-level pin the provider-wide style applies.

The built-in OpenCode Go row is a documented exception for catalog entries that
publish a distinct Anthropic Messages route. For a models.dev Claude entry whose
`api` is `anthropic_messages` and whose `baseUrl` is the OpenCode Anthropic root,
agent-runtime uses that catalog API/base URL pair and reaches `/v1/messages`.
This exception is limited to the named OpenCode Go preset; custom endpoints and
foreign relay matches continue to use their saved provider API and base URL.

This is the **universal escape hatch** guaranteeing market coverage beyond native integrations.

### 16.1 Responses stream termination (pi-ai patch)

The OpenAI Responses adapter treats `response.completed` and
`response.incomplete` as the end of the stream, so a reverse proxy that keeps
the TCP connection open cannot hold the turn after the final event. Pi-ai
1.0.0 includes this upstream fix. The 1.0.0 hosted-search patch does not need to
reapply the old 0.99.1 terminal-event hunk.

### 16.2 Responses function tool strictness

When the effective Responses adapter compatibility disables strict tool sampling,
pi-ai sends `strict: false` on function declarations to override the endpoint's
default. This applies to current `tools` and replayed declarations in
`additional_tools` and `tool_search_output`. Function schemas retain their
constraints, including `uniqueItems` for scheduled task weekdays, and local tool
validation still rejects duplicate weekdays. With strict sampling support enabled,
the adapter continues to honor constrained sampling and its existing default,
including Codex's `strict: null`. Custom grammar tools keep their wire shape.

## 17. Multi-provider product rules

1. Multiple providers of the same `vendorKey` are allowed and independent (for
   example, two OpenRouter accounts); each row has its own OAuth secret scope.
2. Provider `name` is user-editable and unique for API/custom services. OAuth
   rows may share the vendor display name; their stable identity is `providerId`
   and their non-secret account label is presentation metadata.
3. Default app model is a `(providerId, modelId)` pair, not modelId alone.
4. Session stores its own `(providerId, modelId)` binding.
5. Deleting a provider blocks new turns that reference it; historical sessions keep the ids for audit/display.
6. Export settings never includes raw secrets.
7. Import settings can recreate provider shells and prompt for secrets.
8. Reasoning capability is model-specific unless the provider has an explicit
   compatibility override; provider defaults must not override a session's
   selected model during turn resolution.

## 18. Validation rules

- `name` required
- `vendorKey` required
- `protocol` required
- `baseUrl` required for openai_compatible/custom when endpoint not implicit
- secret required when `authKind` needs key
- headers must not contain raw api keys (use secret store)
- model id non-empty

## 19. Acceptance criteria

- [ ] Add OpenAI / Anthropic / Google / OpenAI-Compatible providers from UI
- [ ] Add arbitrary OpenAI-compatible custom provider with base URL + key
- [ ] Select models via catalog search across providers
- [ ] Free-form model id accepted when catalog misses it
- [ ] Catalog refresh populates models for at least one native and one compatible provider, without destroying existing providers
- [ ] Connection test returns structured success/failure without secret leakage
- [ ] Two accounts from the same vendor can be signed into from Settings, used
      independently for turns, and removed one at a time; the sidecar never
      receives either refresh token
- [ ] Session can switch model between turns
- [ ] Known reasoning levels seed a binding, while all seven canonical levels
      remain explicitly selectable and the selected level reaches pi;
      bindings with no non-`off` level resolve to `off`
- [ ] Missing key/model blocks run with stable, actionable error codes
- [ ] At least one local provider path (Ollama or LM Studio style) documented and testable
- [ ] No product hard-limit like “only 3 vendors / 10 models”

## 20. Non-goals (MVP)

- Building our own full provider SDK ecosystem
- Guaranteeing identical tool/vision quality across all vendors
- Marketplace of providers (not needed; config is local)
- Full multi-modal attachment studio beyond model capability flags
- Automatic paid-plan discovery for every vendor portal
- Proprietary non-HTTP SDKs without pi-ai support
- Cloud-synced provider profiles

### Search setup guidance

The search checkbox uses the same request-only transport resolver as the
runtime. An opted-in official DeepSeek, xAI or legacy OpenAI Chat Completions
model can use its published search interface without another service entry or
changes to stored connection settings. Other models and search-off requests
keep their configured transport. Search is off by default. Known routes match
exact origins and paths, never display names or model substrings.
The resolved adapter remains authoritative for search extraction and replay.
Unknown connection formats are described as not integrated by this app rather
than unsupported by the vendor. See the provider configuration specification.

## StarAI account directory bootstrap

After confirming identity, Main requests `GET /api/user/desktop/bootstrap` with the normal desktop session. Version 1 binds `account_id` to the current user and includes `data` (groups and effective ratios), `pricing` (published and enabled grants), `vendors`, `studio_video_models` and optional `starai_config`. Only the relay's exact 404 unknown-URL error permits legacy group, pricing and per-group requests. An empty list is authoritative. Reject invalid snapshots, mismatched identities and outages without downgrade.

Host suspension still removes providers and secrets. Main keeps at most 200 unique model names from the prior directory in memory for one same-account preview after authentication. `starAiDirectoryStatus` carries connecting, syncing (names only), ready, failed or signedOut. Preview rows have no provider IDs or selection handlers. Publish live providers after successful configuration independently of history and onboarding. Clear stale managed entries on sign-out, failure or account changes. Retry uses the existing login flow, which first checks for a valid session. Timing diagnostics record phases and durations only; `providers.publish` is a renderer performance measure.

### Managed chat binding lifetime

Main keeps a loopback URL and local bearer for each live login, account,
provider ID and exact billing group. An access-token renewal for that login,
recommendation reorder or change to other chat grants must not replace it.
The picker still receives the new ordering. A running agent can send the
next tool result on its original binding even after all HTTP streams finish.

- Apply removals from an authenticated directory immediately. Cancel only the
  withdrawn model's requests and reject later calls locally with HTTP 403.
  Close the entire binding on group withdrawal, login replacement or logout.
- Activate additions and new listeners only after Host publication succeeds.
  If publication fails, report failure and keep only the intersection of the
  old grants and the confirmed snapshot. A late completion cannot undo logout
  or shutdown. Discovery failure still suspends new requests; accepted streams
  may finish unless a later revocation cancels them.
- A socket reset alone never authorizes a replay. The explicit pre-dispatch
  expiry rule above is unchanged. Transport logs use a process-local binding
  number, events, counts, phases, allowlisted codes, status and validated
  relay request IDs only. Do not log credentials, payloads or raw errors.

See [Managed chat binding lifetime](../../adr/starai-chat-binding-lifetime.md).

## StarAI Studio video directory

`/api/user/self/groups` can return an independent `studio_video_models` array. Each entry supplies an exact model ID, description, USD prices by resolution, billing mode, default and range of seconds, ordered resolutions and ratios (default first), image bounds and audio/video maxima. Zero minimum images permits text-only generation. Never advertise Studio models as chat models on this basis. An absent array enables the four legacy tools' models; an empty array enables none. Refreshing the account replaces the catalog.

Settings → Models → Video generation persists an optional account preference, separately from the chat selection. Revalidate it on every account sync. An explicit model beats the preference, then the server default, then MiniMax H3 768p. `GenerateVideo({listModels:true})` is a read-only capability query, never a generation. For generation, submit local files as repeated `image[]`, `audio[]` and `video[]` entries; reject unsupported inputs before submission. Pricing and reference duration validation belong to the relay. Do not retry a failed paid request automatically.

Desktop Studio video generation shares one 60-minute deadline across submission, polling and download. The local tool wrapper allows one extra minute. `MEDIA_TIMEOUT` ends the local wait, not necessarily the upstream job. Image generation retains its three-minute deadline per request.

## StarAI Studio audio

Model and voice discovery ignore empty placeholders and recognized provider defaults, not real generation or recovery inputs. In Agent chat, two consecutive audio calls with the same argument error remove the tool from subsequent model requests until the next user message. The transcript keeps each call in the process details but folds identical notices per turn and drops obsolete model-list argument errors after successful discovery. Never collapse playable results.

Only `listModels: true` treats `listModels` or `list` in the prompt, `none` in the preview and task IDs, and `no` or `/dev/null` in the image and video fields as catalog placeholders. This maps to one bodyless model-list GET, never a file read or generation. Actual prompts, references, voice or task IDs, and paid confirmation still conflict with discovery.

For providers that populate every field, an empty voice query remains a free search by default. Recognize a filled generation only with explicit approval, a supported model, nonblank prompt, disabled listing, empty query, blank preview and task selectors and default pagination. Strip only inert placeholders; preserve real references, requested formats and model-specific controls. Reject conflicting operations before any upload or charge. Filled preview and resume calls remain read-only.

`GenerateAudio` shares the native video Host gate and time budget. In Agent chat, list available models and prices, search voices and play official previews without a charge. Ask for explicit approval before a paid `confirm: true` request. Speech, sound effects, sync and music use the same signed-in wallet. Main accepts only permitted local references. Up to six recordings and voice IDs combined are allowed, recordings first; a reference image is exclusive. Sync requires a video. Songs and instrumental tracks use `starai-music`.

Submit `kind=audio` once with a stable client request ID. Poll the owner-scoped Studio generation. After a timeout, `taskId` alone resumes by generation or request ID. Never retry a paid submission automatically. On logout or account switch, stop returning results. Display completed local audio or MP4 files outside the process fold with playback controls, no autoplay, and a save action. Group runs keep the existing full Agent permission requirement and allow at most one paid attempt per request.

### Group decision model

For managed group chats, prefer `deepseek-v4.1-flash` on the live
`DeepSeek【高并发】` chat grant for Smart discussion and unresolved intermediate
handoffs. Require an enabled managed provider and matching model binding. Do not
redirect custom providers, persist this selection, compare prices or change
employee models. With no matching grant, keep the existing discussion router
and use local roster order in Handoff. After dispatch, do not replay a decision
on another model. Limit Flash to a tool-free, thinking-off, 220-token response
with a ten-second abort signal and charge reported usage to the run budget.
Malformed results, timeouts and unavailable candidates use local fallback.

### Desktop employee model defaults

Resolve the starter's model hint against enabled, live StarAI bindings with
an explicit matching `starAiGroup.chatModels` grant, never a display preview.
GPT uses the top group and Gemini uses stable. The seven former M4 roles
require the exact `Gemini稳定分组-高缓` grant for `gemini-4-neon` (currently
`xhigh` at maximum effort). The other three Neon roles retain their stable
group policy. For domestic models
compare finite nonnegative effective multipliers for that exact model only,
excluding automatic selection; tie-break by provider ID.
Do not persist automatic provider IDs in employee documents or sessions.

Use the same policy for direct employee sessions, group speakers and user
delegates. Explicit direct session choices and employee pins take precedence.
Group speakers resolve independently of the group's shared model. If the
desired grant is absent, inherit the existing session or parent default;
never manufacture a grant. Built-in and mode-owned roles are not starters.
New employees and the sixteen starters request `max`. Choose the highest
supported level at launch without replacing that preference. The Host's
initial session `off` is not an employee override. An explicit employee
`off` disables reasoning.
