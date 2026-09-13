class LorveLiveSale extends HTMLElement {
  connectedCallback() {
    this.endsAt = new Date(this.dataset.endsAt).getTime();
    this.applyProductConfiguration();
    this.tick();
    this.timer = window.setInterval(() => this.tick(), 1000);
  }
  disconnectedCallback() { window.clearInterval(this.timer); }
  applyProductConfiguration() {
    const node = this.querySelector('[data-live-config]');
    if (!node) return;
    let config = node.textContent || '[]';
    try {
      config = JSON.parse(config);
      if (typeof config === 'string') config = JSON.parse(config);
    } catch (_) { return; }
    const money = new Intl.NumberFormat(document.documentElement.lang || 'en-US', { style: 'currency', currency: window.Shopify?.currency?.active || 'USD' });
    config.forEach((item) => {
      const productId = String(item.productId).split('/').pop();
      const variantId = String(item.variantId).split('/').pop();
      const card = this.querySelector(`[data-product-id="${productId}"]`);
      if (!card) return;
      const original = card.querySelector('[data-original-price]');
      const sale = card.querySelector('[data-sale-price]');
      const discountBadge = card.querySelector('[data-discount-badge]');
      const sku = card.querySelector('[data-sku]');
      const input = card.querySelector('[data-variant-input]');
      if (original) original.textContent = money.format(item.originalPrice);
      if (sale) sale.textContent = money.format(item.salePrice);
      const originalPrice = Number(item.originalPrice);
      const salePrice = Number(item.salePrice);
      if (discountBadge && originalPrice > salePrice && originalPrice > 0) {
        discountBadge.textContent = `${Math.round((1 - salePrice / originalPrice) * 100)}% OFF`;
        discountBadge.hidden = false;
      }
      if (sku) sku.textContent = item.sku;
      if (input) input.value = variantId;
    });
  }
  tick() {
    const left = Math.max(0, this.endsAt - Date.now());
    const hours = Math.floor(left / 3600000);
    const minutes = Math.floor(left % 3600000 / 60000);
    const seconds = Math.floor(left % 60000 / 1000);
    this.querySelector('[data-hours]').textContent = String(hours).padStart(2, '0');
    this.querySelector('[data-minutes]').textContent = String(minutes).padStart(2, '0');
    this.querySelector('[data-seconds]').textContent = String(seconds).padStart(2, '0');
    if (left === 0) { window.clearInterval(this.timer); this.hidden = true; }
  }
}
if (!customElements.get('live-sale-timer')) customElements.define('live-sale-timer', LorveLiveSale);

