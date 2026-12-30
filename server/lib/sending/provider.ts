/**
 * Outbound send provider contracts (Module 49). Same shape discipline as
 * lib/payments/provider.ts: tiny interfaces, adapters own the HTTP, the
 * resolver owns settings + secret names. OpenLevel relays through the
 * LOCATION's own Brevo/Twilio account — we are never the sender of record.
 */

/** One personalized email, ready to hand to the provider. */
export interface EmailMessage {
  to: string
  toName?: string
  subject: string
  text: string
  /** The same email as a web page, when the sender has one. The text stays as the fallback. */
  html?: string
  /** Extra email headers, such as List-Unsubscribe. */
  headers?: Record<string, string>
  /** Cancels the request when the caller stops waiting. */
  signal?: AbortSignal
}

/** One personalized SMS. The from-number is adapter config, not per-message. */
export interface SmsMessage {
  to: string
  body: string
  /** Public https URLs of pictures or files to send as an MMS. */
  mediaUrls?: string[]
  /** Cancels the request when the caller stops waiting. */
  signal?: AbortSignal
}

export interface SendResult {
  /** Provider-side message id, for delivery audits. */
  externalId: string
  provider: string
}

export interface EmailSender {
  name: string
  sendEmail(msg: EmailMessage): Promise<SendResult>
}

export interface SmsSender {
  name: string
  sendSms(msg: SmsMessage): Promise<SendResult>
}
