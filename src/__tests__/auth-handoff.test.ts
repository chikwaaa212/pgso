import { test } from "node:test";
import assert from "node:assert/strict";

import {
  issueResetHandoffToken,
  resolveResetHandoffToken,
} from "@/lib/otp";
import { authErrorMessage } from "@/lib/auth-error";

// HMAC helpers are lazy, so a test-only secret is enough (no .env needed).
process.env.SIGNUP_OTP_SECRET ||= "auth-handoff-test-secret";

test("reset handoff token round-trips the user id", () => {
  const token = issueResetHandoffToken("11111111-1111-1111-1111-111111111111");
  assert.equal(
    resolveResetHandoffToken(token),
    "11111111-1111-1111-1111-111111111111"
  );
});

test("tampered handoff tokens are rejected", () => {
  const token = issueResetHandoffToken("user-1");
  const [payload] = token.split(".");
  assert.equal(resolveResetHandoffToken(`${payload}.deadbeef`), null);
  assert.equal(resolveResetHandoffToken("not-a-token"), null);
  assert.equal(resolveResetHandoffToken(""), null);
});

test("expired handoff tokens are rejected", () => {
  const token = issueResetHandoffToken("user-2", -1);
  assert.equal(resolveResetHandoffToken(token), null);
});

test("auth errors are mapped to user-facing copy", () => {
  assert.match(
    authErrorMessage({ message: "Token has expired or is invalid" }),
    /invalid or expired/i
  );
  assert.match(
    authErrorMessage({ message: "email rate limit exceeded", status: 429 }),
    /too many attempts/i
  );
  assert.equal(
    authErrorMessage({ message: "Email not confirmed" }),
    "Please confirm your email address first."
  );
});
