/**
 * Single selector config file for grok.com.
 * Derived from real grok.com DOM inspection (never guessed).
 * If Grok updates its UI, update selectors here only.
 */
export const GROK_SELECTORS = {
  /** Controlled <textarea> prompt input (excludes aria-less autosize mirror) */
  inputBox: [
    'textarea[aria-label="Ask Grok anything"]',
    'textarea[placeholder*="Ask"]',
    'textarea[aria-autocomplete="list"]',
  ],

  /** Send button */
  sendButton: [
    'button[data-testid="chat-submit"]',
    'button[data-composer-action="send"]',
    'button[type="submit"][aria-label="Send"]',
  ],

  /** Stop button (visible while Grok is streaming) */
  stopButton: [
    'button[data-testid="composer-stop"]',
    'button[aria-label="Stop"]',
  ],

  /** Assistant response containers */
  assistantMessage: [
    '[data-response-markdown="true"]',
    '[data-streamdown-chat-markdown]',
  ],

  /** User message blocks */
  userMessage: [
    '[data-testid="user-message"]',
    '[data-bubble-text]',
  ],

  /** Alert / error regions */
  errorRegions: [
    '[role="alert"]',
  ],
} as const;
