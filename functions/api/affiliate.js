export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Type": "application/json"
  };

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const db = env.retail || env.DB;
  if (!db) {
    return new Response(
      JSON.stringify({ success: false, error: "Database binding not found" }),
      { status: 500, headers: corsHeaders }
    );
  }

  const COMMISSION_POLICY = {
    currency: "BDT",
    mode: "seller_dynamic_with_floor",
    retail_min_affiliate_rate: 3,
    wholesale_min_affiliate_rate: 1,
    business_min_affiliate_rate: 0,
    courses_min_affiliate_rate: 0,
    other_min_affiliate_rate: 0
  };

  const getFloorRate = (platform) => {
    const p = String(platform || "other").toLowerCase().trim();
    if (p === "retail") return COMMISSION_POLICY.retail_min_affiliate_rate;
    if (p === "wholesale") return COMMISSION_POLICY.wholesale_min_affiliate_rate;
    return 0;
  };

  const resolveRate = (platform, rawRate) => {
    const floor = getFloorRate(platform);
    const parsed = parseFloat(rawRate);
    if (!Number.isFinite(parsed) || parsed <= 0) return floor;
    return Math.max(floor, Math.min(80, parsed));
  };

  const getClientIp = (request, bodyIp) => {
    const cfIp = request.headers.get("cf-connecting-ip");
    const forwardedIp = request.headers.get("x-forwarded-for");
    if (bodyIp && bodyIp !== "Detecting..." && String(bodyIp).trim() !== "") return String(bodyIp).trim();
    if (cfIp) return cfIp.trim();
    if (forwardedIp) return forwardedIp.split(",")[0].trim();
    return "127.0.0.1";
  };

  try {
    const action = url.searchParams.get("action");

    if (action === "send_magic_link" || action === "verify") {
      if (request.method !== "POST") {
        return new Response(JSON.stringify({ success: false, error: "Method not allowed" }), {
          status: 405, headers: corsHeaders
        });
      }

      const body = await request.json();
      const email = String(body.email || "").toLowerCase().trim();
      const countryCode = String(body.country_code || "+880").trim();
      const phone = String(body.phone || "").trim();
      const userIp = getClientIp(request, body.ip);
      const userAgent = request.headers.get("user-agent") || "";

      if (!email) {
        return new Response(JSON.stringify({ success: false, error: "Email required" }), {
          status: 400, headers: corsHeaders
        });
      }

      const existingRecord = await db.prepare(
        `SELECT * FROM rorraxy_affiliates_master WHERE email = ?`
      ).bind(email).first();

      let generatedUniqueId = existingRecord?.unique_affiliate_id;
      if (!generatedUniqueId) {
        const emailPrefix = email.split("@")[0].replace(/[^a-z0-9]/gi, "").substring(0, 7) || "aff";
        const randomHash = Math.random().toString(36).substring(2, 8);
        generatedUniqueId = `${emailPrefix}_${randomHash}_${Date.now().toString(36).slice(-3)}`;
      }

      const now = new Date().toISOString();

      await db.prepare(`
        INSERT INTO rorraxy_affiliates_master (
          unique_affiliate_id, email, country_code, phone, user_ip, user_agent, auth_provider, status, admin_approval, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'email', 'active', 'pending', ?, ?)
        ON CONFLICT(email) DO UPDATE SET
          country_code = excluded.country_code,
          phone = CASE WHEN excluded.phone != '' THEN excluded.phone ELSE rorraxy_affiliates_master.phone END,
          user_ip = CASE WHEN excluded.user_ip != 'Detecting...' AND excluded.user_ip != '' THEN excluded.user_ip ELSE rorraxy_affiliates_master.user_ip END,
          user_agent = excluded.user_agent,
          updated_at = excluded.updated_at
      `).bind(generatedUniqueId, email, countryCode, phone, userIp, userAgent, now, now).run();

      return new Response(JSON.stringify({
        success: true,
        message: "Magic verification code recorded successfully",
        unique_affiliate_id: generatedUniqueId,
        is_existing: Boolean(existingRecord && existingRecord.first_name),
        currency: "BDT",
        commission_rates: COMMISSION_POLICY
      }), { status: 200, headers: corsHeaders });
    }

    if (action === "verify_magic_code" && request.method === "POST") {
      const body = await request.json();
      const email = String(body.email || "").toLowerCase().trim();
      const userIp = getClientIp(request, body.ip);
      const now = new Date().toISOString();

      await db.prepare(
        `UPDATE rorraxy_affiliates_master SET user_ip = ?, updated_at = ? WHERE email = ?`
      ).bind(userIp, now, email).run();

      const record = await db.prepare(
        `SELECT * FROM rorraxy_affiliates_master WHERE email = ?`
      ).bind(email).first();

      const isComplete = Boolean(record && record.first_name && String(record.first_name).trim() !== "");

      return new Response(JSON.stringify({
        success: true,
        message: "Magic code and IP verified",
        unique_affiliate_id: record?.unique_affiliate_id || body.unique_affiliate_id || null,
        is_complete: isComplete,
        user_data: record || null,
        currency: "BDT",
        commission_rates: COMMISSION_POLICY
      }), { status: 200, headers: corsHeaders });
    }

    if (action === "register" && request.method === "POST") {
      const data = await request.json();
      const email = String(data.email || "").toLowerCase().trim();
      const now = new Date().toISOString();

      if (!email) {
        return new Response(JSON.stringify({ success: false, error: "Email required" }), {
          status: 400, headers: corsHeaders
        });
      }

      await db.prepare(`
        UPDATE rorraxy_affiliates_master SET
          first_name = ?, last_name = ?, country_code = COALESCE(NULLIF(?, ''), country_code),
          phone = ?, promo_channel = ?, payment_method = ?, account_details = ?, updated_at = ?
        WHERE email = ?
      `).bind(
        data.first_name || "", data.last_name || "", data.country_code || "",
        data.phone || "", data.promo_channel || "", data.payment_method || "",
        data.account_details || "", now, email
      ).run();

      return new Response(JSON.stringify({
        success: true,
        message: "Affiliate info updated successfully",
        currency: "BDT",
        commission_rates: COMMISSION_POLICY
      }), { status: 200, headers: corsHeaders });
    }

    if (action === "info" && request.method === "GET") {
      const affiliateId = String(url.searchParams.get("affiliate_id") || "").toLowerCase().trim();
      if (!affiliateId) {
        return new Response(JSON.stringify({ success: false, error: "Affiliate ID required" }), {
          status: 400, headers: corsHeaders
        });
      }

      const info = await db.prepare(
        `SELECT * FROM rorraxy_affiliates_master WHERE email = ? OR unique_affiliate_id = ?`
      ).bind(affiliateId, affiliateId).all();

      return new Response(JSON.stringify({
        success: true,
        data: info.results || [],
        currency: "BDT",
        commission_rates: COMMISSION_POLICY
      }), { status: 200, headers: corsHeaders });
    }

    if (action === "record_commission" && request.method === "POST") {
      const data = await request.json();
      const affiliateId = String(data.affiliate_id || "").toLowerCase().trim();
      const orderId = String(data.order_id || "").trim();
      const platform = String(data.platform || "other").toLowerCase().trim();
      const orderAmount = Math.max(0, parseFloat(data.order_amount ?? data.order_amount_bdt ?? 0) || 0);
      const minFloor = getFloorRate(platform);
      const rate = resolveRate(platform, data.commission_rate ?? data.affiliate_percent);
      const explicitComm = parseFloat(data.commission_amount ?? data.commission_amount_bdt);
      const commissionAmount = Number.isFinite(explicitComm) && explicitComm >= 0
        ? Math.round(explicitComm)
        : Math.round(orderAmount * (rate / 100));

      if (!affiliateId || affiliateId === "rorraxy-store" || !orderId) {
        return new Response(JSON.stringify({ success: false, error: "affiliate_id and order_id required" }), {
          status: 400, headers: corsHeaders
        });
      }

      const master = await db.prepare(
        `SELECT id, email, unique_affiliate_id FROM rorraxy_affiliates_master WHERE email = ? OR unique_affiliate_id = ? LIMIT 1`
      ).bind(affiliateId, affiliateId).first();

      const canonicalId = master?.unique_affiliate_id || affiliateId;
      const canonicalEmail = master?.email || (affiliateId.includes("@") ? affiliateId : null);

      await db.prepare(`
        INSERT INTO affiliate_commissions (
          affiliate_id, affiliate_email, order_id, product_id, seller_id,
          order_amount, commission_rate, min_rate_floor, commission_amount,
          currency, platform, commission_source, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'BDT', ?, ?, 'PENDING')
      `).bind(
        canonicalId,
        canonicalEmail,
        orderId,
        data.product_id || null,
        data.seller_id || "RRX-MAIN-SELLER",
        orderAmount,
        rate,
        minFloor,
        commissionAmount,
        platform,
        data.commission_source || "seller_dynamic"
      ).run();

      if (master?.id) {
        await db.prepare(`
          UPDATE rorraxy_affiliates_master SET
            total_earnings = COALESCE(total_earnings, 0) + ?,
            available_balance = COALESCE(available_balance, 0) + ?,
            total_referrals = COALESCE(total_referrals, 0) + 1,
            updated_at = ?
          WHERE id = ?
        `).bind(commissionAmount, commissionAmount, new Date().toISOString(), master.id).run();
      }

      return new Response(JSON.stringify({
        success: true,
        currency: "BDT",
        data: {
          affiliate_id: canonicalId,
          order_id: orderId,
          platform,
          commission_rate: rate,
          min_rate_floor: minFloor,
          commission_amount_bdt: commissionAmount
        }
      }), { status: 200, headers: corsHeaders });
    }

    if (action === "stats" && request.method === "GET") {
      const affiliateId = String(url.searchParams.get("affiliate_id") || "").toLowerCase().trim();

      const masterRows = await db.prepare(`
        SELECT unique_affiliate_id, email, total_earnings, available_balance, total_clicks, total_referrals, status, admin_approval, payout_status
        FROM rorraxy_affiliates_master WHERE email = ? OR unique_affiliate_id = ? LIMIT 1
      `).bind(affiliateId, affiliateId).all();

      const master = masterRows.results?.[0] || null;
      const keys = [affiliateId, master?.unique_affiliate_id, master?.email].filter(Boolean);

      let ledgerEarnings = 0;
      let paidOut = 0;
      let ledgerCount = 0;

      if (keys.length > 0) {
        const placeholders = keys.map(() => "?").join(",");
        const commSum = await db.prepare(`
          SELECT COALESCE(SUM(commission_amount), 0) AS total_comm, COUNT(*) AS cnt
          FROM affiliate_commissions
          WHERE LOWER(affiliate_id) IN (${placeholders}) OR LOWER(COALESCE(affiliate_email,'')) IN (${placeholders})
        `).bind(...keys, ...keys).first();

        ledgerEarnings = Number(commSum?.total_comm || 0);
        ledgerCount = Number(commSum?.cnt || 0);

        const payoutSum = await db.prepare(`
          SELECT COALESCE(SUM(amount), 0) AS total_paid
          FROM affiliate_payouts
          WHERE LOWER(affiliate_id) IN (${placeholders}) AND UPPER(status) != 'REJECTED'
        `).bind(...keys).first();

        paidOut = Number(payoutSum?.total_paid || 0);
      }

      const masterEarnings = Number(master?.total_earnings || 0);
      const totalEarningsBDT = Math.max(masterEarnings, ledgerEarnings);
      const availableBalanceBDT = Math.max(0, totalEarningsBDT - paidOut);

      const data = master ? [{
        unique_affiliate_id: master.unique_affiliate_id,
        total_earnings: totalEarningsBDT,
        total_earnings_bdt: totalEarningsBDT,
        available_balance: availableBalanceBDT,
        available_balance_bdt: availableBalanceBDT,
        total_clicks: Number(master.total_clicks || 0),
        total_referrals: Math.max(Number(master.total_referrals || 0), ledgerCount),
        currency: "BDT",
        status: master.status,
        admin_approval: master.admin_approval,
        payout_status: master.payout_status
      }] : [];

      return new Response(JSON.stringify({
        success: true,
        currency: "BDT",
        data,
        commission_rates: COMMISSION_POLICY
      }), { status: 200, headers: corsHeaders });
    }

    if (action === "conversion" && request.method === "GET") {
      const affiliateId = String(url.searchParams.get("affiliate_id") || "").toLowerCase().trim();

      const master = await db.prepare(
        `SELECT email, unique_affiliate_id FROM rorraxy_affiliates_master WHERE email = ? OR unique_affiliate_id = ? LIMIT 1`
      ).bind(affiliateId, affiliateId).first();

      const keys = [affiliateId, master?.unique_affiliate_id, master?.email].filter(Boolean);
      let rows = [];

      if (keys.length > 0) {
        const placeholders = keys.map(() => "?").join(",");
        const commRows = await db.prepare(`
          SELECT
            order_id,
            order_amount,
            commission_rate,
            min_rate_floor,
            commission_amount,
            commission_amount AS commission_amount_bdt,
            currency,
            platform AS platform_name,
            commission_source,
            status,
            created_at
          FROM affiliate_commissions
          WHERE (LOWER(affiliate_id) IN (${placeholders}) OR LOWER(COALESCE(affiliate_email,'')) IN (${placeholders}))
            AND LOWER(affiliate_id) != 'rorraxy-store'
          ORDER BY created_at DESC LIMIT 100
        `).bind(...keys, ...keys).all();

        rows = commRows.results || [];
      }

      return new Response(JSON.stringify({
        success: true,
        currency: "BDT",
        data: rows,
        commission_rates: COMMISSION_POLICY
      }), { status: 200, headers: corsHeaders });
    }

    if (action === "payout" || action === "payout_request") {
      if (request.method !== "POST") {
        return new Response(JSON.stringify({ success: false, error: "Method not allowed" }), {
          status: 405, headers: corsHeaders
        });
      }

      const data = await request.json();
      const affiliateId = String(data.affiliate_id || "").toLowerCase().trim();
      const requestedAmount = Math.round(parseFloat(data.amount ?? data.amount_bdt ?? 0) || 0);
      const now = new Date().toISOString();

      if (!affiliateId || requestedAmount <= 0) {
        return new Response(JSON.stringify({ success: false, error: "Valid affiliate_id and BDT amount required" }), {
          status: 400, headers: corsHeaders
        });
      }

      const updated = await db.prepare(`
        UPDATE rorraxy_affiliates_master SET
          available_balance = available_balance - ?,
          payout_status = 'pending',
          updated_at = ?
        WHERE (LOWER(email) = ? OR LOWER(unique_affiliate_id) = ?)
          AND COALESCE(available_balance, 0) >= ?
      `).bind(requestedAmount, now, affiliateId, affiliateId, requestedAmount).run();

      if (!updated.meta || updated.meta.changes === 0) {
        return new Response(JSON.stringify({ success: false, error: "Insufficient BDT balance" }), {
          status: 400, headers: corsHeaders
        });
      }

      await db.prepare(`
        INSERT INTO affiliate_payouts (affiliate_id, amount, currency, payment_method, account_details, status, created_at)
        VALUES (?, ?, 'BDT', ?, ?, 'PENDING', ?)
      `).bind(
        affiliateId,
        requestedAmount,
        data.payment_method || "bKash",
        data.account_details || null,
        now
      ).run();

      return new Response(JSON.stringify({
        success: true,
        currency: "BDT",
        message: "Payout request logged successfully"
      }), { status: 200, headers: corsHeaders });
    }

    return new Response(JSON.stringify({
      message: "rorraxy Master Affiliate API Active (BDT)",
      currency: "BDT",
      commission_rates: COMMISSION_POLICY
    }), { status: 200, headers: corsHeaders });
  } catch (err) {
    return new Response(JSON.stringify({
      success: false,
      error: err?.cause?.message || err?.message || String(err)
    }), { status: 500, headers: corsHeaders });
  }
}
