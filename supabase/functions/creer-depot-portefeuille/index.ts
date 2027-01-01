// BuSAF — création sécurisée d'un dépôt de portefeuille via E-PAY.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};
function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return reply(405, { error: "Méthode non autorisée." });
  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const apiKey = Deno.env.get("EPAY_API_KEY") || "";
    const baseUrl = (Deno.env.get("EPAY_BASE_URL") || "https://app.epaybf.com/api/v1").replace(/\/+$/, "");
    if (!supabaseUrl || !serviceKey) return reply(503, { error: "Configuration serveur BuSAF incomplète." });
    if (!apiKey || !baseUrl.startsWith("https://")) {
      return reply(503, { error: "Compte marchand E-PAY non configuré. Aucun dépôt n'a été lancé." });
    }
    const bearer = (req.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
    if (!bearer) return reply(401, { error: "Connexion requise." });
    const db = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: auth, error: authError } = await db.auth.getUser(bearer);
    if (authError || !auth.user) return reply(401, { error: "Session invalide. Reconnecte-toi." });
    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return reply(400, { error: "Requête invalide." }); }
    const amount = Number(body.montant);
    const operator = String(body.operateur || "").trim();
    const account = String(body.compte || "Compte Marché").trim();
    if (account !== "Compte Marché") return reply(400, { error: "Seul le Compte Marché est disponible." });
    if (!Number.isSafeInteger(amount) || amount <= 0) return reply(400, { error: "Montant entier positif requis en FCFA." });
    if (!["Orange Money", "Moov Money"].includes(operator)) return reply(400, { error: "E-PAY prend actuellement en charge Orange Money et Moov Money au Burkina Faso." });
    const { data: profile, error: profileError } = await db.from("profils_busaf").select("id")
      .eq("user_id", auth.user.id).maybeSingle();
    if (profileError || !profile) return reply(403, { error: "Profil BuSAF introuvable." });

    const reference = "BUSAFDEP-" + crypto.randomUUID().replace(/-/g, "");
    const { error: insertError } = await db.from("busaf_depots").insert({
      profil_id: profile.id, montant: amount, operateur: operator, compte: account,
      reference, statut: "en_attente"
    });
    if (insertError) {
      console.error("Création dépôt impossible:", insertError.message);
      return reply(500, { error: "Impossible d'enregistrer la demande de dépôt." });
    }

    const merchantOrderId = "BUSAF-DEPOT-" + crypto.randomUUID().replace(/-/g, "");
    const webhookUrl = Deno.env.get("EPAY_WEBHOOK_URL") || supabaseUrl + "/functions/v1/epay-webhook";
    let provider: Response;
    let data: Record<string, unknown> = {};
    try {
      provider = await fetch(baseUrl + "/checkout-sessions", {
        method: "POST",
        headers: { "Authorization": "Bearer " + apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          amount, currency: "XOF", merchant_order_id: merchantOrderId,
          description: "Dépôt portefeuille BuSAF",
          merchant_webhook_url: webhookUrl,
          success_redirect_url: "https://ahalidoulenglengue069-code.github.io/africa-business/",
          cancel_redirect_url: "https://ahalidoulenglengue069-code.github.io/africa-business/",
          metadata: { busaf_type: "depot", busaf_reference: reference, profile_id: profile.id, mobile_operator: operator }
        })
      });
      const raw = await provider.text();
      try { data = raw ? JSON.parse(raw) : {}; } catch { data = {}; }
    } catch (error) {
      console.error("E-PAY inaccessible:", error instanceof Error ? error.message : "network error");
      await db.from("busaf_depots").update({ statut: "echec" }).eq("reference", reference).eq("statut", "en_attente");
      return reply(502, { error: "E-PAY est momentanément inaccessible. Le portefeuille n'a pas été crédité." });
    }
    const checkoutUrl = String(data.checkout_url || "").trim();
    const sessionId = String(data.session_id || "").trim();
    if (!provider.ok || !sessionId || !/^https:\/\/app\.epaybf\.com\//i.test(checkoutUrl)) {
      console.error("Session E-PAY refusée:", provider.status);
      await db.from("busaf_depots").update({ statut: "echec" }).eq("reference", reference).eq("statut", "en_attente");
      return reply(502, { error: provider.status === 401 ? "E-PAY refuse la clé API. Vérifie le compte marchand." : "E-PAY n'a pas fourni de page de paiement valide." });
    }
    const { error: sessionError } = await db.from("busaf_epay_sessions").insert({
      type_operation: "depot", reference_interne: reference, merchant_order_id: merchantOrderId,
      session_id: sessionId, montant: amount, devise: "XOF", statut: "PENDING",
      checkout_url: checkoutUrl, expires_at: data.expires_at || null,
      payload_verifie: { description: "Dépôt portefeuille BuSAF", operateur: operator }
    });
    if (sessionError) {
      console.error("Journal session dépôt impossible:", sessionError.message);
      await db.from("busaf_depots").update({ statut: "echec" }).eq("reference", reference).eq("statut", "en_attente");
      return reply(500, { error: "Session E-PAY créée mais suivi BuSAF impossible. Ne paie pas et contacte le support." });
    }
    return reply(200, { checkout_url: checkoutUrl, reference, session_id: sessionId });
  } catch (error) {
    console.error("Erreur creer-depot-portefeuille:", error instanceof Error ? error.message : "unknown");
    return reply(500, { error: "Erreur interne lors de la préparation du dépôt E-PAY." });
  }
});