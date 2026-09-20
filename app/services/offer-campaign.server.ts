import prisma from "../db.server";
import type { CatalogVariant } from "./catalog.server";

export const CAMPAIGN_TYPES = ["LIVE_VISITOR", "FIRST_ORDER", "MEMBER_DAY"] as const;
export type CampaignType = (typeof CAMPAIGN_TYPES)[number];

export async function syncOfferProductPool(shop: string, catalog: CatalogVariant[], allowedVariantIds: string[]) {
  const allowed = new Set(allowedVariantIds);
  const selected = catalog.filter((item) => allowed.has(item.variantId));
  await prisma.$transaction([
    prisma.offerProductPolicy.updateMany({ where: { shop }, data: { oneDollarEligible: false } }),
    ...selected.map((item) =>
      prisma.offerProductPolicy.upsert({
        where: { shop_shopifyVariantId: { shop, shopifyVariantId: item.variantId } },
        update: {
          shopifyProductId: item.productId, productHandle: item.productHandle, sku: item.sku,
          title: item.productTitle, variantTitle: item.variantTitle, imageUrl: item.imageUrl,
          price: item.price, inventory: item.inventory, oneDollarEligible: true,
        },
        create: {
          shop, shopifyProductId: item.productId, shopifyVariantId: item.variantId,
          productHandle: item.productHandle, sku: item.sku, title: item.productTitle,
          variantTitle: item.variantTitle, imageUrl: item.imageUrl, price: item.price,
          inventory: item.inventory, oneDollarEligible: true,
        },
      }),
    ),
  ]);
}

export async function saveOfferCampaign(input: {
  id?: string;
  shop: string;
  name: string;
  type: CampaignType;
  enabled: boolean;
  startsAt: Date;
  endsAt: Date;
  fixedPrice: number;
  maxFixedQuantity: number;
  discountPercent: number;
  customerTag?: string;
  variantIds: string[];
}) {
  if (!input.name.trim()) throw new Error("请填写活动名称。");
  if (!CAMPAIGN_TYPES.includes(input.type)) throw new Error("活动类型无效。");
  if (!(input.startsAt < input.endsAt)) throw new Error("结束时间必须晚于开始时间。");
  if (input.fixedPrice < 0.01) throw new Error("固定价格必须大于 0。");
  if (input.maxFixedQuantity < 1) throw new Error("$1 商品数量限制至少为 1。");
  if (input.discountPercent < 0 || input.discountPercent > 100) throw new Error("普通折扣比例必须在 0–100 之间。");
  if (input.type === "MEMBER_DAY" && !input.customerTag?.trim()) throw new Error("会员日活动必须填写顾客会员标签。");
  const policies = await prisma.offerProductPolicy.findMany({
    where: { shop: input.shop, shopifyVariantId: { in: [...new Set(input.variantIds)] }, oneDollarEligible: true },
  });
  if (policies.length !== new Set(input.variantIds).size) {
    throw new Error("活动中包含未进入 $1 Product Pool 的 SKU；请先在全局商品池中授权。");
  }
  if (policies.length === 0) throw new Error("请至少选择一个可参与 SKU。");

  const campaignId = input.id ?? crypto.randomUUID();
  const campaignData = {
    name: input.name.trim(), type: input.type, enabled: input.enabled,
    startsAt: input.startsAt, endsAt: input.endsAt, fixedPrice: input.fixedPrice,
    maxFixedQuantity: input.maxFixedQuantity, discountPercent: input.discountPercent,
    customerTag: input.type === "MEMBER_DAY" ? input.customerTag?.trim() : null,
  };
  const writeCampaign = input.id
      ? prisma.offerCampaign.update({
          where: { id: input.id, shop: input.shop },
          data: campaignData,
        })
      : prisma.offerCampaign.create({
          data: { id: campaignId, shop: input.shop, ...campaignData },
        });
  const [campaign] = await prisma.$transaction([
    writeCampaign,
    prisma.offerCampaignProduct.deleteMany({ where: { campaignId } }),
    prisma.offerCampaignProduct.createMany({
      data: policies.map((policy, position) => ({ campaignId, policyId: policy.id, position })),
    }),
  ]);
  return campaign;
}

export async function getActiveLiveVisitorCampaigns(shop: string, at = new Date()) {
  return prisma.offerCampaign.findMany({
    where: { shop, type: "LIVE_VISITOR", enabled: true, startsAt: { lte: at }, endsAt: { gt: at } },
    include: { products: { include: { policy: true }, orderBy: { position: "asc" } } },
    orderBy: { startsAt: "desc" },
  });
}

export async function getCurrentLiveVisitorCampaign(shop: string, preferredCampaignId?: string | null, at = new Date()) {
  const activeWhere = {
    shop,
    type: "LIVE_VISITOR" as const,
    enabled: true,
    startsAt: { lte: at },
    endsAt: { gt: at },
  };
  const include = { products: { include: { policy: true }, orderBy: { position: "asc" as const } } };
  if (preferredCampaignId) {
    const preferred = await prisma.offerCampaign.findFirst({
      where: { ...activeWhere, id: preferredCampaignId },
      include,
    });
    if (preferred) return preferred;
  }
  return prisma.offerCampaign.findFirst({
    where: activeWhere,
    include,
    orderBy: [{ startsAt: "desc" }, { createdAt: "desc" }],
  });
}
