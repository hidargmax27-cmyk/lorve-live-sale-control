/* eslint-disable @typescript-eslint/no-explicit-any */
export type CatalogVariant = {
  productId: string;
  productHandle: string;
  productTitle: string;
  imageUrl: string | null;
  variantId: string;
  variantTitle: string;
  sku: string;
  price: number;
  inventory: number;
};

type AdminClient = {
  graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response>;
};

export async function loadEligibleCatalog(admin: AdminClient): Promise<CatalogVariant[]> {
  const variants: CatalogVariant[] = [];
  let cursor: string | null = null;
  let hasNextPage = true;
  while (hasNextPage) {
    const response = await admin.graphql(`#graphql
      query LiveSaleCatalog($cursor: String) {
        products(first: 100, after: $cursor, query: "status:active") {
          pageInfo { hasNextPage endCursor }
          nodes {
            id
            title
            handle
            featuredImage { url altText }
            variants(first: 100) {
              nodes { id title sku price inventoryQuantity }
            }
          }
        }
      }
    `, { variables: { cursor } });
    const payload = (await response.json()) as any;
    if (payload.errors?.length) throw new Error(payload.errors.map((e: any) => e.message).join("; "));
    for (const product of payload.data.products.nodes) {
      variants.push(...product.variants.nodes.map((variant: any) => ({
        productId: product.id,
        productHandle: product.handle,
        productTitle: product.title,
        imageUrl: product.featuredImage?.url ?? null,
        variantId: variant.id,
        variantTitle: variant.title,
        sku: variant.sku || "NO-SKU",
        price: Number(variant.price),
        inventory: variant.inventoryQuantity ?? 0,
      })));
    }
    hasNextPage = payload.data.products.pageInfo.hasNextPage;
    cursor = payload.data.products.pageInfo.endCursor;
  }
  return variants;
}
