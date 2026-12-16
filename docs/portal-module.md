# Admitting members through a portal

A community that already has a members' portal can let people enter the matchmaker from it, with no second sign-up. The portal signs a short-lived token and redirects the browser to the matchmaker. The portal is optional: without `PORTAL_ISSUER`, members join with invite codes, no page mentions a portal, and the launch address answers 404.

## Settings

| Variable                          | Meaning                                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------ |
| `PORTAL_ISSUER`                   | The portal's address, exactly as it appears in the token's `iss`. Setting it turns the portal on |
| `PORTAL_NAME`                     | The name on the pages, as in "Open Acme Hub"; default `Portal`                                   |
| `PORTAL_URL`                      | Where members start a launch; default `PORTAL_ISSUER`                                            |
| `PORTAL_MODULE_SLUG`              | The audience of the token; default `matchmaker-network`                                          |
| `MATCHMAKER_MODULE_LAUNCH_SECRET` | The shared secret, 32 or more characters                                                         |
| `ADMIN_PORTAL_SUBJECTS`           | Portal subjects that become admins at their first launch, for example `user:1`                   |

## The launch

1. The portal checks that the person may use the matchmaker. The matchmaker performs no role check of its own, so this gate belongs to the portal.
2. The portal signs a JWT with HS256 and the shared secret, and redirects to `{PUBLIC_ORIGIN}{BASE_PATH}/portal/callback?token=<token>`.
3. The matchmaker verifies the token and signs the person in. On a first visit they choose a handle.

## The token

| Claim              | Value                                                                      |
| ------------------ | -------------------------------------------------------------------------- |
| `iss`              | the portal's origin, equal to `PORTAL_ISSUER`                              |
| `aud`              | the module slug, equal to `PORTAL_MODULE_SLUG`                             |
| `moduleSlug`       | the same slug                                                              |
| `typ`              | `portal_module_launch`                                                     |
| `sub`              | `user:<id>`, the person's stable id in the portal                          |
| `jti`              | a unique id; a token works once                                            |
| `iat`, `exp`       | a lifetime of 120 seconds is recommended; more than 600 seconds is refused |
| `handle`, optional | prefills the handle chooser; the person can change it                      |
| `name`, optional   | a display name, stored with the portal identity                            |

Other claims are ignored. The secret is `MATCHMAKER_MODULE_LAUNCH_SECRET`, the same value on both sides.

If the browser is already signed in as someone else, the matchmaker asks before it attaches the portal account.

## Framing

Guest pages may be framed by the origin in `PORTAL_ISSUER` only, or by no other site without a portal. Signed-in pages refuse framing.

## Trying it locally

```bash
pnpm --filter @mm/service portal:dev-token --sub user:1 --name "Test User" --handle testuser
```

Set `PORTAL_ISSUER` in `.env` first. This prints a launch link signed with the development secret. It is valid for 120 seconds and works once. The command refuses to run in production.
