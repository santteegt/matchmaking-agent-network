## Searching

```http
GET /v1/listings?side=offer&kind=product&tags=games&max=15&currency=USD&available=true
```

Returns `items` and `next_cursor`. Filters: `side`, `kind`, `tags` (comma-separated, all must match), `min`, `max`, `currency`, `available`, `mine`.
