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
5. Sign in once to `claude.ai`, `chatgpt.com`, `gemini.google.com`, and `grok.com`. After that, you don't need to keep all 4 tabs open—when you run a flow, missing AI tabs automatically open in the background inside a single collapsed **`Bridge`** tab group.

---

## 1-Click Orchestration Modes (No Syntax Required)

Pick a mode right above the input box, type plain English, and press **Enter** (`Shift+Enter` for a new line):

| Mode | What Happens Automatically |
|---|---|
| **Chat** | Normal single-model chat routed to your selected default model (`ChatGPT` by default). |
| **Council** *(default)* | Sends your question to **Claude, ChatGPT & Gemini** in parallel → **Claude** resolves contradictions and merges one clean final answer. |
| **Team** | **Claude** divides your goal into sub-tasks → editable **Work Split** card with 1-click **Approve & Run Team** → parallel execution → **1-round Team Discussion** (teammates critique each other) → **Claude** synthesizes one final Markdown answer. |
| **Build** | Multi-model blind proposals → peer ranking → pick winner → **Claude** drafts & finalizes a copy-paste **Antigravity prompt**. |

---

## Custom Flow Syntax & Slash Commands

Typing explicit `@model` tags, `-> name` / `{name}`, or slash commands works anytime in any mode:

```text
@logic audit this: {input} -> a
@research audit this: {input} -> c
@create poke holes in {a} -> b
@logic compare {a} {b} {c}
```

- `@model` picks the model (`@claude`, `@chatgpt`, `@gemini`, `@grok`). Multiple tags on one line run in parallel.
- **Role Aliases**: Default aliases are `@logic` (Claude), `@research` (Gemini), `@create` (ChatGPT), and `@roast` (Grok). Click any `@alias` chip above the composer to insert it, or **Add / Edit / Remove / Reset** custom aliases in **Settings**.
- `-> name` saves the reply; `{name}` inserts it downstream (if multiple models wrote `name`, all are included and labelled by model).
- `{input}` inserts text or file content attached via the paperclip button, drag-and-drop onto the composer, or the `{input}` text popover.
- Independent lines run in parallel; each site has its own serial queue so no tab ever has two prompts in flight.
- Click **`?`** in the top bar anytime to open the built-in **Commands, Aliases & Syntax Guide** with one-click **Insert** buttons.

### Slash Commands
- `/audit <subject>` — 4 parallel critiques (bugs, facts, alternatives, production failure roast) merged by Claude into a prioritized action list.
- `/brainstorm <topic>` — ChatGPT ideas + Gemini facts → Grok roast → Claude synthesis of top options.
- `/flow <plain english>` — Asks `@logic` to draft flow lines and shows a **Load Draft into Composer (Review & Run)** button for your approval.
- `/build <request>` — Same as **Build** mode: blind proposals → peer ranking → **Claude** generates a clean **Antigravity prompt** with one-click **Copy Prompt for Antigravity** (and optional `.md` download).
- `/change <request>` — Uses your last finalized Antigravity prompt (plus any attached `{input}` context) → **Claude** + 1 reviewer draft and finalize a delta-only follow-up prompt for Antigravity.

### Rich Markdown Rendering & Media
- **DOM → GitHub-Flavored Markdown**: All 4 adapters convert rendered reply DOM into clean Markdown (headings, nested lists, GFM tables, fenced code blocks, bold/italic, quotes, links) and render it via DOMPurify-sanitised `marked`.
- **Native Tools & Media**: Syntax `@chatgpt:image draw a bridge -> img`, `@gemini:video ... -> vid`. Configure available tools per site in **Settings**. Generated images display an inline thumbnail preview (in-memory only; never stored in `chrome.storage.local`) alongside **Open in tab** to view or download full-res files.

### Send Modes, View Modes & Tab Management
- **Auto mode (default)**: Fills the prompt box and clicks Send automatically. Includes an explicit warning in Settings that automated clicking may violate the sites' Terms of Service and get accounts limited or banned.
- **Fill-only mode (toggleable in Settings)**: Fills the prompt box and waits for you to press Send, then captures the reply automatically.
- **Final | All** segmented toggle in the top bar collapses intermediate steps into an expandable summary by default so only the final result takes focus.
- **Collapsed `Bridge` Tab Group**: Missing AI tabs open silently in the background inside one collapsed grey **`Bridge`** tab group and wait for SPA hydration before filling.
- **Grok → ChatGPT Fallback**: Enabled by default in Settings so Grok steps can automatically fall back to ChatGPT if Grok fails.

---

## Automated Selector Resilience & Fixing Broken Selectors

Web chat UIs change frequently. Multi-LLM Bridge handles selector drift with **3 automatic layers** (checked in order):

1. **Zero-Rebuild Runtime Overrides (`chrome.storage.local`)** — Saved overrides apply immediately to live content scripts without rebuilding.
2. **Static Site Config (`selectors.ts`)** — Verified, isolated selector configs per site:
   | Site | Selector Config File |
   |---|---|
   | Claude (`claude.ai`) | `src/adapters/claude/selectors.ts` |
   | ChatGPT (`chatgpt.com`) | `src/adapters/chatgpt/selectors.ts` |
   | Gemini (`gemini.google.com`) | `src/adapters/gemini/selectors.ts` |
   | Grok (`grok.com`) | `src/adapters/grok/selectors.ts` |
3. **Automatic Semantic Fallbacks** — If primary selectors miss, adapters fall back to accessibility/structural heuristics (`textarea` / `contenteditable[role="textbox"]`, composer-scoped Send/Stop buttons, and `[bridge:step-...]` anchor-based turn discovery).

### Fix a Broken Selector in 2 Clicks (No Rebuild Required)
- **From a paused `missing_selector` card**: Click **Auto-Detect** (scans and highlights the tab, saves overrides, and retries automatically) or **Pick Input** (click the composer directly in the tab).
- **From Settings → Site Selectors**: Choose a site (`Claude`, `ChatGPT`, `Gemini`, `Grok`), click **Auto-Detect** to scan and highlight matched elements on the live tab for 3 seconds, or click **Pick** next to any slot (`Input Box`, `Send Button`, `Stop Button`, `Assistant Reply`, `User Message`) for a DevTools-style point-and-click picker (`Esc` to cancel). Click **Save Selectors** or **Reset** to restore built-in defaults.

### Updating Built-In Selectors Permanently
1. Inspect the element in DevTools (`F12`), preferring `data-testid`, `aria-label`, or `role` over obfuscated/hashed CSS classes.
2. Add the new selector to the top of the matching array in `src/adapters/<site>/selectors.ts`.
3. Rebuild and reload:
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
├── adapters/        # Per-site DOM adapters, selectors.ts, heuristics.ts, selector-overrides.ts
├── content/         # Thin content-script bridges + Auto-Detect / Element Picker
├── background/      # MV3 Service Worker, StateStore, TabManager (Bridge group), ChromeStepExecutor
└── sidepanel/       # Obsidian Side Panel UI, Guide drawer, DOMPurify Markdown renderer
```