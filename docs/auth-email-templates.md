# Supabase Auth email templates (signup + password reset)

The app no longer generates its own email verification codes. It now asks
**Supabase Auth** to send them, so the message body comes from the Supabase
dashboard templates (sent through the project's SMTP settings — see
*Authentication → Emails → SMTP Settings*).

The app verifies the 6-digit code with `verifyOtp`, so the templates **must**
render `{{ .Token }}` (not only `{{ .ConfirmationURL }}`). If a template only
contains the confirmation link, users will have no code to enter.

## One design for both emails

Supabase has two separate templates (**Confirm signup** and **Reset Password**),
but they must use the **same design**. Use the canonical HTML and plain-text
blocks below for both. Only these two things change between them:

| Template | Subject | Intro line |
| --- | --- | --- |
| **Confirm signup** | `Your PGSO PSMS verification code: {{ .Token }}` | `Your PGSO PSMS verification code is:` |
| **Reset Password** | `Your PGSO PSMS password reset code: {{ .Token }}` | `We received a request to reset your PGSO PSMS password. Your reset code is:` |

Everything else — spacing, colors, code styling, footer — is identical.

## Dashboard settings

1. **Authentication → Providers → Email**
   - Enable email signups and **Confirm email** (the app signs users up
     unconfirmed, then verifies the typed code).
   - Set **Email OTP Length** to `6` (matches the app's input).
   - Optionally set **Email OTP Expiration** (the app default was 10 minutes).
2. **Authentication → Emails → SMTP Settings**
   - Enable custom SMTP (Gmail in the current project) so mail is delivered
     reliably and the built-in rate limit no longer applies.
3. **Authentication → Emails → Templates**
   - Paste the canonical body below into **both** templates and change only the
     subject + intro line per the table above.

> **Use `{{ .Token }}` only — do not include `{{ .ConfirmationURL }}`.**
> The link and the 6-digit code are the same one-time token: clicking the link
> consumes it, so the user's manual code would then be invalid. The app only
> verifies the typed code, so a link-only template will not work.

### Canonical HTML (paste into both templates)

```html
<div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#0f172a">
  <p>Hello,</p>
  <p><!-- INTRO LINE: see the table above --></p>
  <p style="font-size:30px;font-weight:700;letter-spacing:8px;margin:16px 0;color:#0f172a">
    {{ .Token }}
  </p>
  <p>Enter this code on the PGSO PSMS page to confirm <strong>{{ .Email }}</strong>.</p>
  <p>This code expires shortly. If you did not request this, you can ignore this email.</p>
  <p style="color:#64748b;font-size:12px">— PGSO Property &amp; Supply Management System</p>
</div>
```

### Canonical plain text (paste into both templates)

```
Hello,

<!-- INTRO LINE: see the table above -->

{{ .Token }}

Enter this code on the PGSO PSMS page to confirm {{ .Email }}.
This code expires shortly. If you did not request this, you can ignore this email.
```

---

## Ready-to-paste variants

These are the same design, with the intro line already filled in.

### Confirm signup

**Subject**

```
Your PGSO PSMS verification code: {{ .Token }}
```

**HTML**

```html
<div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#0f172a">
  <p>Hello,</p>
  <p>Your PGSO PSMS verification code is:</p>
  <p style="font-size:30px;font-weight:700;letter-spacing:8px;margin:16px 0;color:#0f172a">
    {{ .Token }}
  </p>
  <p>Enter this code on the PGSO PSMS page to confirm <strong>{{ .Email }}</strong>.</p>
  <p>This code expires shortly. If you did not request this, you can ignore this email.</p>
  <p style="color:#64748b;font-size:12px">— PGSO Property &amp; Supply Management System</p>
</div>
```

**Plain text**

```
Hello,

Your PGSO PSMS verification code is:

{{ .Token }}

Enter this code on the PGSO PSMS page to confirm {{ .Email }}.
This code expires shortly. If you did not request this, you can ignore this email.
```

### Reset Password

**Subject**

```
Your PGSO PSMS password reset code: {{ .Token }}
```

**HTML**

```html
<div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#0f172a">
  <p>Hello,</p>
  <p>We received a request to reset your PGSO PSMS password. Your reset code is:</p>
  <p style="font-size:30px;font-weight:700;letter-spacing:8px;margin:16px 0;color:#0f172a">
    {{ .Token }}
  </p>
  <p>Enter this code on the PGSO PSMS page to confirm <strong>{{ .Email }}</strong>.</p>
  <p>This code expires shortly. If you did not request this, you can ignore this email.</p>
  <p style="color:#64748b;font-size:12px">— PGSO Property &amp; Supply Management System</p>
</div>
```

**Plain text**

```
Hello,

We received a request to reset your PGSO PSMS password. Your reset code is:

{{ .Token }}

Enter this code on the PGSO PSMS page to confirm {{ .Email }}.
This code expires shortly. If you did not request this, you can ignore this email.
```

---

## Notes

- `GMAIL`, `APP_PASSWORD`, and `MAIL_FROM_NAME` are no longer used by the
  signup/reset flows (the nodemailer sender and DB-backed OTP modules are left
  in the repo but are not called).
- `SIGNUP_OTP_SECRET` still signs the short-lived reset handoff token, so keep
  it (or the service-role key fallback) configured.
- Supabase enforces its own resend rate limit; the UI surfaces its message.
- If the app reports "That code is invalid or expired", confirm the template
  includes `{{ .Token }}` and the provider's OTP length is 6.
