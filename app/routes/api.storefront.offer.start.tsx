import type { ActionFunctionArgs } from "react-router";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { getOrCreateVisitorOffer, OfferServiceError } from "../services/visitor-offer.server";
import { getCurrentLiveVisitorCampaign } from "../services/offer-campaign.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const serverNow = new Date().toISOString();
  const context = await authenticate.public.appProxy(request);
  if (!context.admin || !context.session) return Response.json({ ok: false, errorCode: "STORE_SESSION_UNAVAILABLE", error: "Store session unavailable", serverNow }, { status: 503 });
  const body = await request.json().catch(() => ({})) as { deviceId?: string };
  if (!body.deviceId || body.deviceId.length < 16 || body.deviceId.length > 120) {
    return Response.json({ ok: false, errorCode: "INVALID_DEVICE_ID", error: "Invalid device identifier", serverNow }, { status: 400 });
  }
  const now = new Date();
  const session = await prisma.liveSession.findFirst({
    where: { shop: context.session.shop, status: { in: ["LIVE", "SCHEDULED"] }, startsAt: { lte: now }, endsAt: { gt: now } },
    include: { products: { where: { active: true }, orderBy: { position: "asc" } }, offerCampaign: true },
    orderBy: { createdAt: "desc" },
  });
  if (!session) return Response.json({ ok: false, errorCode: "NO_ACTIVE_LIVE_SALE", error: "No active LIVE SALE", serverNow }, { status: 404 });
  const campaign = await getCurrentLiveVisitorCampaign(context.session.shop, session.offerCampaignId, now);
  const campaignVariantIds = new Set(campaign?.products.map((item) => item.policy.shopifyVariantId) ?? []);
  const offerSession = {
    ...session,
    offerCampaign: campaign,
    tierOnePrice: campaign?.fixedPrice ?? session.tierOnePrice,
    discountPercent: campaign?.discountPercent ?? session.discountPercent,
    products: session.products.map((product) => ({
      ...product,
      offerEligible: campaignVariantIds.has(product.shopifyVariantId),
    })),
  };
  if (!campaign || !offerSession.products.some((product) => product.offerEligible)) {
    return Response.json({ ok: false, errorCode: "NO_ELIGIBLE_OFFERS", error: "No visitor offers in this session", serverNow }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  try {
  const offer = await getOrCreateVisitorOffer(context.admin, {
    shop: context.session.shop,
    session: offerSession,
    deviceId: body.deviceId,
    ip: request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For")?.split(",")[0].trim() || "",
    userAgent: request.headers.get("User-Agent") || "unknown",
  });
  return Response.json({
    ok: true,
    serverNow,
    sessionId: session.id,
    campaign: { id: campaign.id, name: campaign.name },
    eligibleVariantIds: offerSession.products.filter((product) => product.offerEligible).map((product) => product.shopifyVariantId),
    tierOne: { price: offerSession.tierOnePrice, code: offer.tierOneCode, endsAt: offer.tierOneEndsAt.toISOString() },
    tierTwo: { price: offerSession.tierTwoPrice, code: offer.tierTwoCode, endsAt: offer.tierTwoEndsAt.toISOString() },
  }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const serviceError = error instanceof OfferServiceError ? error : new OfferServiceError("OFFER_CREATE_FAILED");
    console.warn(JSON.stringify({ scope: "visitor_offer", event: "start_rejected", code: serviceError.code }));
    return Response.json({ ok: false, errorCode: serviceError.code, error: "Your offer is being prepared. Please retry.", serverNow }, {
      status: serviceError.status, headers: { "Cache-Control": "no-store", "Retry-After": String(serviceError.retryAfter) },
    });
  }
};

export const loader = () => Response.json({ ok: false, error: "POST only" }, { status: 405 });
