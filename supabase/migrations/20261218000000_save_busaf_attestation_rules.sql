-- BuSAF official certificate rules. The rule payload is also stored in public.busaf_regles_attestations.
create table if not exists public.busaf_regles_attestations (
  id boolean primary key default true check (id = true),
  regles jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.busaf_regles_attestations enable row level security;
revoke all on table public.busaf_regles_attestations from anon, authenticated;
grant select on table public.busaf_regles_attestations to authenticated;
drop policy if exists "Membres consultent les règles des attestations" on public.busaf_regles_attestations;
create policy "Membres consultent les règles des attestations"
on public.busaf_regles_attestations for select
to authenticated
using (true);

insert into public.busaf_regles_attestations (id, regles)
values (true, '{
  "version": 1,
  "title": "Programme officiel des attestations BuSAF",
  "language": "fr",
  "implementation_status": "REGLES_CONFIRMEES_A_IMPLEMENTER",
  "rules": [
    {"code":"FORMATION","label":"Attestation de formation BuSAF","condition":"Suivre l’Académie BuSAF et réussir les 5 questions de l’évaluation initiale.","timing":"Avant toute activité commerciale.","effect":"La validation débloque l’éligibilité commerciale."},
    {"code":"VENTES_10_MOIS","label":"Attestation commerciale – 10 ventes","condition":"10 ventes de produits numériques confirmées et validées pendant un même mois civil.","effect":"Attestation commerciale décorée de premier niveau."},
    {"code":"VENTES_100_TOTAL","label":"Attestation commerciale – 100 ventes","condition":"100 ventes de produits numériques confirmées et validées au total.","effect":"Attestation supérieure, plus prestigieuse, avec signature du fondateur."}
  ],
  "counting_rules": [
    "Exclure les paiements en attente, échoués, annulés ou non confirmés.",
    "10 ventes se calcule par mois civil; 100 ventes se calcule au cumul.",
    "La source de vérité est Supabase, jamais le navigateur."
  ],
  "safeguards": [
    "Ne supprimer ni réinitialiser aucun compte, vente, commission, portefeuille ou historique.",
    "Éviter les doubles émissions pour le même membre, palier et période.",
    "Conserver chaque attestation dans Supabase et la rendre consultable/téléchargeable par son propriétaire.",
    "La signature du fondateur est réservée au palier de 100 ventes."
  ]
}'::jsonb)
on conflict (id) do update set regles = excluded.regles, updated_at = now();
