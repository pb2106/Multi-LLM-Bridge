<p align="center">
  <img src="./public/icons/icon-128.png" alt="Multi-LLM Bridge icon" width="72" height="72" />
</p>

# Multi-LLM Bridge

A personal Chrome Extension (Manifest V3, TypeScript, Vite) with a single Side Panel to orchestrate **Claude**, **ChatGPT**, **Gemini**, and **Grok** together through the web chats you are already logged into.

- **Zero paid APIs, zero backend, zero telemetry.**
- **Host permissions strictly scoped** to `claude.ai`, `chatgpt.com`, `gemini.google.com`, and `grok.com`.
- **Safe by design**: never reads cookies/tokens/passwords, never parses commands from model replies, renders all replies as DOMPurify-sanitised Markdown (never raw HTML).

---

## Build & Load Unpacked in Chrome

### Prerequisites
- Node.js 20+ and npm

### 1. Install & Build
```bash
npm install
npm run test     # Run unit & integration tests (Vitest)
npm run build    # Type-check + bundle extension into dist/
```

### 2. Load Unpacked in Chrome / Brave
1. Open `chrome://extensions` (or `brave://extensions`).
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `dist/` folder inside this repository.
4. Pin **Multi-LLM Bridge** to your toolbar and click its icon to open the Side Panel.
5. Open your logged-in tabs for `claude.ai`, `chatgpt.com`, `gemini.google.com`, and `grok.com`.

---

## Flow Syntax

```text
@claude audit this: {input} -> a
@gemini audit this: {input} -> c
@chatgpt poke holes in {a} -> b
@claude compare {a} {b} {c}
```

- `@model` picks the model (`@claude`, `@chatgpt`, `@gemini`, `@grok`). Multiple tags on one line run in parallel.
- Role aliases (editable in **Settings**): `@logic` (Claude), `@research` (Gemini), `@create` (ChatGPT), `@roast` (Grok).
- `-> name` saves the reply; `{name}` inserts it downstream (if multiple models wrote `name`, all are included and labelled by model).
- `{input}` inserts text or file content attached in the composer.
- Independent lines run in parallel; each site has its own serial queue so no tab ever has two prompts in flight.
- A line with no `@` tags, references, or `->` is normal chat routed to your selected default model.

### Presets & Workflows
- `/audit <subject>` — Multi-model audit + critique + prioritized synthesis.
- `/brainstorm <topic>` — Ideas + facts + roast + synthesis.
- `/flow <plain english>` — Asks `@logic` to draft flow lines and shows a **Load Draft into Composer (Review & Run)** button for your approval.
- `/build <request>` — 7-stage coding workflow: independent proposals → anonymized blind peer ranking → your tie-break/winner choice → Claude drafts task → single-pass review (max 3 fixes or `LGTM`) → Claude finalizes → your approval → saves `.agent/task-NNN.md` (ending with `.agent/report.md` instructions).
- `/change <request>` — Checks `.agent/report.md` freshness against the latest `task-NNN.md`, drafts a delta-only task with Claude + 1 reviewer, and writes the next numbered `.agent/task-NNN.md` after approval.

### Native Tools & Media
- Syntax: `@chatgpt:image draw a bridge -> img`, `@gemini:video ... -> vid`.
- Configure available tools per site in **Settings** (unavailable tools are rejected before running).
- v1 pauses the step so you toggle the tool in the tab and click **Confirm** (connectors and publish/send/delete prompts are always confirmed by you in the tab).
- Media outputs render a card with **Open in tab** (only metadata is stored in `chrome.storage.local`). Downstream steps referencing media pause until you download and attach the file manually.

### Send Modes & View Modes
- **Auto mode (default)**: Fills the prompt box and clicks Send automatically. Includes an explicit warning in Settings that automated clicking may violate the sites' Terms of Service and get accounts limited or banned.
- **Fill-only mode (toggleable in Settings)**: Fills the prompt box and waits for you to press Send, then captures the reply automatically.
- **Final Only / All Steps** toggle in the top bar keeps the narrow sidebar clean by collapsing intermediate steps into an expandable summary.

---

## How to Fix a Broken Selector

Web chat UIs change frequently. Every site's selectors live in **one isolated config file**:

| Site | Selector Config File |
|---|---|
| Claude (`claude.ai`) | `src/adapters/claude/selectors.ts` |
| ChatGPT (`chatgpt.com`) | `src/adapters/chatgpt/selectors.ts` |
| Gemini (`gemini.google.com`) | `src/adapters/gemini/selectors.ts` |
| Grok (`grok.com`) | `src/adapters/grok/selectors.ts` |

### Steps to Update a Selector
1. Open the affected site in Chrome and open **DevTools** (`F12` → Elements tab).
2. Inspect the broken element:
   - **Prompt input box** (`inputBox`): the `contenteditable="true"` div or `<textarea>`
   - **Send button** (`sendButton`): visible once text is typed
   - **Stop button** (`stopButton`): visible while the model is streaming
   - **Assistant reply block** (`assistantMessage`): one completed model message container
   - **User message block** (`userMessage`): one sent user message container (used for `[bridge:step-...]` crash recovery)
3. Prefer stable attributes like `data-testid`, `data-test-id`, `aria-label`, or `role` over obfuscated CSS class names.
4. Add the new selector at the top of the matching array in `src/adapters/<site>/selectors.ts`.
5. Rebuild and reload:
   ```bash
   npm run build
   ```
   Then click **Reload** on Multi-LLM Bridge in `chrome://extensions` and refresh the site tab (`F5`).

---

## Architecture

```text
src/
├── core/            # Pure TypeScript (zero browser APIs), fully unit tested
│   ├── parser.ts    # Flow syntax parser
│   ├── validator.ts # Static validation (unknown refs, duplicates, cycles, tools)
│   ├── graph.ts     # DAG builder & downstream invalidation
│   ├── scheduler.ts # Per-site queues, parallel dispatch, crash recovery
│   ├── handoff.ts   # Project handoff brief formatter
│   └── workflows/   # /build, /change, /audit, /brainstorm, /flow
├── fake-adapter/    # Deterministic test adapter (canned replies, errors, crashes)
├── adapters/        # Per-site DOM adapters + isolated selectors.ts files
├── content/         # Thin content-script bridges
├── background/      # MV3 Service Worker, StateStore, TabManager, ChromeStepExecutor
└── sidepanel/       # Side Panel UI, DOMPurify Markdown renderer, FS Access API
```