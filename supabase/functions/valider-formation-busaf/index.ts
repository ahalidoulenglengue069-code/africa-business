import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { PDFDocument, StandardFonts, rgb } from "https://esm.sh/pdf-lib@1.17.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};
const BUCKET = "attestations-busaf";
const CORRECT = [0, 1, 0, 0, 0];

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}
function clean(value: unknown, max = 180) {
  return String(value ?? "").trim().slice(0, max);
}
async function buildCertificate(name: string, code: string, ref: string, date: string) {
  const pdf = await PDFDocument.create();
  pdf.setTitle("Attestation de réussite pédagogique BuSAF");
  pdf.setAuthor("BuSAF - Business Africain");
  pdf.setSubject("Validation des cinq modules de formation BuSAF");
  const page = pdf.addPage([842, 595]);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const brown = rgb(0.34, 0.23, 0.10);
  const gold = rgb(0.72, 0.56, 0.27);
  const paleGold = rgb(0.96, 0.92, 0.82);
  const teal = rgb(0.10, 0.35, 0.34);
  const dark = rgb(0.13, 0.16, 0.17);
  const muted = rgb(0.31, 0.34, 0.34);
  const white = rgb(1, 1, 1);

  // Fond ivoire et encadrement décoratif
  page.drawRectangle({ x: 0, y: 0, width: 842, height: 595, color: rgb(0.99, 0.985, 0.96) });
  page.drawRectangle({ x: 18, y: 18, width: 806, height: 559, borderColor: brown, borderWidth: 2.5 });
  page.drawRectangle({ x: 27, y: 27, width: 788, height: 541, borderColor: gold, borderWidth: 1.5 });
  page.drawRectangle({ x: 38, y: 38, width: 766, height: 519, borderColor: paleGold, borderWidth: 1 });
  // Motifs d'angle
  for (const [x, y] of [[48, 48], [794, 48], [48, 547], [794, 547]] as [number, number][]) {
    page.drawCircle({ x, y, size: 5, color: gold });
    page.drawCircle({ x, y, size: 2, color: brown });
  }
  const center = (text: string, y: number, size: number, font = regular, color = dark) => {
    const width = font.widthOfTextAtSize(text, size);
    page.drawText(text, { x: (842 - width) / 2, y, size, font, color });
  };

  // En-tête de marque
  page.drawRectangle({ x: 285, y: 493, width: 272, height: 43, color: brown, borderColor: gold, borderWidth: 1.2 });
  center("BuSAF", 504, 25, bold, white);
  center("BUSINESS AFRICAIN  •  CENTRE DE FORMATION", 470, 11, bold, teal);
  page.drawLine({ start: { x: 185, y: 451 }, end: { x: 657, y: 451 }, thickness: 1.5, color: gold });
  page.drawCircle({ x: 421, y: 451, size: 4, color: gold });

  center("ATTESTATION DE RÉUSSITE", 411, 25, bold, brown);
  center("PÉDAGOGIQUE", 380, 19, bold, teal);
  center("La présente attestation est décernée à", 344, 13, regular, muted);

  // Nom mis en évidence
  page.drawRectangle({ x: 145, y: 294, width: 552, height: 38, color: paleGold, borderColor: gold, borderWidth: 1 });
  const displayName = (name || "Membre BuSAF").slice(0, 60);
  const nameSize = Math.min(23, 500 / Math.max(1, bold.widthOfTextAtSize(displayName, 23)) * 23);
  const nameWidth = bold.widthOfTextAtSize(displayName, nameSize);
  page.drawText(displayName, { x: (842 - nameWidth) / 2, y: 305, size: nameSize, font: bold, color: brown });

  center("pour avoir validé avec succès les cinq modules obligatoires", 267, 13, regular, dark);
  center("du parcours de préparation au commerce numérique BuSAF.", 246, 13, regular, dark);

  // Ruban des compétences acquises
  page.drawRectangle({ x: 105, y: 195, width: 632, height: 31, color: rgb(0.91, 0.94, 0.91), borderColor: teal, borderWidth: 0.8 });
  center("PARCOURS VALIDÉ  •  5 MODULES SUR 5", 206, 11, bold, teal);
  center("Commerce numérique  •  Présentation  •  Partage  •  Accompagnement  •  Sécurité", 174, 9.5, regular, muted);

  // Informations d'identification
  page.drawLine({ start: { x: 180, y: 151 }, end: { x: 662, y: 151 }, thickness: 0.8, color: gold });
  center("Code membre : " + (code || "Non renseigné"), 132, 11, bold, brown);
  center("Référence : " + ref, 111, 10, regular, muted);
  center("Parcours achevé le " + date, 91, 10, regular, muted);

  // Mention pédagogique mise en avant, bien lisible et d'une couleur distincte
  page.drawRectangle({ x: 95, y: 49, width: 652, height: 27, color: paleGold, borderColor: gold, borderWidth: 0.8 });
  center("DOCUMENT PÉDAGOGIQUE GÉNÉRÉ AUTOMATIQUEMENT PAR BuSAF", 58, 10, bold, teal);
  return await pdf.save();
}
async function ensureCertificate(admin: any, userId: string, profile: Record<string, unknown>, progress: Record<string, unknown>) {
  const existingPath = clean(progress.certificate_path, 500);
  const existingRef = clean(progress.certificate_ref, 100);
  // Régénère aussi les attestations déjà émises afin que les membres reçoivent le nouveau modèle décoré.
  const ref = existingRef || ("BUSAF-FORM-" + crypto.randomUUID().toUpperCase());
  const date = new Date().toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Ouagadougou" });
  const name = clean(profile.nom_complet || "Membre BuSAF", 120);
  const code = clean(profile.code_parrain, 80);
  const bytes = await buildCertificate(name, code, ref, date);
  const path = existingPath.toLowerCase().endsWith(".pdf") ? existingPath : (userId + "/" + ref + ".pdf");
  const { error: uploadError } = await admin.storage.from(BUCKET).upload(path, bytes, { contentType: "application/pdf", upsert: true });
  if (uploadError) throw new Error("Création de l'attestation impossible : " + uploadError.message);
  const { error: saveError } = await admin.from("busaf_formation_progress").upsert({
    user_id: userId, modules_valides: [0, 1, 2, 3, 4],
    certificate_path: path, certificate_ref: ref,
    certificate_created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  }, { onConflict: "user_id" });
  if (saveError) {
    await admin.storage.from(BUCKET).remove([path]);
    throw new Error("Enregistrement de l'attestation impossible : " + saveError.message);
  }
  return { path, ref };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply(405, { error: "Méthode non autorisée." });
  try {
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !serviceKey) return reply(500, { error: "Configuration serveur BuSAF incomplète." });
    const authHeader = req.headers.get("Authorization") || "";
    const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    if (!bearer) return reply(401, { error: "Connecte-toi à ton compte BuSAF." });
    const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: authData, error: authError } = await admin.auth.getUser(bearer);
    if (authError || !authData.user) return reply(401, { error: "Session expirée. Reconnecte-toi." });
    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return reply(400, { error: "Requête invalide." }); }
    const action = clean(body.action, 40);
    const userId = authData.user.id;
    const { data: profile, error: profileError } = await admin.from("profils_busaf")
      .select("id, nom_complet, code_parrain, pays").eq("user_id", userId).maybeSingle();
    if (profileError) return reply(500, { error: "Impossible de vérifier ton profil BuSAF." });
    if (!profile) return reply(403, { error: "Profil BuSAF introuvable." });
    const { data: row, error: progressError } = await admin.from("busaf_formation_progress")
      .select("modules_valides, certificate_path, certificate_ref, certificate_created_at")
      .eq("user_id", userId).maybeSingle();
    if (progressError) return reply(500, { error: "Impossible de lire ta progression de formation." });
    const current = Array.isArray(row?.modules_valides)
      ? row.modules_valides.map(Number).filter((n: number) => Number.isInteger(n) && n >= 0 && n < 5) : [];
    let completed = [...new Set(current)].sort((a, b) => a - b);
    let cert: { path: string; ref: string } | null = null;

    if (action === "submit_answer") {
      const moduleIndex = Number(body.module_index);
      const answerIndex = Number(body.answer_index);
      if (!Number.isInteger(moduleIndex) || moduleIndex < 0 || moduleIndex > 4 ||
          !Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex > 2) {
        return reply(400, { error: "Réponse ou module invalide.", modules_valides: completed });
      }
      if (answerIndex !== CORRECT[moduleIndex]) {
        return reply(422, { correct: false, error: "Réponse incorrecte. Relis le module puis réessaie.", modules_valides: completed, total: completed.length });
      }
      if (!completed.includes(moduleIndex)) completed.push(moduleIndex);
      completed.sort((a, b) => a - b);
      const { error: saveError } = await admin.from("busaf_formation_progress").upsert({
        user_id: userId, modules_valides: completed, updated_at: new Date().toISOString(),
      }, { onConflict: "user_id" });
      if (saveError) return reply(500, { error: "La progression n'a pas pu être enregistrée." });
    } else if (action !== "get_status" && action !== "download_certificate") {
      return reply(400, { error: "Action inconnue." });
    }

    if (completed.length === 5) {
      // Réutiliser l'attestation déjà créée : ne pas reconstruire et réenvoyer
      // le PDF à chaque simple lecture du statut ou demande de téléchargement.
      const existingPath = clean(row?.certificate_path, 500);
      const existingRef = clean(row?.certificate_ref, 100);
      if (existingPath && existingRef && existingPath.toLowerCase().endsWith(".pdf")) {
        cert = { path: existingPath, ref: existingRef };
      } else {
        try {
          cert = await ensureCertificate(admin, userId, profile, {
            certificate_path: existingPath, certificate_ref: existingRef,
          });
        } catch (e) {
          console.error("Attestation BuSAF:", e instanceof Error ? e.message : "unknown");
          if (action === "download_certificate") return reply(500, { error: "L'attestation n'est pas encore disponible. Réessaie dans un instant." });
        }
      }
    }
    if (action === "download_certificate") {
      if (completed.length !== 5 || !cert) return reply(403, { error: "Valide d'abord les cinq réponses pour obtenir ton attestation." });
      const { data: signed, error: signError } = await admin.storage.from(BUCKET)
        .createSignedUrl(cert.path, 300, { download: "Attestation-BuSAF.pdf" });
      if (signError || !signed?.signedUrl) return reply(500, { error: "Impossible de préparer le téléchargement de l'attestation." });
      return reply(200, { modules_valides: completed, total: 5, attestation_ref: cert.ref, download_url: signed.signedUrl, pret_a_travailler: true });
    }
    return reply(200, {
      correct: action === "submit_answer" ? true : undefined,
      modules_valides: completed, total: completed.length,
      attestation_disponible: completed.length === 5 && !!cert,
      attestation_ref: cert?.ref ?? (clean(row?.certificate_ref, 100) || null),
      certificate_path: cert?.path ?? (clean(row?.certificate_path, 500) || null),
      pret_a_travailler: completed.length === 5,
    });
  } catch (error) {
    console.error("valider-formation-busaf:", error instanceof Error ? error.message : "unknown");
    return reply(500, { error: error instanceof Error ? error.message : "Erreur interne de formation." });
  }
});
