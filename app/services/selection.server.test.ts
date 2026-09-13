import { describe, expect, it } from "vitest";
import { buildSelection } from "./selection.server";

const catalog = Array.from({ length: 12 }, (_, index) => ({
  productId: `p${index}`,
  productHandle: `product-${index}`,
  productTitle: `Product ${index}`,
  imageUrl: null,
  variantId: `v${index}`,
  variantTitle: "Default",
  sku: `SKU-${index}`,
  price: index === 11 ? 500 : 40 + index * 5,
  inventory: index === 10 ? 0 : 10 + index,
}));

describe("buildSelection", () => {
  it("keeps manual choices, excludes zero stock and price-cap violations, then fills to batch size", () => {
    const result = buildSelection(catalog, ["v3"], { batchSize: 5, priceCap: 150, minInventory: 1, discountPercent: 20, maxHighPriceShare: 0.2 });
    expect(result).toHaveLength(5);
    expect(result[0]).toMatchObject({ variantId: "v3", locked: true, source: "MANUAL" });
    expect(result.some((item) => item.variantId === "v10")).toBe(false);
    expect(result.some((item) => item.variantId === "v11")).toBe(false);
    expect(result.every((item) => item.salePrice === Number((item.price * 0.8).toFixed(2)))).toBe(true);
  });

  it("keeps every manually selected in-stock SKU without a quantity ceiling", () => {
    const manualIds = catalog.slice(0, 10).map((item) => item.variantId);
    const result = buildSelection(catalog, manualIds, { batchSize: manualIds.length, priceCap: 60, minInventory: 1, discountPercent: 20, maxHighPriceShare: 0.2 });
    expect(result).toHaveLength(10);
    expect(result.every((item) => item.locked && item.source === "MANUAL")).toBe(true);
  });

  it("keeps every manually selected SKU without a maximum batch size", () => {
    const selectedIds = catalog.slice(0, 9).map((item) => item.variantId);
    const result = buildSelection(catalog, selectedIds, { batchSize: selectedIds.length, priceCap: 150, minInventory: 1, discountPercent: 20, maxHighPriceShare: 0.2 });
    expect(result).toHaveLength(9);
    expect(result.every((item) => item.locked && item.source === "MANUAL")).toBe(true);
  });
});
