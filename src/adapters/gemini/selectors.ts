/**
 * Single selector config file for gemini.google.com.
 * Derived from real gemini.google.com DOM inspection (never guessed).
 * If Gemini updates its UI, update selectors here only.
 */
export const GEMINI_SELECTORS = {
  /** Quill contenteditable composer inside <rich-textarea> */
  inputBox: [
    'rich-textarea .ql-editor[contenteditable="true"][role="textbox"]',
    '.ql-editor[contenteditable="true"][aria-label="Enter a prompt for Gemini"]',
    'rich-textarea [contenteditable="true"]',
  ],

  /** Send message button */
  sendButton: [
    '[data-test-id="send-button-container"] button[aria-label="Send message"]',
    'button[aria-label="Send message"]',
  ],

  /** Stop response button (visible while Gemini is streaming) */
  stopButton: [
    '[data-test-id="send-button-container"] button[aria-label="Stop response"]',
    'button[aria-label="Stop response"]',
    'gem-icon-button.stop button',
  ],

  /** Assistant response containers in the transcript */
  assistantMessage: [
    'model-response-content .markdown-main-panel',
    'message-content .markdown',
  ],

  /** Outer response block (used to scan for generated images/videos/files) */
  assistantOuter: [
    '.response-container',
    'model-response-content',
  ],

  /** User message blocks in the transcript */
  userMessage: [
    'user-query-content .query-text',
    'user-query-content',
  ],

  /** Error / alert banners */
  errorRegions: [
    '[role="alert"]',
    '.error-message',
  ],
} as const;
