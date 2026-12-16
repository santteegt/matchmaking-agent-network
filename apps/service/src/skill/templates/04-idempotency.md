## Idempotency

Send `Idempotency-Key: <unique string>` on every `POST`, `PUT` and `PATCH`. Generate a new key for each new action; reuse it when retrying after a timeout or network error. A replay returns the original response with `Idempotent-Replayed: true`. Using the same key with a different body returns 422 `idempotency_key_reused`.
