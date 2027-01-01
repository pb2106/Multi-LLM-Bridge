import { SiteAdapter } from '../adapters/base.js';
import { initSelectorOverridesListener } from '../adapters/selector-overrides.js';
import {
  ContentCheckSentResponse,
  ContentPollResponse,
  ContentRequest,
} from '../background/messages.js';
import { autoDetectSiteSelectors, startElementPicker } from './picker.js';

/**
 * Registers a chrome.runtime.onMessage listener for a site-specific adapter.
 * Keeps content scripts thin and strictly scoped to the host page DOM.
 */
export function registerContentBridge(adapter: SiteAdapter): void {
  initSelectorOverridesListener();

  chrome.runtime.onMessage.addListener(
    (message: ContentRequest, _sender, sendResponse) => {
      if (!message || typeof message !== 'object' || !('type' in message)) {
        return false;
      }

      switch (message.type) {
        case 'CONTENT_HEALTH_CHECK': {
          sendResponse(adapter.healthCheck());
          return false;
        }

        case 'CONTENT_FILL': {
          const assistantCountBefore = adapter.getAssistantMessageCount();
          adapter
            .fill(message.text)
            .then((res) => {
              if (res.ok) {
                sendResponse({ ok: true, assistantCountBefore });
              } else {
                sendResponse({ ok: false, error: res.error });
              }
            })
            .catch((err) => {
              sendResponse({
                ok: false,
                error: {
                  reason: 'unknown_error',
                  message: err instanceof Error ? err.message : String(err),
                },
              });
            });
          return true;
        }

        case 'CONTENT_SEND': {
          adapter
            .send()
            .then((res) => sendResponse(res))
            .catch((err) => {
              sendResponse({
                ok: false,
                error: {
                  reason: 'unknown_error',
                  message: err instanceof Error ? err.message : String(err),
                },
              });
            });
          return true;
        }

        case 'CONTENT_POLL': {
          const error = adapter.detectError();
          const isDone = adapter.isDone();
          const assistantCount = adapter.getAssistantMessageCount();
          const match = adapter.findPromptInTranscript(message.promptTag);

          const hasStarted =
            match.found || !isDone || assistantCount > message.assistantCountBefore;

          const reply = match.hasReplyAfter
            ? match.reply
            : assistantCount > message.assistantCountBefore
              ? (adapter.readReply() ?? undefined)
              : undefined;

          const response: ContentPollResponse = {
            hasStarted,
            isDone,
            reply,
            error: error ?? undefined,
          };
          sendResponse(response);
          return false;
        }

        case 'CONTENT_CHECK_ALREADY_SENT': {
          const error = adapter.detectError();
          const isDone = adapter.isDone();
          const match = adapter.findPromptInTranscript(message.promptTag);
          const response: ContentCheckSentResponse = {
            found: match.found,
            done: match.found && isDone && match.hasReplyAfter,
            reply: match.reply,
            error: error ?? undefined,
          };
          sendResponse(response);
          return false;
        }

        case 'CONTENT_AUTO_DETECT_SELECTORS': {
          sendResponse(autoDetectSiteSelectors());
          return false;
        }

        case 'CONTENT_START_PICKER': {
          startElementPicker(message.promptLabel)
            .then((res) => sendResponse(res))
            .catch(() => sendResponse({ ok: false, cancelled: true }));
          return true;
        }

        default:
          return false;
      }
    }
  );
}
