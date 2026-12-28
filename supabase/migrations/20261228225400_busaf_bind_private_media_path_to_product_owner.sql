do $$
begin
 if not exists (select 1 from pg_constraint where conname='busaf_contenus_storage_path_owner' and conrelid='public.busaf_contenus_produits'::regclass) then
  alter table public.busaf_contenus_produits add constraint busaf_contenus_storage_path_owner
   check (storage_path like vendeur_user_id::text || '/' || produit_id::text || '/%');
 end if;
end $$;

drop policy if exists busaf_contenus_vendeur_insert on public.busaf_contenus_produits;
create policy busaf_contenus_vendeur_insert on public.busaf_contenus_produits
for insert to authenticated with check (
 vendeur_user_id=(select auth.uid())
 and storage_path like (select auth.uid())::text || '/' || produit_id::text || '/%'
 and exists (
  select 1 from public.profils_busaf p join public.produits pr on pr.createur_id=p.id
  where p.user_id=(select auth.uid()) and p.id=vendeur_profil_id and pr.id=produit_id
   and lower(coalesce(pr.type_produit,'')) in ('digital','physical')
 )
);
drop policy if exists busaf_contenus_vendeur_update on public.busaf_contenus_produits;
create policy busaf_contenus_vendeur_update on public.busaf_contenus_produits
for update to authenticated
using (vendeur_user_id=(select auth.uid()))
with check (
 vendeur_user_id=(select auth.uid())
 and storage_path like (select auth.uid())::text || '/' || produit_id::text || '/%'
 and exists (
  select 1 from public.profils_busaf p join public.produits pr on pr.createur_id=p.id
  where p.user_id=(select auth.uid()) and p.id=vendeur_profil_id and pr.id=produit_id
   and lower(coalesce(pr.type_produit,'')) in ('digital','physical')
 )
);