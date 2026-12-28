-- BuSAF: stockage privé des médias vendus et droits d'accès par achat confirmé.
create table if not exists public.busaf_contenus_produits (
  id uuid primary key default gen_random_uuid(),
  produit_id uuid not null references public.produits(id) on delete cascade,
  vendeur_profil_id uuid not null references public.profils_busaf(id) on delete restrict,
  vendeur_user_id uuid not null references auth.users(id) on delete restrict,
  titre text not null,
  type_contenu text not null check (type_contenu in ('video','pdf','document')),
  storage_path text not null unique,
  mime_type text not null,
  taille_octets bigint not null default 0 check (taille_octets >= 0),
  telechargement_autorise boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists busaf_contenus_produits_produit_idx on public.busaf_contenus_produits(produit_id);
create index if not exists busaf_contenus_produits_vendeur_idx on public.busaf_contenus_produits(vendeur_user_id, created_at desc);

alter table public.commandes_boutique
  add column if not exists paiement_confirme_le timestamptz,
  add column if not exists reference_paiement text;

alter table public.busaf_contenus_produits enable row level security;
drop policy if exists busaf_contenus_vendeur_select on public.busaf_contenus_produits;
create policy busaf_contenus_vendeur_select on public.busaf_contenus_produits
for select to authenticated using (vendeur_user_id = (select auth.uid()));
drop policy if exists busaf_contenus_vendeur_insert on public.busaf_contenus_produits;
create policy busaf_contenus_vendeur_insert on public.busaf_contenus_produits
for insert to authenticated with check (
  vendeur_user_id = (select auth.uid())
  and exists (
    select 1 from public.profils_busaf p
    join public.produits pr on pr.createur_id = p.id
    where p.user_id = (select auth.uid()) and p.id = vendeur_profil_id
      and pr.id = produit_id and lower(coalesce(pr.type_produit,'')) in ('digital','physical')
  )
);
drop policy if exists busaf_contenus_vendeur_update on public.busaf_contenus_produits;
create policy busaf_contenus_vendeur_update on public.busaf_contenus_produits
for update to authenticated using (vendeur_user_id = (select auth.uid()))
with check (vendeur_user_id = (select auth.uid()));
drop policy if exists busaf_contenus_vendeur_delete on public.busaf_contenus_produits;
create policy busaf_contenus_vendeur_delete on public.busaf_contenus_produits
for delete to authenticated using (vendeur_user_id = (select auth.uid()));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('busaf-contenus-prives','busaf-contenus-prives',false,524288000,
 array['application/pdf','video/mp4','video/webm','video/quicktime','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do update set public=false,file_size_limit=524288000,allowed_mime_types=excluded.allowed_mime_types;

drop policy if exists busaf_contenus_storage_upload_own on storage.objects;
create policy busaf_contenus_storage_upload_own on storage.objects for insert to authenticated
with check (bucket_id='busaf-contenus-prives' and (storage.foldername(name))[1]=(select auth.uid())::text);
drop policy if exists busaf_contenus_storage_read_owner on storage.objects;
create policy busaf_contenus_storage_read_owner on storage.objects for select to authenticated
using (bucket_id='busaf-contenus-prives' and (storage.foldername(name))[1]=(select auth.uid())::text);
drop policy if exists busaf_contenus_storage_update_own on storage.objects;
create policy busaf_contenus_storage_update_own on storage.objects for update to authenticated
using (bucket_id='busaf-contenus-prives' and (storage.foldername(name))[1]=(select auth.uid())::text)
with check (bucket_id='busaf-contenus-prives' and (storage.foldername(name))[1]=(select auth.uid())::text);
drop policy if exists busaf_contenus_storage_delete_own on storage.objects;
create policy busaf_contenus_storage_delete_own on storage.objects for delete to authenticated
using (bucket_id='busaf-contenus-prives' and (storage.foldername(name))[1]=(select auth.uid())::text);

comment on table public.busaf_contenus_produits is 'Métadonnées des vidéos et documents privés associés aux produits BuSAF. Accès acheteur uniquement via Edge Function.';
comment on column public.commandes_boutique.paiement_confirme_le is 'Horodatage réservé à une confirmation de paiement physique effectuée côté serveur; un statut client seul ne débloque aucun contenu.';

GRANT SELECT, INSERT, UPDATE, DELETE ON public.busaf_contenus_produits TO authenticated;
