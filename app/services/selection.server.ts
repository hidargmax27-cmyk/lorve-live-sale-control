import type { CatalogVariant } from "./catalog.server";

export type SelectionPolicy = {
  batchSize: number;
  priceCap: number;
  minInventory: number;
  discountPercent: number;
  maxHighPriceShare: number;
};

export type SelectedVariant = CatalogVariant & {
  source: "MANUAL" | "RECOMMENDED" | "AUTO_FILL";
  locked: boolean;
  score: number;
  reason: string;
  salePrice: number;
};

function scoreVariant(item: CatalogVariant, policy: SelectionPolicy) {
  const inventoryScore = Math.min(item.inventory / 50, 1) * 45;
  const priceScore = Math.max(0, 1 - item.price / Math.max(policy.priceCap, 1)) * 35;
  const skuScore = item.sku === "NO-SKU" ? 0 : 10;
  const rangeScore = item.price <= policy.priceCap * 0.65 ? 10 : 4;
  return Math.round((inventoryScore + priceScore + skuScore + rangeScore) * 100) / 100;
}

export function buildSelection(
  catalog: CatalogVariant[],
  manualVariantIds: string[],
  policy: SelectionPolicy,
  rotationSeed = 0,
): SelectedVariant[] {
  const manualSet = new Set(manualVariantIds);
  const productMap = new Map<string, CatalogVariant>();
  for (const item of [...catalog.filter((entry) => manualSet.has(entry.variantId)), ...catalog]) {
    const uniqueKey = item.sku === "NO-SKU" ? item.variantId : item.sku;
    if (!productMap.has(uniqueKey)) productMap.set(uniqueKey, item);
  }
  const deduped = [...productMap.values()];
  const eligible = deduped.filter(
    (item) => item.inventory >= policy.minInventory && item.price <= policy.priceCap,
  );
  const manual = deduped
    .filter((item) => item.inventory >= policy.minInventory)
    .filter((item) => manualSet.has(item.variantId))
    .map((item) => ({
      ...item,
      source: "MANUAL" as const,
      locked: true,
      score: 100,
      reason: "主播/运营人工锁定",
      salePrice: Number((item.price * (1 - policy.discountPercent / 100)).toFixed(2)),
    }));

  const remaining = policy.batchSize - manual.length;
  if (remaining <= 0) return manual;

  const highThreshold = policy.priceCap * 0.75;
  const maxHigh = Math.max(1, Math.floor(policy.batchSize * policy.maxHighPriceShare));
  let highUsed = manual.filter((item) => item.price > highThreshold).length;
  const ranked = eligible
    .filter((item) => !manualSet.has(item.variantId))
    .map((item) => ({ item, score: scoreVariant(item, policy) }))
    .sort((a, b) => b.score - a.score || b.item.inventory - a.item.inventory);
  const poolSize = Math.min(ranked.length, Math.max(remaining * 3, remaining));
  const topPool = ranked.slice(0, poolSize);
  const start = poolSize ? (rotationSeed * remaining) % poolSize : 0;
  const ordered = [...topPool.slice(start), ...topPool.slice(0, start), ...ranked.slice(poolSize)];

  const added: SelectedVariant[] = [];
  for (const { item, score } of ordered) {
    if (added.length >= remaining) break;
    const isHigh = item.price > highThreshold;
    if (isHigh && highUsed >= maxHigh) continue;
    if (isHigh) highUsed += 1;
    added.push({
      ...item,
      source: "RECOMMENDED",
      locked: false,
      score,
      reason: `库存 ${item.inventory} · 价格在上限内 · 规则评分 ${score}`,
      salePrice: Number((item.price * (1 - policy.discountPercent / 100)).toFixed(2)),
    });
  }
  return [...manual, ...added];
}
