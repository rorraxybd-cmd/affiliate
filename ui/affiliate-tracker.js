(function () {
  const STORAGE_KEY = "rorraxy_aff_ref";
  const MIN_FLOORS = { retail: 3, wholesale: 1, business: 0, courses: 0, other: 0 };

  function captureRefFromUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      const ref = (params.get("ref") || "").trim();
      if (ref && ref !== "rorraxy-store") {
        localStorage.setItem(STORAGE_KEY, ref);
        document.cookie = `${STORAGE_KEY}=${encodeURIComponent(ref)}; path=/; max-age=${60 * 60 * 24 * 30}; SameSite=Lax`;
      }
    } catch (_) {}
  }

  function getAffiliateRef() {
    try {
      const ls = (localStorage.getItem(STORAGE_KEY) || "").trim();
      if (ls) return ls;
      const match = document.cookie.match(new RegExp(`(?:^|; )${STORAGE_KEY}=([^;]*)`));
      return match ? decodeURIComponent(match[1]) : "";
    } catch (_) {
      return "";
    }
  }

  async function recordOrderCommission(payload) {
    const affiliateId = (payload.affiliate_id || getAffiliateRef() || "").trim().toLowerCase();
    if (!affiliateId || affiliateId === "rorraxy-store") return { skipped: true };

    const platform = String(payload.platform || "other").toLowerCase().trim();
    const floor = MIN_FLOORS[platform] ?? 0;
    const rawRate = parseFloat(payload.commission_rate);
    const rate = Number.isFinite(rawRate) && rawRate > 0 ? Math.max(floor, rawRate) : floor;
    const orderAmount = Math.max(0, Number(payload.order_amount) || 0);
    const commissionAmount =
      payload.commission_amount != null
        ? Math.max(0, Math.round(Number(payload.commission_amount) || 0))
        : Math.round(orderAmount * (rate / 100));

    const res = await fetch("/api/affiliate?action=record_commission", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        affiliate_id: affiliateId,
        order_id: payload.order_id,
        product_id: payload.product_id || null,
        seller_id: payload.seller_id || "RRX-MAIN-SELLER",
        order_amount: orderAmount,
        commission_rate: rate,
        commission_amount: commissionAmount,
        currency: "BDT",
        platform,
        commission_source: payload.commission_source || `${platform}_tracker`
      })
    });
    return res.json().catch(() => ({ success: false }));
  }

  captureRefFromUrl();
  window.RorraxyAffiliate = { getAffiliateRef, recordOrderCommission };
})();
