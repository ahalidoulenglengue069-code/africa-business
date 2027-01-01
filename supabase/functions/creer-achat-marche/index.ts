// BuSAF — création sécurisée d'un paiement Marché
// Déploiement uniquement après vérification des colonnes réelles de public.ventes.
// Secrets requis dans Supabase Edge Functions:
// YENGAPAY_API_KEY, YENGAPAY_GROUP_ID, YENGAPAY_PROJECT_ID
// SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY sont fournis par l'environnement Supabase.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function cleanText(value: unknown, max = 180): string {
  return String(value ?? "").trim().slice(0, max);
}

function isConfirmed(status: unknown): boolean {
  return ["confirmee", "confirmée", "confirme", "confirmé", "validee", "validée", "valide", "terminee", "terminée", "completed", "complete", "success", "paid"].includes(
    cleanText(status, 40).toLowerCase(),
  );
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply(405, { error: "Méthode non autorisée." });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const epayKey = Deno.env.get("EPAY_API_KEY");
    const epayBaseUrl = (Deno.env.get("EPAY_BASE_URL") || "https://app.epaybf.com/api/v1").trim().replace(/\/+$/, "");

    if (!supabaseUrl || !serviceKey) {
      console.error("Configuration Supabase manquante.");
      return reply(500, { error: "Configuration serveur BuSAF incomplète." });
    }
    if (!epayKey || !epayBaseUrl || !epayBaseUrl.startsWith("https://")) {
      console.error("Secrets E-PAY manquants ou URL non sécurisée.");
      return reply(503, { error: "Le paiement est temporairement indisponible. Le compte marchand E-PAY et sa clé API doivent être configurés dans les secrets Supabase." });
    }

    const authHeader = req.headers.get("Authorization") ?? "";
    const bearer = authHeader.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!bearer) return reply(401, { error: "Connexion requise." });

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: authData, error: authError } = await admin.auth.getUser(bearer);
    if (authError || !authData.user) return reply(401, { error: "Session expirée. Reconnecte-toi." });

    let payload: Record<string, unknown>;
    try {
      payload = await req.json();
    } catch {
      return reply(400, { error: "Requête invalide." });
    }
    const productId = cleanText(payload.produit_id, 80);
    if (!productId) return reply(400, { error: "Identifiant du produit manquant." });

    // L'identité provient exclusivement du jeton vérifié, jamais du corps envoyé par le navigateur.
    const { data: profile, error: profileError } = await admin
      .from("profils_busaf")
      .select("id, user_id, parrain_id, role")
      .eq("user_id", authData.user.id)
      .maybeSingle();

    if (profileError) {
      console.error("Lecture profil impossible:", profileError.message);
      return reply(500, { error: "Impossible de vérifier le profil BuSAF." });
    }
    if (!profile) return reply(403, { error: "Profil BuSAF introuvable. Reconnecte-toi ou contacte le support." });

    // La formation initiale est obligatoire côté serveur : un appel direct à l'API
    // ne doit pas permettre de contourner les cinq questions validées.
    const { data: formation, error: formationError } = await admin
      .from("busaf_formation_progress")
      .select("modules_valides, certificate_path")
      .eq("user_id", authData.user.id)
      .maybeSingle();

    if (formationError) {
      console.error("Vérification formation obligatoire impossible:", formationError.message);
      return reply(500, { error: "Impossible de vérifier la validation de la formation BuSAF." });
    }
    const completedModules = Array.isArray(formation?.modules_valides)
      ? formation.modules_valides.map((value: unknown) => Number(value))
      : [];
    const trainingIsValid = [0, 1, 2, 3, 4].every((moduleId) => completedModules.includes(moduleId))
      && Boolean(cleanText(formation?.certificate_path, 500));
    if (!trainingIsValid) {
      return reply(403, {
        code: "FORMATION_REQUIRED",
        error: "La formation initiale BuSAF doit être validée : réussis les cinq questions avant tout achat.",
      });
    }

    const { data: product, error: productError } = await admin
      .from("produits")
      .select("id, nom, prix, prix_promotionnel, promotion_active, promotion_debut, promotion_fin, type_produit, createur_id")
      .eq("id", productId)
      .eq("type_produit", "digital")
      .maybeSingle();

    if (productError) {
      console.error("Lecture produit impossible:", productError.message);
      return reply(500, { error: "Impossible de vérifier le produit. Le schéma de la table produits doit être contrôlé." });
    }
    if (!product) return reply(404, { error: "Produit du Marché introuvable." });

    const baseAmount = Number(product.prix);
    const promoAmount = Number(product.prix_promotionnel);
    const promoStart = product.promotion_debut ? new Date(product.promotion_debut).getTime() : Number.NaN;
    const promoEnd = product.promotion_fin ? new Date(product.promotion_fin).getTime() : Number.NaN;
    const nowForPromotion = Date.now();
    const promotionIsActive = product.promotion_active === true
      && Number.isFinite(promoAmount) && promoAmount > 0 && promoAmount < baseAmount
      && Number.isFinite(promoStart) && Number.isFinite(promoEnd)
      && promoStart < promoEnd && nowForPromotion >= promoStart && nowForPromotion <= promoEnd;
    const amount = promotionIsActive ? promoAmount : baseAmount;
    if (!Number.isFinite(amount) || amount <= 0) return reply(409, { error: "Le prix du produit est invalide." });

    // Vérification serveur de la règle : le nouveau membre doit d'abord acheter
    // un produit que son parrain direct a déjà acheté.
    const { data: ownSales, error: ownSalesError } = await admin
      .from("ventes")
      .select("id, statut")
      .eq("acheteur_id", profile.id)
      .in("statut", ["confirmee", "confirmée", "confirme", "confirmé", "validee", "validée", "valide", "terminee", "terminée", "completed", "complete", "success", "paid"])
      .limit(1);

    if (ownSalesError) {
      console.error("Lecture ventes acheteur impossible:", ownSalesError.message);
      return reply(500, { error: "Impossible de vérifier les achats existants. Le schéma de la table ventes doit être contrôlé." });
    }

    const alreadyHasConfirmedPurchase = (ownSales ?? []).some((sale) => isConfirmed(sale.statut));
    if (!alreadyHasConfirmedPurchase) {
      if (!profile.parrain_id) {
        return reply(403, { error: "Aucun parrain direct n'est associé à ce compte. Contacte le support BuSAF." });
      }
      const confirmedStatuses = [
        "confirmee", "confirmée", "confirme", "confirmé", "validee", "validée",
        "valide", "terminee", "terminée", "completed", "complete", "success", "paid",
      ];
      const { data: sponsorSales, error: sponsorError } = await admin
        .from("ventes")
        .select("produit_id, statut")
        .eq("acheteur_id", profile.parrain_id)
        .in("statut", confirmedStatuses)
        .limit(200);

      if (sponsorError) {
        console.error("Vérification des achats confirmés du parrain impossible:", sponsorError.message);
        return reply(500, { error: "Impossible de vérifier les achats confirmés du parrain." });
      }

      const purchasedProductIds = Array.from(new Set(
        (sponsorSales ?? [])
          .filter((sale) => isConfirmed(sale.statut))
          .map((sale) => String(sale.produit_id ?? ""))
          .filter(Boolean),
      ));
      let sponsorProductIds: string[] = [];
      // Exception d'initialisation : le Fondateur est le parrain racine de BuSAF
      // et ne peut pas avoir lui-même un parrain au-dessus de lui. Ses produits
      // numériques publiés doivent donc pouvoir servir au premier achat des membres.
      const { data: sponsorProfile, error: sponsorProfileError } = await admin
        .from("profils_busaf")
        .select("id, role")
        .eq("id", profile.parrain_id)
        .maybeSingle();
      if (sponsorProfileError) {
        console.error("Lecture du profil parrain impossible:", sponsorProfileError.message);
        return reply(500, { error: "Impossible de vérifier le profil du parrain direct." });
      }
      // Règle BuSAF : si le parrain direct est le Fondateur, son invité peut
      // acheter directement n'importe quel produit numérique publié au Marché.
      // Le contrôle des produits du parrain ne s'applique qu'aux invités d'un membre.
      if (sponsorProfile?.role !== "fondateur" && purchasedProductIds.length) {
        const { data: eligibleProducts, error: eligibleError } = await admin
          .from("produits")
          .select("id")
          .in("id", purchasedProductIds)
          .eq("type_produit", "digital")
          .limit(100);
        if (eligibleError) {
          console.error("Lecture des produits éligibles du parrain impossible:", eligibleError.message);
          return reply(500, { error: "Impossible de charger les produits éligibles du parrain." });
        }
        sponsorProductIds = (eligibleProducts ?? []).map((p) => String(p.id));
      }

      if (sponsorProfile?.role !== "fondateur" && !sponsorProductIds.includes(String(productId))) {
        return reply(403, {
          error: sponsorProductIds.length
            ? "Pour ton premier achat, choisis un produit déjà acheté par ton parrain direct avec un paiement confirmé."
            : "Ton parrain direct n'a encore aucun achat confirmé. Tu pourras acheter dès qu'il aura un achat validé.",
          sponsor_product_ids: sponsorProductIds,
        });
      }
    }
    // Évite deux paiements simultanés du même produit par le même membre.
    const { data: existing, error: existingError } = await admin
      .from("ventes")
      .select("id, statut, reference, created_at")
      .eq("acheteur_id", profile.id)
      .eq("produit_id", productId)
      .limit(20);

    if (existingError) {
      console.error("Vérification doublon impossible:", existingError.message);
      return reply(500, { error: "Impossible de vérifier les paiements déjà commencés." });
    }
    const alreadyPurchased = (existing ?? []).some((sale) => isConfirmed(sale.statut));
    if (alreadyPurchased) {
      return reply(409, {
        error: "Tu as déjà acheté ce produit. Un même produit ne peut être acheté qu'une seule fois par membre.",
      });
    }
    const now = Date.now();
    const isPendingStatus = (value: unknown) => {
      const status = cleanText(value, 40).toLowerCase();
      return status.includes("attente") || status === "pending" || status === "en_cours";
    };
    const recentPending = (existing ?? []).find((sale) => {
      if (!isPendingStatus(sale.statut)) return false;
      const createdAt = sale.created_at ? new Date(sale.created_at).getTime() : Number.NaN;
      const age = Number.isFinite(createdAt) ? now - createdAt : Number.POSITIVE_INFINITY;
      return age >= 0 && age < 20 * 60 * 1000;
    });
    if (recentPending) {
      return reply(409, {
        error: "Un paiement pour ce produit est déjà en attente. Attends sa confirmation ou son expiration avant de réessayer.",
        reference: recentPending.reference ?? undefined,
      });
    }

    // Une tentative abandonnée ne doit pas rester éternellement « en_attente ».
    // À partir de 20 minutes, on marque les anciennes demandes comme expirées avant
    // d'en créer une nouvelle. Un webhook signé tardif peut encore confirmer la référence.
    const stalePending = (existing ?? []).filter((sale) => {
      if (!isPendingStatus(sale.statut)) return false;
      const createdAt = sale.created_at ? new Date(sale.created_at).getTime() : Number.NaN;
      return !Number.isFinite(createdAt) || now - createdAt >= 20 * 60 * 1000;
    });
    for (const stale of stalePending) {
      const { error: expireError } = await admin
        .from("ventes")
        .update({ statut: "expiree" })
        .eq("id", stale.id)
        .eq("statut", stale.statut);
      if (expireError) {
        console.error("Expiration ancienne demande impossible:", expireError.message);
        return reply(500, { error: "Impossible de clôturer une ancienne tentative de paiement. Réessaie plus tard." });
      }
    }

    // Référence unique et créée côté serveur.
    const reference = `BUSAF-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    const { data: inserted, error: insertError } = await admin
      .from("ventes")
      .insert({
        produit_id: product.id,
        vendeur_id: product.createur_id ?? null,
        acheteur_id: profile.id,
        montant: amount,
        statut: "en_attente",
        reference,
        moyen_paiement: "yengapay",
        partage_par_id: profile.parrain_id ?? null,
      })
      .select("id, reference")
      .single();

    if (insertError || !inserted) {
      console.error("Création vente en attente impossible:", insertError?.message);
      return reply(500, {
        error: "Impossible d'enregistrer la demande de paiement. Vérifie les colonnes et contraintes de la table ventes avant le déploiement.",
      });
    }

    const merchantOrderId = "BUSAF-VENTE-" + crypto.randomUUID().replace(/-/g, "");
    const webhookUrl = Deno.env.get("EPAY_WEBHOOK_URL") || supabaseUrl + "/functions/v1/epay-webhook";
    let providerResponse: Response;
    let providerData: Record<string, unknown> = {};
    try {
      providerResponse = await fetch(epayBaseUrl + "/checkout-sessions", {
        method: "POST",
        headers: { "Authorization": "Bearer " + epayKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          amount, currency: "XOF", merchant_order_id: merchantOrderId,
          description: "Achat numérique BuSAF - " + cleanText(product.nom, 100),
          merchant_webhook_url: webhookUrl,
          success_redirect_url: "https://ahalidoulenglengue069-code.github.io/africa-business/",
          cancel_redirect_url: "https://ahalidoulenglengue069-code.github.io/africa-business/",
          metadata: { busaf_type: "vente", busaf_reference: reference, profile_id: profile.id, product_id: product.id }
        })
      });
      const raw = await providerResponse.text();
      try { providerData = raw ? JSON.parse(raw) : {}; } catch { providerData = {}; }
    } catch (error) {
      console.error("E-PAY inaccessible:", error instanceof Error ? error.message : "network error");
      await admin.from("ventes").update({ statut: "echec" }).eq("id", inserted.id);
      return reply(502, { error: "E-PAY est momentanément inaccessible. Aucun achat n'a été confirmé." });
    }
    const checkoutUrl = cleanText(providerData.checkout_url, 2000);
    const sessionId = cleanText(providerData.session_id, 180);
    if (!providerResponse.ok || !sessionId || !/^https:\/\/app\.epaybf\.com\//i.test(checkoutUrl)) {
      console.error("E-PAY a refusé la session:", providerResponse.status);
      await admin.from("ventes").update({ statut: "echec" }).eq("id", inserted.id);
      return reply(502, { error: providerResponse.status === 401 ? "E-PAY refuse la clé API. Vérifie les accès marchands." : "E-PAY n'a pas fourni de lien de paiement valide." });
    }
    const { error: sessionError } = await admin.from("busaf_epay_sessions").insert({
      type_operation: "vente", reference_interne: reference, merchant_order_id: merchantOrderId,
      session_id: sessionId, montant: amount, devise: "XOF", statut: "PENDING",
      checkout_url: checkoutUrl, expires_at: providerData.expires_at || null,
      payload_verifie: { description: "Achat numérique BuSAF", product_id: product.id }
    });
    if (sessionError) {
      console.error("Journal E-PAY vente impossible:", sessionError.message);
      await admin.from("ventes").update({ statut: "echec" }).eq("id", inserted.id);
      return reply(500, { error: "La session E-PAY existe, mais BuSAF n'a pas pu enregistrer son suivi. Ne paie pas et contacte le support." });
    }
    return reply(200, { checkout_url: checkoutUrl, reference, session_id: sessionId });
  } catch (error) {
    console.error("Erreur interne creer-achat-marche:", error instanceof Error ? error.message : "unknown");
    return reply(500, { error: "Erreur interne lors de la préparation du paiement." });
  }
});
