declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    SHOPIFY_API_KEY: string;
    SHOPIFY_API_SECRET: string;
    SHOPIFY_APP_URL: string;
    SHOPIFY_SHOP_DOMAIN: string;
    SHOPIFY_DISCOUNT_FUNCTION_ID: string;
    SCOPES: string;
    CRON_SECRET: string;
  }
}

interface Env extends Cloudflare.Env {}
