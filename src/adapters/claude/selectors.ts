/**
 * Single selector config file for claude.ai.
 * Derived from real claude.ai DOM inspection (never guessed).
 * If Claude updates its UI, update selectors here only.
 */
export const CLAUDE_SELECTORS = {
  /** TipTap / ProseMirror prompt input box */
  inputBox: [
    '[data-testid="chat-input"]',
    'div.ProseMirror[contenteditable="true"][role="textbox"]',
  ],

  /** Send message button (enabled once input has text) */
  sendButton: [
    '[data-testid="chat-input-send"]',
    'button[aria-label="Send message"]',
  ],

  /** Stop response button (present while Claude is streaming) */
  stopButton: [
    '[data-testid="chat-input-stop"]',
    'button[aria-label="Stop response"]',
  ],

  /** Assistant message turns in the transcript */
  assistantMessage: [
    '[data-testid="assistant-message"]',
    '[data-reply-words="true"]',
  ],

  /** Prose/markdown text inside an assistant message (excludes TurnStatus UI chrome) */
  assistantProse: [
    '[data-reply-words="true"] .standard-markdown',
    '[data-reply-words="true"] [data-cds="Prose"]',
    '[data-reply-words="true"]',
    '.standard-markdown',
  ],

  /** User message turns in the transcript */
  userMessage: [
    '[data-testid="user-message"]',
  ],

  /** Ordered transcript rows containing either user or assistant messages */
  transcriptRow: [
    '[data-testid="transcript-row"]',
  ],

  /** File / artifact cards attached to an assistant reply */
  fileCard: [
    '[data-testid="file-card-block"]',
  ],

  fileCardTitle: [
    '[data-testid="file-card-open"]',
  ],

  /** Error, failed send, and notice regions */
  errorRegions: [
    '[data-testid="failed-send-status-region"]',
    '[data-testid="hub-turn-failure-announcer"]',
    '[data-testid="hub-composer-notices"]',
  ],
} as const;
