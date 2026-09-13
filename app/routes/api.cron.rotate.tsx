import type { ActionFunctionArgs } from "react-router";
import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";
import { loadEligibleCatalog } from "../services/catalog.server";
import { publishLiveSession, rotateLiveSession } from "../services/live-sale.server";
import { updateLiveSaleDiscount } from "../services/discount.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const expected = process.env.CRON_SECRET;
  const authorization = request.headers.get("authorization");
  if (!expected || authorization !== `Bearer ${expected}`) return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const shop = process.env.SHOPIFY_SHOP_DOMAIN;
  if (!shop) return Response.json({ ok: false, error: "SHOPIFY_SHOP_DOMAIN is missing" }, { status: 500 });
  const { admin } = await unauthenticated.admin(shop);
  const catalog = await loadEligibleCatalog(admin);
  const now = new Date();
  const sessions = await prisma.liveSession.findMany({ where: { shop, status: { in: ["LIVE", "SCHEDULED"] } } });
  const events: Array<Record<string, unknown>> = [];
  for (const session of sessions) {
    if (session.endsAt <= now) {
      await prisma.liveSession.update({ where: { id: session.id }, data: { status: "ENDED" } });
      events.push({ sessionId: session.id, action: "ended" });
      continue;
    }
    if (session.startsAt > now) continue;
    if (session.status === "SCHEDULED") await prisma.liveSession.update({ where: { id: session.id }, data: { status: "LIVE" } });
    const dueAt = new Date((session.lastRotatedAt ?? session.startsAt).getTime() + session.rotationMinutes * 60_000);
    if (dueAt <= now) {
      const rotated = await rotateLiveSession(session.id, catalog);
      await publishLiveSession(admin, rotated);
      await updateLiveSaleDiscount(admin, session.shopifyDiscountId, rotated);
      events.push({ sessionId: session.id, action: "rotated", products: rotated.products.length });
    }
  }
  return Response.json({ ok: true, checkedAt: now.toISOString(), events });
};

export const loader = () => Response.json({ ok: false, error: "POST only" }, { status: 405 });
