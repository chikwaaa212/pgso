import 'server-only'

import nodemailer, { type Transporter } from 'nodemailer'

/**
 * Gmail SMTP sender used for signup verification codes.
 *
 * Env:
 * - `GMAIL`       — the Gmail address that sends the mail.
 * - `APP_PASSWORD` — a Google App Password (16 chars, spaces optional).
 * - `MAIL_FROM_NAME` (optional) — display name shown to the recipient.
 *
 * App Passwords require 2-Step Verification on the Google account. When the
 * values are missing the app previously relied on Supabase's built-in mailer;
 * this module makes the flow work with the project's own Gmail inbox.
 */

function senderAddress(): string {
  return (process.env.GMAIL ?? '').trim()
}

function appPassword(): string {
  // Google shows the password grouped as "abcd efgh ijkl mnop".
  return (process.env.APP_PASSWORD ?? '').replace(/\s+/g, '')
}

export function isMailerConfigured(): boolean {
  return Boolean(senderAddress() && appPassword())
}

let cachedTransporter: Transporter | null = null

function transporter(): Transporter {
  if (cachedTransporter) return cachedTransporter

  const user = senderAddress()
  const pass = appPassword()
  if (!user || !pass) {
    throw new Error(
      'Email service is not configured. Set GMAIL and APP_PASSWORD in your environment.'
    )
  }

  cachedTransporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass },
  })
  return cachedTransporter
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export interface SignupCodeEmail {
  to: string
  code: string
  fullName?: string | null
  expiresInMinutes: number
}

interface CodeEmailContent {
  to: string
  code: string
  fullName?: string | null
  expiresInMinutes: number
  subject: string
  lead: string
}

async function sendCodeEmail({
  to,
  code,
  fullName,
  expiresInMinutes,
  subject,
  lead,
}: CodeEmailContent): Promise<void> {
  const from = senderAddress()
  const fromName = (process.env.MAIL_FROM_NAME ?? 'PGSO PSMS').trim()
  const greeting = fullName?.trim() ? `Hi ${fullName.trim()},` : 'Hello,'

  const text = [
    greeting,
    '',
    lead,
    '',
    `Your PGSO PSMS code is: ${code}`,
    '',
    `This code expires in ${expiresInMinutes} minutes. If you did not request this, you can ignore this email.`,
    '',
    '— PGSO Property & Supply Management System',
  ].join('\n')

  const html = `
    <div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#0f172a">
      <p>${escapeHtml(greeting)}</p>
      <p>${escapeHtml(lead)}</p>
      <p style="font-size:30px;font-weight:700;letter-spacing:8px;margin:16px 0;color:#0f172a">${escapeHtml(code)}</p>
      <p>This code expires in ${expiresInMinutes} minutes. If you did not request this, you can ignore this email.</p>
      <p style="color:#64748b;font-size:12px">— PGSO Property &amp; Supply Management System</p>
    </div>
  `

  await transporter().sendMail({
    from: `"${fromName}" <${from}>`,
    to,
    subject,
    text,
    html,
  })
}

/** Sends the signup verification code through the configured Gmail account. */
export async function sendSignupCodeEmail({
  to,
  code,
  fullName,
  expiresInMinutes,
}: SignupCodeEmail): Promise<void> {
  await sendCodeEmail({
    to,
    code,
    fullName,
    expiresInMinutes,
    subject: `Your PGSO PSMS verification code: ${code}`,
    lead: 'Your PGSO PSMS verification code is:',
  })
}

/** Sends the password-reset verification code through Gmail. */
export async function sendPasswordResetCodeEmail({
  to,
  code,
  fullName,
  expiresInMinutes,
}: SignupCodeEmail): Promise<void> {
  await sendCodeEmail({
    to,
    code,
    fullName,
    expiresInMinutes,
    subject: `Your PGSO PSMS password reset code: ${code}`,
    lead: 'We received a request to reset your PGSO PSMS password. Your reset code is:',
  })
}
