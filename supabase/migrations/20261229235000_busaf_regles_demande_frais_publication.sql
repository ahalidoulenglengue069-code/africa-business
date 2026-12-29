-- BuSAF : règles officielles de demande et de confirmation des frais de publication physique.
create table if not exists public.busaf_regles_publication_boutique (
  cle text primary key,
  version integer not null,
  taux_frais numeric(5,2) not null check (taux_frais = 5.00),
  mode_demande text not null check (mode_demande = 'au_clic_publier'),
  mode_calcul text not null check (mode_calcul = 'ceil_prix_x_taux'),
  paiement_requis_avant_publication boolean not null default true,
  confirmation_serveur_requise boolean not null default true,
  prestataire text not null,
  prestataire_configure boolean not null default false,
  statut_sans_prestataire text not null,
  brouillon_prive_si_non_paye boolean not null default true,
  fondateur_exempte boolean not null default true,
  modification_sans_nouveaux_frais boolean not null default true,
  regles jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.busaf_regles_publication_boutique enable row level security;
drop policy if exists busaf_regles_publication_lecture_publique on public.busaf_regles_publication_boutique;
create policy busaf_regles_publication_lecture_publique
  on public.busaf_regles_publication_boutique
  for select to anon, authenticated
  using (true);
revoke insert, update, delete, truncate, references, trigger on public.busaf_regles_publication_boutique from anon, authenticated;
grant select on public.busaf_regles_publication_boutique to anon, authenticated;
insert into public.busaf_regles_publication_boutique
(cle, version, taux_frais, mode_demande, mode_calcul, paiement_requis_avant_publication,
 confirmation_serveur_requise, prestataire, prestataire_configure, statut_sans_prestataire,
 brouillon_prive_si_non_paye, fondateur_exempte, modification_sans_nouveaux_frais, regles)
values
('boutique_physique', 1, 5.00, 'au_clic_publier', 'ceil_prix_x_taux', true, true,
 'YengaPay', false, 'configuration_requise', true, true, true,
 jsonb_build_object(
   'etapes', jsonb_build_array(
     'Le vendeur complète la fiche du produit.',
     'Au clic sur Publier le produit, BuSAF affiche le prix, les frais de 5 % et le montant à payer.',
     'Le vendeur déclenche le paiement des frais auprès du prestataire configuré.',
     'Le serveur vérifie la référence, le montant, la devise et le statut réel auprès du prestataire.',
     'La publication publique est autorisée uniquement après confirmation serveur du paiement.'
   ),
   'si_prestataire_non_configure', 'Afficher clairement que le paiement est indisponible; ne pas prétendre qu’un paiement a été effectué; conserver le produit en brouillon privé.',
   'exemple', jsonb_build_object('prix_fcfa', 2000, 'taux_pourcent', 5, 'frais_fcfa', 100),
   'securite', jsonb_build_array(
     'Ne jamais publier sur la base d’une capture d’écran, d’une déclaration du client ou d’un simple statut en attente.',
     'Ne jamais exposer les secrets API du prestataire dans le navigateur.',
     'Les frais ne sont pas prélevés une seconde fois lors d’une simple modification du produit.'
   ),
   'fondateur', 'Le fondateur est exempté des frais de publication réservés aux membres.'
 ))
on conflict (cle) do update set
 version = excluded.version,
 taux_frais = excluded.taux_frais,
 mode_demande = excluded.mode_demande,
 mode_calcul = excluded.mode_calcul,
 paiement_requis_avant_publication = excluded.paiement_requis_avant_publication,
 confirmation_serveur_requise = excluded.confirmation_serveur_requise,
 prestataire = excluded.prestataire,
 prestataire_configure = excluded.prestataire_configure,
 statut_sans_prestataire = excluded.statut_sans_prestataire,
 brouillon_prive_si_non_paye = excluded.brouillon_prive_si_non_paye,
 fondateur_exempte = excluded.fondateur_exempte,
 modification_sans_nouveaux_frais = excluded.modification_sans_nouveaux_frais,
 regles = excluded.regles,
 updated_at = now();
