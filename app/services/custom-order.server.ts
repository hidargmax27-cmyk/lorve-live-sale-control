type AdminClient = {
  graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response>;
};

export type CustomOrderInput = {
  customerLabel: string;
  itemName: string;
  price: number;
  paymentStage: "full" | "first" | "balance";
  sku?: string;
  imageUrl?: string;
  specifications: string;
};

type UserError = { field?: string[]; message: string };

function escapeHtml(value: string) {
  return value.replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character] || character);
}

function assertNoErrors(errors: UserError[] | undefined) {
  if (errors?.length) throw new Error(errors.map((error) => error.message).join("；"));
}

function stageLabel(stage: CustomOrderInput["paymentStage"]) {
  if (stage === "first") return " — First Payment";
  if (stage === "balance") return " — Final Payment";
  return "";
}

function buildDescription(input: CustomOrderInput) {
  const details = input.specifications
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `<li>${escapeHtml(line)}</li>`)
    .join("");

  return `<p><strong>This is a private custom-order link created for ${escapeHtml(input.customerLabel)}.</strong> Please confirm every detail with your LORVÈ jewelry specialist before payment.</p>
<h3>Custom specifications</h3>
<ul>${details}</ul>
<h3>Custom order process</h3>
<ol>
  <li>Confirm the specifications and complete payment through this exclusive link.</li>
  <li>We select the stone and prepare the CAD design for your approval when required.</li>
  <li>Your piece is handcrafted after approval. Typical production time is 7–15 business days.</li>
  <li>After final inspection, the order ships insured with tracking.</li>
</ol>
<p><strong>Custom orders are final sale.</strong> Production begins only after all specifications and payment terms are confirmed.</p>`;
}

export async function createCustomOrderProduct(admin: AdminClient, input: CustomOrderInput) {
  const itemName = input.itemName.replace(/^exclusive\s+link\s+for\s+/i, "").trim();
  const title = `${input.customerLabel}'s Exclusive Link for ${itemName}${stageLabel(input.paymentStage)}`;
  const media = input.imageUrl
    ? [{ mediaContentType: "IMAGE", originalSource: input.imageUrl, alt: title }]
    : [];
  const createResponse = await admin.graphql(
    `#graphql
      mutation CreateCustomOrder($product: ProductCreateInput!, $media: [CreateMediaInput!]) {
        productCreate(product: $product, media: $media) {
          product {
            id
            handle
            title
            variants(first: 1) { nodes { id } }
          }
          userErrors { field message }
        }
      }`,
    {
      variables: {
        product: {
          title,
          descriptionHtml: buildDescription(input),
          vendor: "LORVÈ",
          productType: "Custom Order",
          tags: ["custom-order", "exclusive-link", "high-jewelry"],
          status: "ACTIVE",
          templateSuffix: "custom-order",
        },
        media,
      },
    },
  );
  const createJson = await createResponse.json() as {
    data?: { productCreate?: { product?: { id: string; handle: string; title: string; variants: { nodes: { id: string }[] } }; userErrors: UserError[] } };
    errors?: { message: string }[];
  };
  if (createJson.errors?.length) throw new Error(createJson.errors.map((error) => error.message).join("；"));
  assertNoErrors(createJson.data?.productCreate?.userErrors);
  const product = createJson.data?.productCreate?.product;
  const variantId = product?.variants.nodes[0]?.id;
  if (!product || !variantId) throw new Error("Shopify 未返回新建定制商品。");

  const variantResponse = await admin.graphql(
    `#graphql
      mutation SetCustomOrderVariant($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $productId, variants: $variants) {
          productVariants { id price sku inventoryPolicy }
          userErrors { field message }
        }
      }`,
    {
      variables: {
        productId: product.id,
        variants: [{
          id: variantId,
          price: input.price.toFixed(2),
          inventoryItem: {
            sku: input.sku || `CUSTOM-${Date.now()}`,
          },
          inventoryPolicy: "CONTINUE",
        }],
      },
    },
  );
  const variantJson = await variantResponse.json() as {
    data?: { productVariantsBulkUpdate?: { userErrors: UserError[] } };
    errors?: { message: string }[];
  };
  if (variantJson.errors?.length) throw new Error(variantJson.errors.map((error) => error.message).join("；"));
  assertNoErrors(variantJson.data?.productVariantsBulkUpdate?.userErrors);

  const publicationsResponse = await admin.graphql(
    `#graphql
      query OnlineStorePublication {
        publications(first: 20) { nodes { id catalog { title } } }
      }`,
  );
  const publicationsJson = await publicationsResponse.json() as {
    data?: { publications?: { nodes: { id: string; catalog?: { title?: string } }[] } };
  };
  const publication = publicationsJson.data?.publications?.nodes.find((node) => {
    const title = node.catalog?.title?.toLowerCase() || "";
    return title.includes("online store") || title.includes("在线商店");
  });
  if (!publication) throw new Error("找不到 Shopify Online Store 销售渠道。");

  const publishResponse = await admin.graphql(
    `#graphql
      mutation PublishCustomOrder($id: ID!, $input: [PublicationInput!]!) {
        publishablePublish(id: $id, input: $input) {
          userErrors { field message }
        }
      }`,
    { variables: { id: product.id, input: [{ publicationId: publication.id }] } },
  );
  const publishJson = await publishResponse.json() as {
    data?: { publishablePublish?: { userErrors: UserError[] } };
    errors?: { message: string }[];
  };
  if (publishJson.errors?.length) throw new Error(publishJson.errors.map((error) => error.message).join("；"));
  assertNoErrors(publishJson.data?.publishablePublish?.userErrors);

  return product;
}
