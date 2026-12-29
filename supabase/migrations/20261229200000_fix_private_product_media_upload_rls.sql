create schema if not exists busaf_private;
revoke all on schema busaf_private from public, anon, authenticated;
grant usage on schema busaf_private to authenticated;

create or replace function busaf_private.user_owns_busaf_product(
  p_product_id uuid,
  p_profile_id uuid default null
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select
    (select auth.uid()) is not null
    and exists (
      select 1
      from public.produits pr
      join public.profils_busaf p on p.id = pr.createur_id
      where pr.id = p_product_id
        and p.user_id = (select auth.uid())
        and (p_profile_id is null or p.id = p_profile_id)
        and lower(coalesce(pr.type_produit, '')) in ('digital', 'physical')
    );
$$;

revoke all on function busaf_private.user_owns_busaf_product(uuid, uuid) from public, anon;
grant execute on function busaf_private.user_owns_busaf_product(uuid, uuid) to authenticated;

drop policy if exists busaf_contenus_storage_upload_own on storage.objects;
create policy busaf_contenus_storage_upload_own
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'busaf-contenus-prives'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and (storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  and busaf_private.user_owns_busaf_product(((storage.foldername(name))[2])::uuid, null)
);

drop policy if exists busaf_contenus_vendeur_insert on public.busaf_contenus_produits;
create policy busaf_contenus_vendeur_insert
on public.busaf_contenus_produits
for insert
to authenticated
with check (
  vendeur_user_id = (select auth.uid())
  and storage_path like ((select auth.uid())::text || '/' || produit_id::text || '/%')
  and busaf_private.user_owns_busaf_product(produit_id, vendeur_profil_id)
);
