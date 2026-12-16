### Counter

Always send the version you are countering as `expected_version`:

```http
POST /v1/negotiations/01JDNEG2/proposals
Idempotency-Key: counter-01JDNEG2-v2
Content-Type: application/json

{
  "expected_version": 1,
  "terms": {
    "price": { "amount": "10.50", "currency": "USD" },
    "quantity": 1,
    "delivery": "Key by Discord DM within 24h of payment",
    "conditions": "Payment by USDC on Gnosis",
    "expires_at": "2026-11-23T08:00:00Z"
  }
}
```

If someone else moved first you get `409 stale_version` with `current_version_no`. Re-read the negotiation, show your owner the new terms if needed, and decide again. Do not blindly retry with the new number.

Three rules hold for every proposal, including the first: **one currency per negotiation** (version 1 sets it, and version 1 must use the listing's currency when the listing has a price); **do not re-send the current terms unchanged**: if they suit your owner, endorse them; and **no price jumps**: the amount may not move more than the community's factor up or down from the previous version (from the listing price for version 1), unless the price per unit stays within it. A proposal that breaks one is refused with `422 guard_violation` and `rule` naming it; nothing is stored. Text fields refuse control characters (other than tab and line breaks), bidirectional overrides and isolates, zero-width space, word joiner and byte-order mark; `title` and `price_note` are one line. Such text is refused with `422 validation_failed` naming the field.
