import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};
const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers });
const clean = (v: unknown, n = 180) => String(v ?? "").trim().slice(0, n);

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return reply(405, { error: "Méthode non autorisée." });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const apiKey = Deno.env.get("EPAY_API_KEY") || "";
    const baseUrl = (Deno.env.get("EPAY_BASE_URL") || "https://app.epaybf.com/api/v1").replace(/\/+$/, "");
    if (!supabaseUrl || !serviceKey) return reply(503, { error: "Configuration Supabase indisponible." });
    if (!apiKey) return reply(503, { error: "Compte marchand E-PAY non configuré : la clé API manque dans les secrets Supabase. Aucun paiement n'a été lancé." });
    if (!baseUrl.startsWith("https://")) return reply(503, { error: "L'URL E-PAY doit utiliser HTTPS." });

    const bearer = (req.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
    if (!bearer) return reply(401, { error: "Connexion requise." });
    const db = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: auth, error: authError } = await db.auth.getUser(bearer);
    if (authError || !auth.user) return reply(401, { error: "Session BuSAF invalide. Reconnecte-toi." });

    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return reply(400, { error: "Corps JSON invalide." }); }
    const type = clean(body.type, 30);
    const reference = clean(body.reference, 180);
    if (!["vente", "depot", "publication"].includes(type) || !reference) {
      return reply(400, { error: "Type de paiement ou référence invalide." });
    }

    const { data: profile, error: profileError } = await db.from("profils_busaf")
      .select("id").eq("user_id", auth.user.id).maybeSingle();
    if (profileError || !profile) return reply(403, { error: "Profil BuSAF introuvable." });

    let amount = 0;
    let description = "";
    let currentStatus = "";
    if (type === "vente") {
      const { data, error } = await db.from("ventes").select("id, reference, montant, statut, acheteur_id")
        .eq("reference", reference).maybeSingle();
      if (error) return reply(500, { error: "Impossible de vérifier la vente." });
      if (!data || data.acheteur_id !== profile.id) return reply(404, { error: "Vente introuvable pour ce compte." });
      amount = Number(data.montant); currentStatus = clean(data.statut).toLowerCase(); description = "Achat numérique BuSAF";
    } else if (type === "depot") {
      const { data, error } = await db.from("busaf_depots").select("reference, montant, statut, profil_id")
        .eq("reference", reference).maybeSingle();
      if (error) return reply(500, { error: "Impossible de vérifier le dépôt." });
      if (!data || data.profil_id !== profile.id) return reply(404, { error: "Dépôt introuvable pour ce compte." });
      amount = Number(data.montant); currentStatus = clean(data.statut).toLowerCase(); description = "Dépôt portefeuille BuSAF";
    } else {
      const { data, error } = await db.from("busaf_boutique_publications")
        .select("reference, frais_publication, statut, profil_id")
        .eq("reference", reference).maybeSingle();
      if (error) return reply(500, { error: "Impossible de vérifier les frais de publication." });
      if (!data || data.profil_id !== profile.id) return reply(404, { error: "Demande de publication introuvable pour ce compte." });
      amount = Number(data.frais_publication); currentStatus = clean(data.statut).toLowerCase(); description = "Frais de publication boutique BuSAF (5 %)";
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) return reply(409, { error: "Montant invalide. Aucun paiement créé." });
    if (["confirmee","confirmée","confirme","confirmé","completed","paid","paye","payé"].includes(currentStatus)) {
      return reply(409, { error: "Cette opération est déjà confirmée. Aucun nouveau paiement n'a été créé." });
    }
    const allowed = type === "publication" ? ["configuration_requise","en_attente"] : ["en_attente","pending"];
    if (!allowed.includes(currentStatus)) return reply(409, { error: "Cette opération n'est pas dans un état payable." });

    const { data: pending } = await db.from("busaf_epay_sessions")
      .select("session_id, checkout_url, statut, expires_at")
      .eq("type_operation", type).eq("reference_interne", reference).eq("statut", "PENDING")
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (pending?.checkout_url && (!pending.expires_at || new Date(pending.expires_at).getTime() > Date.now())) {
      return reply(200, { checkout_url: pending.checkout_url, session_id: pending.session_id, reused: true });
    }

    const merchantOrderId = "BUSAF-" + type.toUpperCase() + "-" + crypto.randomUUID().replace(/-/g, "");
    const webhookUrl = Deno.env.get("EPAY_WEBHOOK_URL") || supabaseUrl + "/functions/v1/epay-webhook";
    const siteUrl = "https://ahalidoulenglengue069-code.github.io/africa-business/";
    const requestBody = {
      amount, currency: "XOF", merchant_order_id: merchantOrderId, description,
      merchant_webhook_url: webhookUrl,
      success_redirect_url: siteUrl,
      cancel_redirect_url: siteUrl,
      metadata: { busaf_type: type, busaf_reference: reference, profile_id: profile.id }
    };
    let provider: Response;
    let data: Record<string, unknown> = {};
    try {
      provider = await fetch(baseUrl + "/checkout-sessions", {
        method: "POST",
        headers: { "Authorization": "Bearer " + apiKey, "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
      });
      const raw = await provider.text();
      try { data = raw ? JSON.parse(raw) : {}; } catch { data = {}; }
    } catch (e) {
      console.error("E-PAY réseau:", e instanceof Error ? e.message : "network error");
      return reply(502, { error: "E-PAY est momentanément inaccessible. La demande BuSAF reste non confirmée." });
    }
    const sessionId = clean(data.session_id, 180);
    const checkoutUrl = clean(data.checkout_url, 2000);
    if (!provider.ok || !sessionId || !/^https:\/\/app\.epaybf\.com\//i.test(checkoutUrl)) {
      console.error("E-PAY création session refusée:", provider.status, clean((data.error as Record<string, unknown> | undefined)?.message ?? data.message, 180));
      return reply(502, { error: provider.status === 401 ? "E-PAY refuse la clé API. Vérifie les accès marchands dans Supabase." : "E-PAY n'a pas fourni une page de paiement valide. Aucun paiement n'a été lancé." });
    }
    const { error: saveError } = await db.from("busaf_epay_sessions").insert({
      type_operation: type, reference_interne: reference, merchant_order_id: merchantOrderId,
      session_id: sessionId, montant: amount, devise: "XOF", statut: "PENDING",
      checkout_url: checkoutUrl, expires_at: data.expires_at || null,
      payload_verifie: { description }
    });
    if (saveError) {
      console.error("Enregistrement session E-PAY:", saveError.message);
      return reply(500, { error: "La session E-PAY a été créée mais son suivi BuSAF n'a pas pu être enregistré. Ne paie pas et contacte le support." });
    }
    return reply(200, { checkout_url: checkoutUrl, session_id: sessionId, reference });
  } catch (e) {
    console.error("epay-creer-checkout:", e instanceof Error ? e.message : "unknown");
    return reply(500, { error: "Erreur interne lors de la préparation du paiement E-PAY." });
  }
});