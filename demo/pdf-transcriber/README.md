# PDF Transcriber Demo

Source files for the PDF transcriber Knative function. This is the demo use
case for the TP: upload a PDF, get back AI-transcribed text.

## Files

- `Function.java` - Quarkus JAX-RS handler. Serves the SPA on `GET /` and
  accepts PDF uploads on `POST /upload`. Calls Claude through an
  Anthropic-compatible API (the EnMaaS gateway) via the Anthropic Java SDK.
- `index.html` - Standalone copy of the SPA embedded in `Function.java`.
  Useful for previewing the UI without running the backend.
- `pom.xml` - Modified Maven config (quarkus-rest, Anthropic SDK, Java 17).
- `application.properties` - Quarkus config (timeout, body size).
- `STEPS.md` - Console plugin walkthrough with screenshots.

## AI Access

The function calls Claude through the EnMaaS gateway, which exposes the
Anthropic Messages API. It needs an EnMaaS API key; no GCP project or
Google credentials are involved.

| Variable | Required | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | yes | EnMaaS API key. Provide it from a Kubernetes Secret, never as a plain value. |
| `ANTHROPIC_BASE_URL` | yes, for EnMaaS | EnMaaS gateway URL. Without it the SDK calls the public Anthropic API. |
| `ANTHROPIC_MODEL` | no | Model ID. Defaults to `claude-sonnet-5-5`. |

If you use Claude Code with EnMaaS, the gateway URL and key are the
`ANTHROPIC_BASE_URL` and `ANTHROPIC_API_KEY` values in the `env` block of
`~/.claude/settings.json`.

On the cluster, store the key in a Secret in the function's namespace:

```sh
oc create secret generic enmaas-api-key \
  --from-env-file=demo/pdf-transcriber/.env \
  -n pdf-transcriber
```

This reads the values from `.env` (see below), so the key never appears on
the command line.

Then reference the Secret from `func.yaml`. The function's repository is
public, so only the reference is committed:

```yaml
run:
  envs:
  - name: ANTHROPIC_API_KEY
    value: '{{ secret:enmaas-api-key:ANTHROPIC_API_KEY }}'
  - name: ANTHROPIC_BASE_URL
    value: <EnMaaS gateway URL>
```

For local runs, copy `.env.example` to `.env` and fill in your values
(the `.env` file is gitignored):

```sh
cp .env.example .env
```

The `/pdf-transcription-demo` skill reads `.env` and applies these values to
the cluster.

If the API key is missing, the UI still loads and uploads return
`ANTHROPIC_API_KEY environment variable is not set`.

## AI Prompting

The function uses the Anthropic Java SDK (`AnthropicOkHttpClient`) with the
gateway base URL and API key. On upload, it:

1. Reads the PDF bytes and base64-encodes them.
2. Sends a single message to Claude with two content blocks:
   - A `DocumentBlockParam` containing the base64 PDF as a `Base64PdfSource`
   - A `TextBlockParam` with the instruction text
3. Joins the response text blocks into a single transcript string.

The instruction sent to the model:

> Transcribe this PDF document. Return the complete text content, preserving
> the original structure and formatting as much as possible.

The model must accept PDF document blocks. Claude models on EnMaaS do; the
non-Claude models there (for example GLM) reject them.

Configuration:

| Setting | Value |
|---|---|
| Model | `claude-sonnet-5-5` (override with `ANTHROPIC_MODEL`) |
| Max output tokens | 64,000 |
| Timeout | 5 minutes |

## Getting started

- **Deploy from the web console**: follow [STEPS.md](STEPS.md).
- **Deploy with the func CLI**: run `/pdf-transcription-demo` in Claude Code
  (full e2e: prerequisites, cluster login, scaffold, operators, deploy).
