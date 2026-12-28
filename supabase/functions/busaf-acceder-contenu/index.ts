import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};
const BUCKET = "busaf-contenus-prives";
const CONFIRMED = ["confirmee","confirmée","confirme","confirmé","validee","validée","valide","terminee","terminée","completed","complete","success","succeeded","paid","paye","payé","payee"];
const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: corsHeaders });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply(405, { error: "Méthode non autorisée." });

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    if (!url || !serviceKey || !anonKey) return reply(503, { error: "Configuration serveur incomplète." });

    const bearer = (req.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
    if (!bearer) return reply(401, { error: "Connexion requise." });

    const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: auth, error: authError } = await admin.auth.getUser(bearer);
    if (authError || !auth.user) return reply(401, { error: "Session invalide ou expirée." });

    const { data: profile, error: profileError } = await admin
      .from("profils_busaf").select("id,user_id").eq("user_id", auth.user.id).maybeSingle();
    if (profileError) return reply(500, { error: "Vérification du profil impossible." });
    if (!profile) return reply(403, { error: "Profil BuSAF introuvable." });

    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return reply(400, { error: "Requête JSON invalide." }); }
    const action = String(body.action || "");
    const isConfirmed = (status: unknown) => CONFIRMED.includes(String(status || "").trim().toLowerCase());

    if (action === "library") {
      const [digital, physical] = await Promise.all([
        admin.from("ventes").select("produit_id").eq("acheteur_id", profile.id).in("statut", CONFIRMED).limit(1000),
        admin.from("commandes_boutique").select("produit_id").eq("acheteur_id", profile.id)
          .not("paiement_confirme_le", "is", null).in("statut", CONFIRMED).limit(1000),
      ]);
      if (digital.error || physical.error) {
        console.error("Lecture bibliothèque:", digital.error?.message, physical.error?.message);
        return reply(500, { error: "Impossible de charger les achats confirmés." });
      }
      const productIds = [...new Set([...(digital.data || []), ...(physical.data || [])].map(x => String(x.produit_id || "")).filter(Boolean))];
      if (!productIds.length) return reply(200, { items: [] });
      const { data: items, error } = await admin.from("busaf_contenus_produits")
        .select("id,produit_id,titre,type_contenu,mime_type,taille_octets,telechargement_autorise,created_at")
        .in("produit_id", productIds).order("created_at", { ascending: false });
      if (error) {
        console.error("Lecture contenus bibliothèque:", error.message);
        return reply(500, { error: "Impossible de charger les contenus achetés." });
      }
      return reply(200, { items: items || [] });
    }

    if (action !== "access") return reply(400, { error: "Action inconnue." });
    const contentId = String(body.content_id || "").trim();
    const mode = String(body.mode || "view");
    if (!contentId || !["view","download"].includes(mode)) return reply(400, { error: "Contenu ou mode invalide." });

    const { data: content, error: contentError } = await admin.from("busaf_contenus_produits")
      .select("id,produit_id,vendeur_profil_id,vendeur_user_id,titre,type_contenu,storage_path,telechargement_autorise")
      .eq("id", contentId).maybeSingle();
    if (contentError) return reply(500, { error: "Vérification du contenu impossible." });
    if (!content) return reply(404, { error: "Contenu introuvable." });

    let allowed = content.vendeur_user_id === auth.user.id;
    if (!allowed) {
      const { data: product, error: productError } = await admin.from("produits")
        .select("id,type_produit").eq("id", content.produit_id).maybeSingle();
      if (productError) return reply(500, { error: "Vérification du produit impossible." });
      if (!product) return reply(404, { error: "Produit introuvable." });

      if (String(product.type_produit || "").toLowerCase() === "digital") {
        const { data: sales, error } = await admin.from("ventes").select("id,statut")
          .eq("produit_id", content.produit_id).eq("acheteur_id", profile.id).in("statut", CONFIRMED).limit(10);
        if (error) return reply(500, { error: "Vérification de l'achat numérique impossible." });
        allowed = (sales || []).some(s => isConfirmed(s.statut));
      } else if (String(product.type_produit || "").toLowerCase() === "physical") {
        const { data: orders, error } = await admin.from("commandes_boutique").select("id,statut,paiement_confirme_le")
          .eq("produit_id", content.produit_id).eq("acheteur_id", profile.id)
          .not("paiement_confirme_le", "is", null).in("statut", CONFIRMED).limit(10);
        if (error) return reply(500, { error: "Vérification du paiement physique impossible." });
        allowed = (orders || []).some(o => !!o.paiement_confirme_le && isConfirmed(o.statut));
      }
    }
    if (!allowed) return reply(403, { error: "Accès refusé : aucun achat confirmé et autorisé pour ce contenu." });
    if (mode === "download" && (!content.telechargement_autorise || content.type_contenu !== "pdf")) {
      return reply(403, { error: "Le téléchargement de ce document n'est pas autorisé par le vendeur." });
    }

    const { data: signed, error: signedError } = await admin.storage.from(BUCKET)
      .createSignedUrl(content.storage_path, 900, mode === "download" ? { download: true } : { download: false });
    if (signedError || !signed?.signedUrl) {
      console.error("URL privée non générée:", signedError?.message);
      return reply(500, { error: "Impossible de générer l'accès temporaire au fichier." });
    }
    return reply(200, { signed_url: signed.signedUrl, expires_in: 900, title: content.titre, type: content.type_contenu });
  } catch (error) {
    console.error("Erreur accès contenus BuSAF:", error instanceof Error ? error.message : "unknown");
    return reply(500, { error: "Erreur interne du service de contenus." });
  }
});
