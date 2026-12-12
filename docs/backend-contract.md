# SPPS backend contract

All backend access in `public/index.html` goes through one object, `DATA`. Nothing else in the app imports a vendor
library or builds a request. To move off Supabase, rewrite the `DATA` block (search for "Data-access layer") so that it
keeps the same method names and return shapes. The tests in `tests/` replace `window.supabase` with a mock, so a new
adapter can be checked against the same suite by mocking its client the same way.

Return shapes follow `{ data, error }` unless noted. `error` is `null` on success and has a `.message` string otherwise.

## DATA.auth
| Method | Purpose |
|---|---|
| `onChange(cb)` | `cb(event, session)`; events include `PASSWORD_RECOVERY` and `USER_UPDATED`. `session.user` is `{ id, email, user_metadata }` or the session is null when signed out. |
| `session()` | `{ data: { session } }` for the stored session. |
| `signUp(email, password, meta, captchaToken?)` | Creates an account and emails a confirmation link that returns to the app. `meta` is stored as user metadata (legal acceptance). |
| `signIn(email, password, captchaToken?)` | Error message contains "confirm" when the email is not confirmed, "invalid" for wrong credentials, "captcha" when the human check failed. |
| `signOut()` | Ends the session. |
| `resendConfirmation(email, captchaToken?)` | Sends the confirmation link again. |
| `sendReset(email, captchaToken?)` | Sends a password-reset link. |
| `setPassword(password)` | Changes the sign-in password of the signed-in user. |
| `setMeta(data)` | Merges `data` into user metadata; returns `{ data: { user } }`. |

`captchaToken` is a single-use token from the human check (docs/human-check.md). It is optional: when the check is off the app passes nothing. Refreshing an existing session never needs one.

## DATA.vault (one encrypted envelope per user; the server never sees plaintext)
| Method | Purpose |
|---|---|
| `fetch()` | Resolves to `{ envelope, version, updated_at, updated_by_device }` or `null`. Rejects on network or server error. |
| `save(envelope, expectedVersion, device)` | Atomic compare-and-set. Resolves `{ data: newVersion }`; fails with a message containing `version_conflict` when `expectedVersion` is not the stored version. Keeps the previous version in history. |
| `history()` | Latest 20 `{ id, version, saved_at }`, newest first. |
| `version(id)` | `{ id's envelope, version, saved_at }` for one history row. |
| `wipe(userId)` | Deletes the envelope and its history; resolves `{ error }`. |

## DATA.legal
`record({ doc_version, accepted_at, device })` appends one acceptance row for the signed-in user.

## DATA.account
`remove()` deletes the account, the envelope and the history.

## Data model carried inside the envelope (schema 2)
The envelope payload is the encrypted JSON record. `schema` is its version; `migrate()` upgrades older records on
load and refuses newer ones. Every athlete, session, score, result, competition, tool, coach summary and disclosure has
`id`, `created` and `updated`. Every score has `mid`, the measure id shared by all scores of the same measure.

## DATA.reminders (optional: reminders when the app is closed)
Opt-in, per device. Needs a push service and a scheduler on the backend. The server holds reminder times and generic text only.

| Call | Purpose |
|---|---|
| `publicKey()` | The VAPID public key the browser subscribes with (`null` until the sender has run once). |
| `register(endpoint, p256dh, auth)` | Stores this browser's push subscription. An endpoint moves to the newest account that registers it. At most 10 devices per account. |
| `unregister(endpoint)` | Removes the subscription and its reminders. |
| `sync(endpoint, items)` | Replaces this device's unsent reminders. `items`: up to 300 of `{key, at (ms since epoch), grace (seconds), title (80), body (160), go: "home"\|"notifs"}`. Sent reminders are kept so none repeats; keys starting `test:` are left alone. |

A sender (here the `send-reminders` edge function, woken each minute by pg_cron only when something is due) claims due rows, sends a Web Push message with `{title, body, go, tag}`, and deletes a subscription the push service reports gone (404 or 410). Deleting the account deletes every row.
