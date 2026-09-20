# Production baseline — 2026-09-20

This file freezes the deployed LORVE LIVE SALE production baseline before the
cart-wide fixed-price and mixed-cart discount changes.

## Git

- Branch: `main-cli`
- Tag: `production-baseline-2026-09-20`
- The tag points at the commit containing this record and the previously
  deployed visitor-offer implementation.

## Shopify

- Store permanent domain: `rsev4y-ig.myshopify.com`
- App: `LORVE LIVE SALE CONTROL`
- Last verified deployed app version: `visitor-offers-20260916`
- Last verified deployed app version ID: `1130430267393`
- Discount Function handle: `live-sale-discount`
- Discount Function UID: `1a9c8251-71b8-545c-11f4-e7665795909f197f84e4`
- Function API version: `2026-07`
- Live theme: `Ritual`
- Live theme ID: `153056379041`
- Theme role rechecked with Shopify CLI on 2026-09-20: `live`
- No theme files are changed or published by the baseline or Function work.

`shopify app versions list` could not refresh in the non-interactive CLI on
2026-09-20 because the cached app credential required reauthentication. The
app version above is therefore taken from the verified 2026-09-16 production
release record. App configuration validation still returned `valid: true`.

## Cloudflare

- Worker: `lorve-live-sale-control`
- Current Worker version: `54e3772e-d47a-4cd2-a8dd-037d115654cf`
- Worker version created: `2026-09-16T05:23:43.762Z`
- D1 database: `lorve-live-sale-control-db`
- D1 database ID: `3d1182af-dde5-4ab5-88cf-b6188baa949d`
- Latest applied migration: `0002_visitor_offer.sql`
- Remote migration status rechecked on 2026-09-20: no migrations to apply
- Cron schedule: every five minutes (`*/5 * * * *`)

## Baseline verification

- `npm run typecheck`: passed
- `npm test -- --run`: 3 tests passed
- `npm run build`: passed
- `shopify app config validate --json`: `valid: true`
- `shopify app function build --path extensions/live-sale-discount`: passed

## Rollback references

- Git rollback: checkout tag `production-baseline-2026-09-20`
- Worker rollback: version `54e3772e-d47a-4cd2-a8dd-037d115654cf`
- Theme rollback: live theme `153056379041`; the Function change does not
  modify the theme
- D1 rollback: this baseline adds no migration and remote D1 is already current

