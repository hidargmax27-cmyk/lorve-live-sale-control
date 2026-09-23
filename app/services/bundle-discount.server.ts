/* eslint-disable @typescript-eslint/no-explicit-any */
type AdminClient = { graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response> };

const CODE = "LORVE-STACK-15";

async function findDiscount(admin: AdminClient) {
  const response = await admin.graphql(`#graphql
    query FindBuildStackDiscount {
      discountNodes(first: 100, query: "method:code") {
        nodes {
          id
          discount {
            ... on DiscountCodeApp { status codes(first: 10) { nodes { code } } }
            ... on DiscountCodeBxgy { status codes(first: 10) { nodes { code } } }
          }
        }
      }
    }
  `);
  const payload = await response.json() as any;
  return (payload.data?.discountNodes?.nodes ?? []).find((node: any) =>
    node.discount?.codes?.nodes?.some((item: any) => item.code === CODE) && node.discount?.status === "ACTIVE"
  );
}

export async function ensureBuildStackDiscount(admin: AdminClient) {
  if (await findDiscount(admin)) return CODE;
  const collectionResponse = await admin.graphql(`#graphql
    query BuildStackCollection { collectionByHandle(handle: "chains") { id } }
  `);
  const collectionPayload = await collectionResponse.json() as any;
  const collectionId = collectionPayload.data?.collectionByHandle?.id as string | undefined;
  if (!collectionId) throw new Error("Chains collection was not found");
  const startsAt = new Date();
  startsAt.setMinutes(startsAt.getMinutes() - 5);
  const response = await admin.graphql(`#graphql
    mutation CreateBuildStackDiscount($discount: DiscountCodeBxgyInput!) {
      discountCodeBxgyCreate(bxgyCodeDiscount: $discount) {
        codeDiscountNode { id }
        userErrors { code field message }
      }
    }
  `, { variables: { discount: {
    code: CODE,
    title: "LORVE BUILD YOUR STACK 15%",
    appliesOncePerCustomer: false,
    startsAt: startsAt.toISOString(),
    context: { all: "ALL" },
    customerBuys: {
      value: { quantity: "2" },
      items: { collections: { add: [collectionId] } },
      isOneTimePurchase: true,
      isSubscription: false,
    },
    customerGets: {
      value: { discountOnQuantity: { quantity: "1", effect: { percentage: 0.15 } } },
      items: { collections: { add: [collectionId] } },
    },
    usesPerOrderLimit: 1,
    combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: true },
  } } });
  const payload = await response.json() as any;
  const errors = payload.data?.discountCodeBxgyCreate?.userErrors ?? payload.errors ?? [];
  if (errors.length && !(await findDiscount(admin))) {
    throw new Error(errors.map((item: any) => item.message).join("; "));
  }
  return CODE;
}
