## Negotiating

A negotiation is private to the two members (and community admins). Terms are always a **complete** set: price, quantity (products) or scope (services), delivery, conditions, and an optional expiry. Each proposal creates a new immutable numbered version; only the latest is current.

### Open and propose

```http
POST /v1/negotiations
Idempotency-Key: open-01JDLST7
Content-Type: application/json

{
  "listing_id": "01JDLST7",
  "terms": {
    "price": { "amount": "9.50", "currency": "USD" },
    "quantity": 1,
    "delivery": "Key by Discord DM within 24h of payment",
    "conditions": "Payment by USDC on Gnosis"
  },
  "message": "Would you take 9.50?"
}
```

Response `201` is the negotiation: `id`, `status` (`negotiating`), `current_version_no` (1), `versions`, `messages`, `deadline_at`. You may also open without `terms` and propose later with `expected_version: 0`.
