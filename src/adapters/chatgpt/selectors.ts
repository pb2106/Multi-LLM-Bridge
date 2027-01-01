/**
 * Single selector config file for chatgpt.com.
 * Derived from real chatgpt.com DOM inspection (never guessed).
 * If ChatGPT updates its UI, update selectors here only.
 */
export const CHATGPT_SELECTORS = {
  /** ProseMirror composer input */
  inputBox: [
    'div.ProseMirror[contenteditable="true"][aria-label="Ask ChatGPT"]',
    'div.ProseMirror[data-composer-markdown][contenteditable="true"]',
    'div#prompt-textarea[contenteditable="true"]',
    'div.ProseMirror[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"][role="textbox"]',
  ],

  /** Send button (visible once prompt has text) */
  sendButton: [
    'button[type="submit"][data-composer-primary-action]',
    'button[aria-label="Send"][data-composer-primary-action]',
  ],

  /** Stop button (visible while ChatGPT is streaming a response) */
  stopButton: [
    'button[aria-label="Stop"][data-composer-primary-action]',
    'button[aria-label="Stop streaming"]',
  ],

  /** Assistant response containers in the transcript */
  assistantMessage: [
    '[data-dil-response]',
    '[data-message-author-role="assistant"]',
  ],

  /** Generated image gallery and preview img inside assistant turns */
  generatedImageGallery: '[data-testid="generated-image-gallery"]',
  generatedImage: '[data-testid="generated-image-preview"] img',

  /** User message bubbles in the transcript */
  userMessage: [
    '[data-user-message-bubble="true"]',
    '[data-message-author-role="user"]',
  ],

  /** Potential alert / error banners */
  errorRegions: [
    '[role="alert"]',
  ],
} as const;
