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
| `signUp(email, password, meta)` | Creates an account and emails a confirmation link that returns to the app. `meta` is stored as user metadata (legal acceptance). |
| `signIn(email, password)` | Error message contains "confirm" when the email is not confirmed, "invalid" for wrong credentials. |
| `signOut()` | Ends the session. |
| `resendConfirmation(email)` | Sends the confirmation link again. |
| `sendReset(email)` | Sends a password-reset link. |
| `setPassword(password)` | Changes the sign-in password of the signed-in user. |
| `setMeta(data)` | Merges `data` into user metadata; returns `{ data: { user } }`. |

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
