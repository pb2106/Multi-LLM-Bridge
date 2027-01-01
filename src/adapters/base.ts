import { AdapterErrorResult, MediaItem, ModelId } from '../core/types.js';

export interface AdapterHealthResult {
  ok: boolean;
  error?: AdapterErrorResult;
}

export interface ReadReplyResult {
  text: string;
  media: MediaItem[];
  truncated?: boolean;
}

export interface TranscriptMatchResult {
  found: boolean;
  /** True if there is an assistant message rendered after the matching user prompt. */
  hasReplyAfter: boolean;
  reply?: ReadReplyResult;
}

/**
 * Per-site DOM adapter contract.
 * Each site keeps its selectors in a single adjacent `selectors.ts` file.
 */
export interface SiteAdapter {
  readonly model: ModelId;

  /** Verify the chat UI is loaded and the input box is present. */
  healthCheck(): AdapterHealthResult;

  /** Fill the prompt into the site's composer without pressing send. */
  fill(text: string): Promise<{ ok: true } | { ok: false; error: AdapterErrorResult }>;

  /** Press the site's send button (used only in opt-in Auto mode). */
  send(): Promise<{ ok: true } | { ok: false; error: AdapterErrorResult }>;

  /** True when the stop button is NOT present (generation has stopped). */
  isDone(): boolean;

  /** Count of assistant message blocks currently in the transcript. */
  getAssistantMessageCount(): number;

  /** Read the latest assistant reply text and any media metadata. */
  readReply(): ReadReplyResult | null;

  /** Detect login screens, captchas, rate limits, or send errors. */
  detectError(): AdapterErrorResult | null;

  /** Inspect the transcript for a step's prompt tag (used for crash recovery & send detection). */
  findPromptInTranscript(promptTag: string): TranscriptMatchResult;
}
