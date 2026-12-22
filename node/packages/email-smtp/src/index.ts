import { assertEmailMessage, type EmailSender } from '@leonardopottmayer/tars-email'
import { createTransport } from 'nodemailer'

export interface SmtpEmailOptions {
  host: string
  /** Default 587 (submission with STARTTLS). */
  port?: number
  /** Require STARTTLS on the port. With `false`, port 465 is TLS from the start and others upgrade when offered. Default `true`. */
  startTls?: boolean
  /** Authenticates only when set: leave it out for an open relay such as a local Mailpit. */
  username?: string
  password?: string
  /** The sender when a message sets none. */
  from: string
  fromName?: string
}

/**
 * Delivers over SMTP with nodemailer: a fresh connection per message, so one sender serves the whole application.
 * The options are checked here, so a missing host or sender stops the application at startup.
 */
export function smtpEmailSender(options: SmtpEmailOptions): EmailSender {
  const { host, port = 587, startTls = true, username, password, from, fromName } = options
  if (!host?.trim()) throw new TypeError('SMTP host is required.')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('SMTP port must be between 1 and 65535.')
  if (!from?.trim()) throw new TypeError('SMTP sender (from) is required.')

  const transport = createTransport({
    host,
    port,
    secure: !startTls && port === 465,
    requireTLS: startTls,
    ...(username ? { auth: { user: username, pass: password ?? '' } } : {}),
  })

  return {
    async send(message) {
      assertEmailMessage(message)
      const info = await transport.sendMail({
        from: { name: message.fromName ?? fromName ?? '', address: message.from ?? from },
        to: [...message.to],
        cc: message.cc?.length ? [...message.cc] : undefined,
        subject: message.subject,
        [message.html ? 'html' : 'text']: message.body,
      })

      return { provider: 'smtp', providerMessageId: info.response }
    },
  }
}
