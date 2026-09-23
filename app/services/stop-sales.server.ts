/* eslint-disable @typescript-eslint/no-explicit-any */
import prisma from "../db.server";
import { publishLiveSession } from "./live-sale.server";
import { syncFirstOrderCampaignStorefront } from "./offer-campaign-storefront.server";

type AdminClient = { graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response> };

async function deactivateAutomatic(admin: AdminClient, id: string) {
  const response = await admin.graphql(`#graphql
    mutation StopAutomaticDiscount($id: ID!) {
      discountAutomaticDeactivate(id: $id) {
        userErrors { field message code }
      }
    }
  `, { variables: { id } });
  const payload = await response.json() as any;
  const errors = payload.data?.discountAutomaticDeactivate?.userErrors ?? payload.errors ?? [];
  const unexpected = errors.filter((item: any) => !/inactive|expired|not found/i.test(item.message));
  if (unexpected.length) throw new Error(unexpected.map((item: any) => item.message).join("; "));
}

async function deactivateCode(admin: AdminClient, id: string) {
  const response = await admin.graphql(`#graphql
    mutation StopCodeDiscount($id: ID!) {
      discountCodeDeactivate(id: $id) {
        userErrors { field message code }
      }
    }
  `, { variables: { id } });
  const payload = await response.json() as any;
  const errors = payload.data?.discountCodeDeactivate?.userErrors ?? payload.errors ?? [];
  const unexpected = errors.filter((item: any) => !/inactive|expired|not found/i.test(item.message));
  if (unexpected.length) throw new Error(unexpected.map((item: any) => item.message).join("; "));
}

async function campaignAutomaticIds(admin: AdminClient, campaignIds: string[]): Promise<string[]> {
  if (!campaignIds.length) return [] as string[];
  const response = await admin.graphql(`#graphql
    query ActiveLorveCampaignDiscounts($query: String!) {
      discountNodes(first: 100, query: $query) {
        nodes {
          id
          discount { ... on DiscountAutomaticApp { title status } }
        }
      }
    }
  `, { variables: { query: "title:'LORVE $1'" } });
  const payload = await response.json() as any;
  const nodes: any[] = payload.data?.discountNodes?.nodes ?? [];
  return nodes
    .filter((node: any) => campaignIds.some((id) => node.discount?.title?.endsWith(` ${id}`)))
    .map((node: any) => node.id as string);
}

export async function stopAllLiveSales(admin: AdminClient, shop: string) {
  const sessions = await prisma.liveSession.findMany({
    where: { shop, status: { in: ["LIVE", "SCHEDULED", "PAUSED"] } },
    include: { visitorOffers: true },
  });
  const campaigns = await prisma.offerCampaign.findMany({ where: { shop, enabled: true }, select: { id: true } });
  const automaticIds = new Set(sessions.map((item) => item.shopifyDiscountId).filter(Boolean) as string[]);
  (await campaignAutomaticIds(admin, campaigns.map((item) => item.id))).forEach((id) => automaticIds.add(id));
  const codeIds = new Set(sessions.flatMap((item) => item.visitorOffers.flatMap((offer) => [offer.tierOneDiscountId, offer.tierTwoDiscountId]).filter(Boolean)));

  for (const id of automaticIds) await deactivateAutomatic(admin, id);
  for (const id of codeIds) await deactivateCode(admin, id);

  await prisma.$transaction([
    prisma.liveSession.updateMany({ where: { shop, status: { in: ["LIVE", "SCHEDULED", "PAUSED"] } }, data: { status: "ENDED", endsAt: new Date() } }),
    prisma.liveProduct.updateMany({ where: { session: { shop }, active: true }, data: { active: false } }),
    prisma.offerCampaign.updateMany({ where: { shop, enabled: true }, data: { enabled: false } }),
  ]);

  const now = new Date();
  await publishLiveSession(admin, {
    title: "LIVE SALE",
    status: "ENDED",
    startsAt: now,
    endsAt: now,
    rotationMinutes: 60,
    tierOnePrice: 1,
    tierOneSeconds: 60,
    tierTwoPrice: 2,
    tierTwoSeconds: 300,
    host: { name: "" },
    products: [],
  });
  await syncFirstOrderCampaignStorefront(admin, shop);

  return { sessions: sessions.length, campaigns: campaigns.length, automaticDiscounts: automaticIds.size, codeDiscounts: codeIds.size };
}
