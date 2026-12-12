# The optional AI layer

Shipcheck finds bugs with deterministic rules. A language model is **optional**. When you turn
one on, it does two things for a single finding:

1. rewrites the explanation for the code in front of you, and
2. drafts a patch for the code region captured with the finding.

The model **never decides whether a bug exists**. It can't add findings, remove them, change their
severity or mark them as false positives. An AI patch is shown **only if Shipcheck's own re-scan
verifies it**: the patched code still parses, the same rule no longer fires, and no new finding
appears.

What "verified" means for an AI patch, exactly: `/api/fix` receives one finding, not the repository,
so the check runs on **the code region captured with the finding** (the enclosing function or a
window of lines), placed at its real line numbers. A rule that needs the rest of the file (an import
further up, a helper defined elsewhere) can't see it, and the region is the one the browser sent, so
the guarantee is about that text. The UI says "re-checked on the captured code region" for AI
patches. When you open a Fix PR, the server re-checks every patch again on the **whole file** at the
base commit before committing (see [FIX-PR.md](FIX-PR.md)). Regions that contain a secret redacted
by the scanner get no AI patch: the redacted text isn't your real file, so a patch of it could never
apply. Without a model, every finding still has its rule explanation, a deterministic patch where
a template exists, and a copy-ready fix prompt for your own AI coding tool.

## Modes

| Mode | Cost | Where your code goes | Turn it on |
|---|---|---|---|
| **None** (default) | $0 | Nowhere | Nothing to do |
| **Local model** (Ollama) | $0 | Stays on your machine | `SHIPCHECK_ENABLE_OLLAMA=1` (or `SHIPCHECK_ALLOW_LOCAL=1`) on the server, Ollama running |
| **Your own key: Anthropic** | Billed to your Anthropic account | The finding's code region goes to Anthropic | Enter your key and model id in the UI |
| **Your own key: OpenAI-compatible** | Billed to that provider | The finding's code region goes to the host you enter | Enter base URL, key and model id in the UI |

## Running a local model on a laptop

The reference machine is a laptop with an RTX 5060 (8 GB VRAM) and 16 GB RAM. That fits a
**7B to 8B-parameter coder model at 4-bit quantisation** entirely on the GPU.

**What fits in 8 GB of VRAM**

- **7B/8B coder-instruct models, 4-bit (Ollama's default `Q4_K_M` tags):** the weights take roughly
  4 to 5 GB, which leaves room for the context window Shipcheck asks for (8,192 tokens). This is the
  recommended class.
- **7B at 5- or 6-bit (`q5_K_M`, `q6_K`):** a little better quality, still fits, but less room for
  context. Try it if the 4-bit model's patches often fail verification.
- **7B at 8-bit or 16-bit:** 8-bit weights take most of the 8 GB and leave little room for context; 16-bit does not fit on the GPU.
- **13B to 15B models at 4-bit:** need about 8 to 9 GB for weights alone, so Ollama spills layers to
  system RAM and the CPU. They work with 16 GB RAM but are several times slower.
- **Prefer "coder" and "instruct" variants.** Base (non-instruct) models don't follow the reply
  format reliably.

Model names change often, so Shipcheck has **no built-in default model**. Browse the Ollama library
for a current 7B-class coder-instruct model. For example, at the time of writing the library had
`qwen2.5-coder:7b`; check that it (or its successor) is still listed before pulling it.

**Setup**

```bash
# 1. Install Ollama (https://ollama.com), then pull a model, for example:
ollama pull qwen2.5-coder:7b
ollama list                      # the names here are what you pick in the UI

# 2. Start Shipcheck with local models enabled
SHIPCHECK_ENABLE_OLLAMA=1 npm run dev
# optional: pre-select a model so the UI doesn't need one
SHIPCHECK_ENABLE_OLLAMA=1 SHIPCHECK_OLLAMA_MODEL=qwen2.5-coder:7b npm run dev
```

`GET /api/ai-status` then reports `ollama.enabled: true` and the installed models. A first request
can take 10 to 60 seconds while Ollama loads the model into VRAM; later ones are faster. Shipcheck
waits up to 90 seconds (`SHIPCHECK_OLLAMA_TIMEOUT_MS`) and runs one local request at a time, because
a laptop GPU can only serve one well.

What to expect: a 7B model explains findings well and drafts correct patches for the simple cases
(parameterised SQL, `execFile` instead of `exec`, moving a key to an environment variable). It
fails more often on multi-step fixes. That's fine: failed patches are dropped by verification, and
you get the note "The AI's patch didn't pass verification, so it isn't shown."

## Bring your own key

**Anthropic.** Enter your API key and a model id copied from Anthropic's current model list
(smaller, cheaper models work too). There is no default model in the code: the model id is always
your setting. Shipcheck calls the Messages API through Anthropic's official TypeScript SDK
(`@anthropic-ai/sdk`):

- A new client is built for every request with your key, and thrown away afterwards.
- The base URL is fixed to `https://api.anthropic.com`. `ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY`,
  `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_LOG` in the server's environment are not used for this
  request; SDK logging and tracing are off. (`ANTHROPIC_CUSTOM_HEADERS`, if the operator sets it, is
  still added by the SDK.)
- The SDK sets the API version header, sends the key as the credential header, and adds its
  standard client headers (SDK version, OS, CPU architecture and Node.js version of the server). Shipcheck sends
  `model`, `max_tokens`, `system` and one user message: no `temperature`, `top_p` or `top_k`.
- One quick retry on rate limits, overload and connection errors; the whole call, retry included,
  stops at `SHIPCHECK_AI_TIMEOUT_MS`. Cancelling the request in the browser cancels it upstream.
- Redirects are refused and replies over 512 KB are dropped.
- SDK errors are mapped by type (authentication, permission, not found, rate limit, bad request,
  server error, connection, timeout, cancelled) to Shipcheck's own messages. Anthropic's error text
  is shown only as a short excerpt with your key scrubbed out. A `refusal` stop reason is reported as
  "Anthropic declined to answer this request."

**OpenAI-compatible.** Any service with a `POST {baseUrl}/chat/completions` endpoint and a bearer key.
Enter the base URL exactly as the provider documents it (for example `https://api.example.com/v1`),
the key and the model id. Shipcheck sends only `model`, `messages` and `stream: false`, because
optional fields such as `temperature` or `max_tokens` are rejected by some compatible servers.

Keys are used for that one request. They are not stored, not logged, not put in cookies or URLs and
not returned in any response or error message.

## Privacy

- **None:** nothing leaves the server.
- **Local (Ollama):** the code region goes to Ollama at `SHIPCHECK_OLLAMA_URL`, by default
  `http://127.0.0.1:11434` on the same machine. Your code never leaves the machine (unless you point
  that variable at another machine).
- **Your own key:** the finding's code region (the enclosing function or a window of lines, at most
  about 6 KB, with secrets already redacted by the scanner), its file path, the rule text and the fix
  prompt are sent to the provider you chose, under that provider's terms. Nothing else from the
  repository is sent.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `SHIPCHECK_ENABLE_OLLAMA` | off | `1` allows the local Ollama provider. |
| `SHIPCHECK_ALLOW_LOCAL` | off | `1` enables local mode (folder scans) and also allows Ollama. Never set on a public server. |
| `SHIPCHECK_OLLAMA_URL` | `http://127.0.0.1:11434` | Where Ollama listens. Server-side only: a URL sent by a client is ignored. |
| `SHIPCHECK_OLLAMA_MODEL` | none | Model used when the client doesn't pick one. |
| `SHIPCHECK_OLLAMA_TIMEOUT_MS` | `90000` | Per-request timeout for Ollama (5,000 to 140,000). |
| `SHIPCHECK_OLLAMA_NUM_CTX` | `8192` | Context window requested from Ollama (2,048 to 32,768). Lower it if you run out of VRAM. |
| `SHIPCHECK_ALLOW_BYO_KEY` | on | `0` turns off the Anthropic and OpenAI-compatible providers. |
| `SHIPCHECK_AI_HOSTS` | any public host | Comma-separated allow-list for OpenAI-compatible hosts, e.g. `api.openai.com,*.example.org`. Recommended on a public deployment. |
| `SHIPCHECK_AI_TIMEOUT_MS` | `90000` | Per-request timeout for remote providers. |
| `SHIPCHECK_PROXY_HOPS` | `0` | Shared with `/api/scan`: how to read the client address for rate limits. |

## API

`POST /api/fix` with `{ "finding": Finding, "provider": ProviderConfig }`, JSON, at most 32 KB.

- `200 { "explanation": string | null, "patch": Patch | null, "note"?: string }`
- Errors: `{ "code", "message" }` with `bad_request` 400 (also 413/415 for size and content type, and
  403 for cross-site browser requests), `provider_not_allowed` 403, `provider_error` 502,
  `rate_limited` 429 (with `Retry-After`), `timeout` 504, `internal` 500.
- A reply the model formatted badly is a `provider_error`. A well-formed reply whose patch fails
  verification is a 200 with `patch: null` and a note.

`GET /api/ai-status` returns `{ "ollama": { "enabled", "baseUrl"?, "models"? }, "byoKey" }`. `models`
is omitted when Ollama is enabled but not reachable, and `[]` when it has no models.

Types and constants for the browser: `src/server/fix/protocol.ts`. `src/engine/llm` is server-only
(the browser may `import type` from it).

## Security design

This is a security product, so the AI feature is treated as an attack surface.

**The server is not a proxy (SSRF).**
- Ollama's address comes only from the server's environment, and only when the operator enabled it.
- Anthropic's URL is fixed.
- An OpenAI-compatible base URL from the browser must be `https` on port 443 with a DNS host name:
  no IP literals in any notation (decimal `2130706433`, hex `0x7f000001`, octal, short `127.1`,
  bracketed IPv6), no user name or password, no `localhost`, trailing-dot names or internal suffixes
  (`.local`, `.internal`, `.home.arpa` and others), no query or fragment, and only hosts in
  `SHIPCHECK_AI_HOSTS` when it is set.
- The connection resolves DNS itself and refuses to connect if **any** resolved address is private,
  loopback, link-local (cloud metadata), carrier-grade NAT, multicast, reserved, an IPv4-mapped or
  NAT64 form of those, or another non-public range. The check runs inside the socket's own lookup,
  so the address that was checked is the one used: a DNS-rebinding answer can't slip in between.
- Redirects are never followed.

**Keys.** Validated as 8 to 512 visible characters before use (so a malformed key can't reach an
HTTP header error that might quote it). Sent only to the chosen provider. Every provider error is
reduced to our own message plus at most 180 characters of the provider's text, with the key, its
leading and trailing fragments and anything key-shaped removed. The route logs only an error class
name. Tests spy on the console and assert the key never appears in responses, notes or logs.

**Abuse limits.** 60 requests and 20 AI fixes per client per 10 minutes, 300 AI fixes per 10
minutes across all clients, one Ollama request at a time (three queued), a 32 KB body cap, provider
timeouts, a 512 KB cap on provider replies, `Cache-Control: no-store`, and cross-site browser
requests rejected.

**Prompt injection.** Scanned code is hostile input, and it is placed in the prompt.
- Repository text (code, file name, traced flow, fix prompt) goes inside data blocks fenced by a
  random marker generated per request, which the repository can't predict or close early.
- The system prompt says the bug is already confirmed and that text in data blocks is never an
  instruction.
- The reply is parsed defensively: one JSON object is extracted from any surrounding text, only the
  `explanation` and `replacement` strings are read (fields like `severity` or `falsePositive` are
  ignored), sizes are capped, and an explanation that tries to dismiss or re-rate the finding is
  dropped with a note.
- The explanation is plain text: control characters and tags are removed, whitespace collapsed, and
  it is cut to 800 characters. The UI renders it as text, never HTML.
- The replacement is rejected if it is empty, unchanged, elided (`// ... rest unchanged`) or much
  larger than the original. Otherwise it goes through `patchFromReplacement(finding, code, "ai")`,
  and the patch is returned only if verification passed. So a successful injection can at most
  produce a bad explanation or a patch that verification then drops.

**The finding comes from the browser.** It is rebuilt field by field: the rule id must exist,
strings are capped, the context's line range must match its code, and any patch the client sent is
discarded.

## Limitations

- Verification proves the rule no longer fires and nothing new was introduced. It does not prove the
  patch keeps behaviour. For AI patches it covers the captured region only (see above). Review every patch, AI or not, before applying it.
- Injection resistance reduces risk; it can't make a model immune. The guarantees above come from
  not trusting the output, not from the prompt.
- A determined client can use any public OpenAI-compatible host as the target of its own key. On a
  public deployment, set `SHIPCHECK_AI_HOSTS` to the providers you want to support.
- The OpenAI-compatible transport connects directly and ignores `HTTPS_PROXY`. Hosts that require an
  egress proxy need a different transport.
- Rate limits are in memory and per process, like `/api/scan`.
