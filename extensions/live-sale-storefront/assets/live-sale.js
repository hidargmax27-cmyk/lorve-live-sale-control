class LorveLiveSale extends HTMLElement {
  connectedCallback() {
    this.endsAt = new Date(this.dataset.endsAt).getTime();
    this.applyProductConfiguration();
    this.startVisitorOffer();
    this.tick();
    this.timer = window.setInterval(() => this.tick(), 1000);
  }
  disconnectedCallback() {
    window.clearInterval(this.timer);
    window.clearInterval(this.offerTimer);
  }
  async startVisitorOffer() {
    let deviceId = localStorage.getItem('lorve-offer-device');
    if (!deviceId) {
      deviceId = crypto.randomUUID();
      localStorage.setItem('lorve-offer-device', deviceId);
    }
    try {
      let response;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        response = await fetch('/apps/lorve-offer/start', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deviceId }),
        });
        const payload = await response.json();
        if (response.ok) { this.offer = payload; break; }
        if (!['OFFER_PENDING', 'OFFER_CREATE_FAILED'].includes(payload.errorCode) || attempt === 2) return;
        await new Promise((resolve) => window.setTimeout(resolve, Number(response.headers.get('Retry-After') || 1) * 1000));
      }
      if (!this.offer.ok) return;
      this.offerClockOffset = new Date(this.offer.serverNow).getTime() - Date.now();
      const eligible = new Set(this.offer.eligibleVariantIds.map((id) => String(id).split('/').pop()));
      this.querySelectorAll('[data-variant-input]').forEach((input) => {
        const card = input.closest('.lorve-live__card');
        if (eligible.has(String(input.value))) card.dataset.offerEligible = 'true';
      });
      this.querySelector('[data-personal-offer]').hidden = false;
      this.tickPersonalOffer();
      this.offerTimer = window.setInterval(() => this.tickPersonalOffer(), 1000);
      this.querySelectorAll('form').forEach((form) => form.addEventListener('submit', (event) => this.submitOffer(event)));
    } catch (error) {
      console.warn('LORVE visitor offer could not be started.', error);
    }
  }
  currentOfferTier() {
    if (!this.offer) return null;
    const now = Date.now() + (this.offerClockOffset || 0);
    if (now < new Date(this.offer.tierOne.endsAt).getTime()) return { ...this.offer.tierOne, number: 1 };
    if (now < new Date(this.offer.tierTwo.endsAt).getTime()) return { ...this.offer.tierTwo, number: 2 };
    return null;
  }
  tickPersonalOffer() {
    const tier = this.currentOfferTier();
    const panel = this.querySelector('[data-personal-offer]');
    if (!tier) {
      window.clearInterval(this.offerTimer);
      panel.hidden = true;
      this.querySelectorAll('[data-offer-eligible="true"]').forEach((card) => {
        const price = card.querySelector('[data-sale-price]');
        if (price && card.dataset.sessionSalePrice) price.textContent = card.dataset.sessionSalePrice;
      });
      return;
    }
    const left = Math.max(0, new Date(tier.endsAt).getTime() - (Date.now() + (this.offerClockOffset || 0)));
    const minutes = Math.floor(left / 60000);
    const seconds = Math.floor(left % 60000 / 1000);
    panel.querySelector('[data-offer-label]').textContent = tier.number === 1 ? `YOUR $${Number(tier.price).toFixed(2)} LIVE OFFER` : `PRICE STEP 2 · $${Number(tier.price).toFixed(2)}`;
    panel.querySelector('[data-offer-timer]').textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    panel.querySelector('[data-offer-next]').textContent = tier.number === 1 ? `Then $${Number(this.offer.tierTwo.price).toFixed(2)}` : 'Offer closes when the timer ends';
    this.querySelectorAll('[data-offer-eligible="true"] [data-sale-price]').forEach((price) => { price.textContent = `$${Number(tier.price).toFixed(2)}`; });
  }
  async submitOffer(event) {
    const card = event.currentTarget.closest('.lorve-live__card');
    const tier = this.currentOfferTier();
    if (!tier || card?.dataset.offerEligible !== 'true') return;
    event.preventDefault();
    const root = window.Shopify?.routes?.root || '/';
    const response = await fetch(root + 'cart/add.js', { method: 'POST', body: new FormData(event.currentTarget) });
    if (!response.ok) return;
    window.location.assign(`/discount/${encodeURIComponent(tier.code)}?redirect=/cart`);
  }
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
      if (sale) {
        sale.textContent = money.format(item.salePrice);
        card.dataset.sessionSalePrice = money.format(item.salePrice);
      }
      const originalPrice = Number(item.originalPrice);
      const salePrice = Number(item.salePrice);
      if (discountBadge && originalPrice > salePrice && originalPrice > 0) {
        discountBadge.textContent = `${Math.round((1 - salePrice / originalPrice) * 100)}% OFF`;
        discountBadge.hidden = false;
      }
      if (sku) sku.textContent = item.sku;
      if (input) input.value = variantId;
      if (item.offerEligible) card.dataset.offerEligible = 'true';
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
