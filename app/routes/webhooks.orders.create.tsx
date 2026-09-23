/* eslint-disable @typescript-eslint/no-explicit-any */
import type { ActionFunctionArgs } from "react-router";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const order = payload as any;
  const codes = (order.discount_codes ?? []).map((item: any) => String(item.code ?? "")).filter(Boolean);
  if (!codes.length) return new Response();
  const offer = await prisma.visitorOffer.findFirst({
    where: { shop, OR: [{ tierOneCode: { in: codes } }, { tierTwoCode: { in: codes } }] },
  });
  if (!offer) return new Response();
  const matchedCode = codes.find((code: string) => code === offer.tierOneCode || code === offer.tierTwoCode) ?? "";
  const orderId = String(order.admin_graphql_api_id ?? order.id);
  await prisma.$transaction([
    prisma.orderAttribution.upsert({
      where: { shop_shopifyOrderId: { shop, shopifyOrderId: orderId } },
      create: {
        shop,
        shopifyOrderId: orderId,
        visitorOfferId: offer.id,
        liveSessionId: offer.liveSessionId,
        attributionType: "VISITOR_OFFER",
        discountCodeHash: await sha256(`${shop}|${matchedCode}`),
        orderCreatedAt: new Date(order.created_at ?? Date.now()),
      },
      update: { visitorOfferId: offer.id, attributionType: "VISITOR_OFFER" },
    }),
    prisma.visitorOffer.update({ where: { id: offer.id }, data: { status: "REDEEMED" } }),
  ]);
  console.info(JSON.stringify({ scope: "order_attribution", event: "recorded", shop, offerId: offer.id, orderId }));
  return new Response();
};
