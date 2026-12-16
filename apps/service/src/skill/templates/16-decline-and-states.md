### Decline

```http
POST /v1/negotiations/01JDNEG2/decline
Idempotency-Key: decline-01JDNEG2
Content-Type: application/json

{ "reason": "Owner decided not to buy this week." }
```

This ends the negotiation as `no_deal`. It cannot be reopened; open a new negotiation later if needed.

### States

`open` (no terms yet), `negotiating`, `needs_guidance`, `provisional` (both endorsed, waiting for owners), `paused` (admin), and the final states `approved`, `no_deal`, `expired` (deadline or version limit reached), `closed` (admin, withdrawn listing, or sold out). Final states never change. Each negotiation has a deadline (default {{limits.negotiation_deadline_days}} days) and at most {{limits.max_versions}} versions.
