import { randomUUID } from 'node:crypto'

/** One e-mail to deliver. `from` / `fromName` fall back to the sender's configured default. */
export interface EmailMessage {
  /** At least one address. */
  to: readonly string[]
  subject: string
  /** Plain text, or HTML with `html: true`. */
  body: string
  html?: boolean
  cc?: readonly string[]
  from?: string
  fromName?: string
}

/** The provider that accepted the message, and its message id when it gives one. */
export interface EmailDeliveryResult {
  provider: string
  providerMessageId?: string
}

/**
 * Sends e-mail through whatever transport backs it: the logging fake in development and tests, SMTP in production.
 * Throws when delivery fails, so the caller decides how to retry; nothing here queues, retries or persists.
 */
export interface EmailSender {
  send(message: EmailMessage): Promise<EmailDeliveryResult>
}

/** Refuses a message with no recipient: every sender checks it before delivering. */
export function assertEmailMessage(message: EmailMessage): void {
  if (!message.to.some((to) => to.trim())) throw new TypeError('An e-mail needs at least one recipient.')
}

/** Writes the message to the log instead of delivering it: the default for development and tests. */
export function loggingEmailSender(log: (line: string) => void = console.info): EmailSender {
  return {
    async send(message) {
      assertEmailMessage(message)
      log(
        `[FAKE EMAIL] From: ${message.from ?? '(default sender)'} | To: ${message.to.join(', ')} | ` +
          `Cc: ${message.cc?.length ? message.cc.join(', ') : '-'} | Subject: ${message.subject}\n${message.body}`,
      )

      return { provider: 'logging', providerMessageId: randomUUID().replaceAll('-', '') }
    },
  }
}
