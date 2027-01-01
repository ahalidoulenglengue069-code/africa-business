import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, x-epay-signature, x-epay-timestamp", "Access-Control-Allow-Methods": "POST, OPTIONS", "Content-Type": "application/json; charset=utf-8" };
const reply = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers });
const clean = (v: unknown, n = 200) => String(v ?? "").trim().slice(0, n);

async function hmac(secret: string, input: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(input));
  return "sha256=" + Array.from(new Uint8Array(sig), b => b.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a: string, b: string) {
  const x = new TextEncoder().encode(a.toLowerCase()), y = new TextEncoder().encode(b.toLowerCase());
  if (x.length !== y.length) return false;
  let v = 0; for (let i=0;i<x.length;i++) v |= x[i] ^ y[i]; return v === 0;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return reply(405, { error: "Méthode non autorisée." });
  try {
    const secret = Deno.env.get("EPAY_WEBHOOK_SECRET") || "";
    const apiKey = Deno.env.get("EPAY_API_KEY") || "";
    const baseUrl = (Deno.env.get("EPAY_BASE_URL") || "https://app.epaybf.com/api/v1").replace(/\/+$/, "");
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!secret || !apiKey || !supabaseUrl || !serviceKey) return reply(503, { error: "Configuration serveur E-PAY incomplète." });

    const raw = await req.text();
    const signature = req.headers.get("X-EPay-Signature") || "";
    const timestamp = req.headers.get("X-EPay-Timestamp") || "";
    const time = Date.parse(timestamp);
    if (!signature || !timestamp || !Number.isFinite(time) || Math.abs(Date.now() - time) > 300000) {
      return reply(401, { error: "Signature ou horodatage E-PAY absent ou expiré." });
    }
    const expected = await hmac(secret, timestamp + "." + raw);
    if (!safeEqual(expected, signature)) return reply(401, { error: "Signature E-PAY invalide." });

    let event: Record<string, unknown>;
    try { event = JSON.parse(raw); } catch { return reply(400, { error: "Payload JSON invalide." }); }
    const sessionId = clean(event.session_id, 180);
    const orderId = clean(event.merchant_order_id, 255);
    if (!sessionId || !orderId) return reply(400, { error: "Identifiants de session manquants." });

    const db = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: row, error: rowError } = await db.from("busaf_epay_sessions")
      .select("*").eq("merchant_order_id", orderId).eq("session_id", sessionId).maybeSingle();
    if (rowError) return reply(500, { error: "Lecture de la session BuSAF impossible." });
    if (!row) return reply(404, { error: "Session E-PAY inconnue de BuSAF." });

    // Ne jamais faire confiance au webhook seul : vérification serveur-à-serveur obligatoire.
    const verifyResponse = await fetch(baseUrl + "/checkout-sessions/" + encodeURIComponent(sessionId), {
      headers: { "Authorization": "Bearer " + apiKey }
    });
    if (!verifyResponse.ok) return reply(502, { error: "Vérification directe E-PAY indisponible." });
    const verified = await verifyResponse.json() as Record<string, unknown>;
    const amount = Number(verified.amount);
    if (clean(verified.session_id) !== sessionId || clean(verified.merchant_order_id) !== orderId ||
        amount !== Number(row.montant) || clean(verified.currency).toUpperCase() !== "XOF") {
      return reply(400, { error: "Les données vérifiées E-PAY ne correspondent pas à la commande BuSAF." });
    }
    const status = clean(verified.status).toUpperCase();
    if (!["COMPLETED","FAILED","EXPIRED","PENDING"].includes(status)) return reply(400, { error: "Statut E-PAY inconnu." });
    if (status === "PENDING") return reply(200, { received: true, processed: false, status });

    const paymentReference = clean(verified.payment_reference, 180) || null;
    const updateSession = async () => await db.from("busaf_epay_sessions").update({
      statut: status, payment_reference: paymentReference, confirme_le: status === "COMPLETED" ? new Date().toISOString() : null,
      payload_verifie: { status, amount, currency: "XOF", provider: clean(verified.selected_provider ?? verified.provider), provider_txn_id: clean(verified.provider_txn_id) },
      updated_at: new Date().toISOString()
    }).eq("id", row.id);

    if (status === "FAILED" || status === "EXPIRED") {
      const nextStatus = status === "EXPIRED" ? "expiree" : "echec";
      if (row.type_operation === "vente") {
        const { data: sale } = await db.from("ventes").select("id, statut").eq("reference", row.reference_interne).maybeSingle();
        if (sale && !["confirmee","confirmée","confirme","confirmé","completed","paid"].includes(clean(sale.statut).toLowerCase())) {
          const { error } = await db.from("ventes").update({ statut: nextStatus }).eq("id", sale.id).eq("statut", sale.statut);
          if (error) return reply(500, { error: "Impossible d'enregistrer l'échec de la vente." });
        }
      } else if (row.type_operation === "depot") {
        const { data: dep } = await db.from("busaf_depots").select("id, statut").eq("reference", row.reference_interne).maybeSingle();
        if (dep && clean(dep.statut).toLowerCase() === "en_attente") {
          const { error } = await db.from("busaf_depots").update({ statut: nextStatus }).eq("id", dep.id).eq("statut", "en_attente");
          if (error) return reply(500, { error: "Impossible d'enregistrer l'échec du dépôt." });
        }
      } else if (row.type_operation === "publication") {
        const { data: pub } = await db.from("busaf_boutique_publications").select("id, statut").eq("reference", row.reference_interne).maybeSingle();
        if (pub && ["configuration_requise","en_attente"].includes(clean(pub.statut).toLowerCase())) {
          const { error } = await db.from("busaf_boutique_publications").update({ statut: nextStatus, updated_at: new Date().toISOString() }).eq("id", pub.id);
          if (error) return reply(500, { error: "Impossible d'enregistrer l'échec des frais de publication." });
        }
      }
    }

    if (status === "COMPLETED") {
      if (row.type_operation === "vente") {
        const { data: sale, error } = await db.from("ventes").select("id, statut, montant").eq("reference", row.reference_interne).maybeSingle();
        if (error || !sale || Number(sale.montant) !== amount) return reply(409, { error: "Vente BuSAF introuvable ou montant incohérent." });
        const paid = ["confirmee","confirmée","confirme","confirmé","completed","paid"].includes(clean(sale.statut).toLowerCase());
        if (!paid) {
          const { error: e } = await db.from("ventes").update({ statut: "confirmee" }).eq("id", sale.id).eq("statut", sale.statut);
          if (e) return reply(500, { error: "Paiement vérifié, mais confirmation de vente impossible." });
        }
      } else if (row.type_operation === "depot") {
        const { data: dep, error } = await db.from("busaf_depots").select("id, statut, montant").eq("reference", row.reference_interne).maybeSingle();
        if (error || !dep || Number(dep.montant) !== amount) return reply(409, { error: "Dépôt BuSAF introuvable ou montant incohérent." });
        if (clean(dep.statut).toLowerCase() !== "confirme") {
          const { data: changed, error: e } = await db.from("busaf_depots").update({ statut: "confirme", confirme_le: new Date().toISOString() })
            .eq("id", dep.id).eq("statut", "en_attente").select("id").maybeSingle();
          if (e) return reply(500, { error: "Dépôt vérifié, mais crédit du portefeuille impossible." });
          if (!changed) {
            const { data: latest } = await db.from("busaf_depots").select("statut").eq("id", dep.id).maybeSingle();
            if (clean(latest?.statut).toLowerCase() !== "confirme") return reply(409, { error: "Le dépôt a changé d'état; réconciliation nécessaire." });
          }
        }
      } else if (row.type_operation === "publication") {
        const { data: pub, error } = await db.from("busaf_boutique_publications").select("id, produit_id, statut, frais_publication")
          .eq("reference", row.reference_interne).maybeSingle();
        if (error || !pub || Number(pub.frais_publication) !== amount) return reply(409, { error: "Frais de publication introuvables ou montant incohérent." });
        if (clean(pub.statut).toLowerCase() !== "confirme") {
          const { data: changed, error: e } = await db.from("busaf_boutique_publications").update({ statut: "confirme", confirme_le: new Date().toISOString(), updated_at: new Date().toISOString() })
            .eq("id", pub.id).in("statut", ["configuration_requise","en_attente"]).select("id").maybeSingle();
          if (e) return reply(500, { error: "Frais vérifiés, mais confirmation de publication impossible." });
          if (!changed) {
            const { data: latest } = await db.from("busaf_boutique_publications").select("statut").eq("id", pub.id).maybeSingle();
            if (clean(latest?.statut).toLowerCase() !== "confirme") return reply(409, { error: "La publication a changé d'état; vérification nécessaire." });
          }
        }
        const { error: publishError } = await db.from("produits").update({ archived_at: null }).eq("id", pub.produit_id).eq("type_produit", "physical");
        if (publishError) return reply(500, { error: "Frais confirmés, mais activation du produit impossible." });
      }
    }
    const { error: sessionError } = await updateSession();
    if (sessionError) return reply(500, { error: "Opération traitée mais journal E-PAY non actualisé." });
    return reply(200, { received: true, processed: true, type: row.type_operation, status, payment_reference: paymentReference });
  } catch (e) {
    console.error("epay-webhook:", e instanceof Error ? e.message : "unknown");
    return reply(500, { error: "Erreur interne du webhook E-PAY." });
  }
});