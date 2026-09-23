import type { ActionFunctionArgs } from "react-router";
import { env } from "cloudflare:workers";
import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";
import { loadEligibleCatalog } from "../services/catalog.server";
import { publishLiveSession, rotateLiveSession } from "../services/live-sale.server";
import { createLiveSaleDiscount, updateLiveSaleDiscount } from "../services/discount.server";
import { syncOfferCampaignDiscount } from "../services/campaign-discount.server";
import { syncFirstOrderCampaignStorefront } from "../services/offer-campaign-storefront.server";
import { cleanupExpiredVisitorOffers } from "../services/visitor-offer.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const expected = env.CRON_SECRET;
  const authorization = request.headers.get("authorization");
  if (!expected || authorization !== `Bearer ${expected}`) return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const shop = env.SHOPIFY_SHOP_DOMAIN;
  if (!shop) return Response.json({ ok: false, error: "SHOPIFY_SHOP_DOMAIN is missing" }, { status: 500 });
  const { admin } = await unauthenticated.admin(shop);
  const now = new Date();
  const sessions = await prisma.liveSession.findMany({
    where: { shop, status: { in: ["LIVE", "SCHEDULED"] } },
    include: { host: true, products: { where: { active: true }, orderBy: { position: "asc" } } },
  });
  const events: Array<Record<string, unknown>> = [];
  const expiredOffers = await cleanupExpiredVisitorOffers(admin, shop);
  if (expiredOffers) events.push({ action: "visitor_offers_expired", count: expiredOffers });
  const campaigns = await prisma.offerCampaign.findMany({
    where: { shop, type: "FIRST_ORDER", enabled: true, endsAt: { gt: now } },
    select: { id: true },
  });
  for (const campaign of campaigns) {
    const discount = await syncOfferCampaignDiscount(admin, shop, campaign.id);
    events.push({ campaignId: campaign.id, action: "campaign_discount_synced", discountConfigured: discount.configured });
  }
  const storefrontCampaign = await syncFirstOrderCampaignStorefront(admin, shop);
  events.push({ action: "storefront_campaign_synced", ...storefrontCampaign });
  // Product catalog pagination is only needed for an active LIVE rotation. Keep
  // campaign synchronization independent so a catalog problem cannot suppress
  // FIRST_ORDER discount creation.
  const catalog = sessions.length ? await loadEligibleCatalog(admin) : [];
  for (const session of sessions) {
    if (session.endsAt <= now) {
      await prisma.liveSession.update({ where: { id: session.id }, data: { status: "ENDED" } });
      events.push({ sessionId: session.id, action: "ended" });
      continue;
    }
    if (session.startsAt > now) continue;
    const needsActivation = session.status === "SCHEDULED";
    const activeSession = needsActivation ? { ...session, status: "LIVE" } : session;
    if (needsActivation) {
      await prisma.liveSession.update({ where: { id: session.id }, data: { status: "LIVE" } });
    }

    // A newly-started or previously interrupted session must be recoverable without
    // requiring the merchant to republish it from the dashboard.
    if (needsActivation || !session.shopifyDiscountId) {
      await publishLiveSession(admin, activeSession);
      const discount = await createLiveSaleDiscount(admin, activeSession);
      if (discount.id) {
        await prisma.liveSession.update({ where: { id: session.id }, data: { shopifyDiscountId: discount.id } });
      }
      events.push({
        sessionId: session.id,
        action: needsActivation ? "activated" : "reconnected",
        discountConfigured: discount.configured,
      });
    }
    const dueAt = new Date((session.lastRotatedAt ?? session.startsAt).getTime() + session.rotationMinutes * 60_000);
    if (dueAt <= now) {
      const rotated = await rotateLiveSession(session.id, catalog);
      await publishLiveSession(admin, rotated);
      await updateLiveSaleDiscount(admin, rotated.shopifyDiscountId, rotated);
      events.push({ sessionId: session.id, action: "rotated", products: rotated.products.length });
    }
  }
  return Response.json({ ok: true, checkedAt: now.toISOString(), events });
};

export const loader = () => Response.json({ ok: false, error: "POST only" }, { status: 405 });
