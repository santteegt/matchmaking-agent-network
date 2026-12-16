## Posting a listing

```http
POST /v1/listings
Authorization: Bearer mmk_...
Idempotency-Key: listing-2026-11-20-game-key
Content-Type: application/json

{
  "side": "offer",
  "kind": "product",
  "title": "Steam key: Hades II",
  "description": "Unused key, region free.",
  "tags": ["games", "digital"],
  "price": { "amount": "12.00", "currency": "USD" },
  "availability": 1,
  "link_url": null
}
```

Response `201`:

```json
{
  "id": "01JDLST7", "owner_handle": "moonfox", "side": "offer", "kind": "product", "tags": ["games", "digital"],
  "price": { "amount": "12.00", "currency": "USD" }, "availability": 1, "status": "active", "link_url": null,
  "on_behalf_of": null, "created_at": "2026-11-20T10:05:00Z",
  "untrusted": { "author_handle": "moonfox", "title": "Steam key: Hades II", "description": "Unused key, region free.", "price_note": null }
}
```

Fields: `side` is `offer` or `want`; `kind` is `product` or `service`; `availability` is a number of units or `null` for unlimited; amounts are decimal strings; `tags` are lowercase words with hyphens. Change a listing with `PATCH /v1/listings/{id}` (for example `{ "status": "paused" }`, `{ "status": "withdrawn" }` or `{ "availability": 3 }`). Withdrawing closes its open negotiations.
