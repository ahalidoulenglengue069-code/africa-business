-- Renforcer l'isolation : chaque objet de stockage doit appartenir à un produit du vendeur.
drop policy if exists busaf_contenus_storage_upload_own on storage.objects;
create policy busaf_contenus_storage_upload_own on storage.objects for insert to authenticated
with check (bucket_id='busaf-contenus-prives' and (storage.foldername(name))[1]=(select auth.uid())::text
 and exists (select 1 from public.profils_busaf p join public.produits pr on pr.createur_id=p.id
  where p.user_id=(select auth.uid()) and pr.id::text=(storage.foldername(name))[2]));
drop policy if exists busaf_contenus_storage_read_owner on storage.objects;
create policy busaf_contenus_storage_read_owner on storage.objects for select to authenticated
using (bucket_id='busaf-contenus-prives' and (storage.foldername(name))[1]=(select auth.uid())::text
 and exists (select 1 from public.profils_busaf p join public.produits pr on pr.createur_id=p.id
  where p.user_id=(select auth.uid()) and pr.id::text=(storage.foldername(name))[2]));
drop policy if exists busaf_contenus_storage_update_own on storage.objects;
create policy busaf_contenus_storage_update_own on storage.objects for update to authenticated
using (bucket_id='busaf-contenus-prives' and (storage.foldername(name))[1]=(select auth.uid())::text
 and exists (select 1 from public.profils_busaf p join public.produits pr on pr.createur_id=p.id
  where p.user_id=(select auth.uid()) and pr.id::text=(storage.foldername(name))[2]))
with check (bucket_id='busaf-contenus-prives' and (storage.foldername(name))[1]=(select auth.uid())::text
 and exists (select 1 from public.profils_busaf p join public.produits pr on pr.createur_id=p.id
  where p.user_id=(select auth.uid()) and pr.id::text=(storage.foldername(name))[2]));
drop policy if exists busaf_contenus_storage_delete_own on storage.objects;
create policy busaf_contenus_storage_delete_own on storage.objects for delete to authenticated
using (bucket_id='busaf-contenus-prives' and (storage.foldername(name))[1]=(select auth.uid())::text
 and exists (select 1 from public.profils_busaf p join public.produits pr on pr.createur_id=p.id
  where p.user_id=(select auth.uid()) and pr.id::text=(storage.foldername(name))[2]));

create or replace function public.busaf_proteger_confirmation_commande_physique()
returns trigger language plpgsql set search_path=pg_catalog,public,auth as $$
begin
 if new.paiement_confirme_le is distinct from old.paiement_confirme_le
    or new.reference_paiement is distinct from old.reference_paiement then
  if coalesce(auth.role(),'') <> 'service_role' then
   raise exception 'Les informations de confirmation de paiement physique sont réservées au serveur BuSAF.'
    using errcode='42501';
  end if;
 end if;
 return new;
end; $$;
drop trigger if exists busaf_proteger_confirmation_commande_physique on public.commandes_boutique;
create trigger busaf_proteger_confirmation_commande_physique before update on public.commandes_boutique
for each row execute function public.busaf_proteger_confirmation_commande_physique();
