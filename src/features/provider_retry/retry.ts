import { type AssistantMessage } from '@earendil-works/pi-ai'
import { type MessageEndEvent } from '@earendil-works/pi-coding-agent'

const RETRY_PREFIX = 'server error: '
// Keep in sync with meridian_session_affinity: that feature retries this error itself after a successful login.
const CLAUDE_AUTH_ERROR = /Failed to authenticate|OAuth session expired/i
// SDKs often throw before after_provider_response, retaining the HTTP status only in their error text.
const HTTP_ERROR = /^(?:Error:\s*)?(?:HTTP\s+)?(?<status>[345]\d{2})(?=[:\s]|$)|^(?:Error:\s*)?[\w -]*API error \((?<prefixedStatus>[345]\d{2})\):/i

/** Pi natively retries this prefix, so it keeps Pi's quota/overflow exclusions, retry budget, and cancellation in charge. */
export const markRetryable = (message: AssistantMessage): AssistantMessage => {
  const errorMessage = message.errorMessage ?? 'Unknown provider error'
  return errorMessage.startsWith(RETRY_PREFIX) ? message : { ...message, errorMessage: `${RETRY_PREFIX}${errorMessage}` }
}

export const classifyProviderError = ({ message }: MessageEndEvent, responseStatus?: number): { message: AssistantMessage } | undefined => {
  if (message.role !== 'assistant' || message.stopReason !== 'error') {
    return undefined
  }
  const errorMessage = message.errorMessage ?? 'Unknown provider error'
  if (errorMessage.startsWith(RETRY_PREFIX) || CLAUDE_AUTH_ERROR.test(errorMessage)) {
    return undefined
  }

  const groups = HTTP_ERROR.exec(errorMessage.trim())?.groups
  const textStatus = groups === undefined ? undefined : Number(groups.status ?? groups.prefixedStatus)
  // A successful HTTP response can still fail mid-stream; it supplies no failure status.
  const status = responseStatus !== undefined && responseStatus >= 300 ? responseStatus : textStatus
  if (status !== undefined && (status < 500 || status >= 600)) {
    return undefined
  }

  return { message: markRetryable(message) }
}
