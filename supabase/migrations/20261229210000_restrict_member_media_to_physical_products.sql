create or replace function busaf_private.user_owns_busaf_product(
  p_product_id uuid,
  p_profile_id uuid default null
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $function$
  select
    (select auth.uid()) is not null
    and exists (
      select 1
      from public.produits pr
      join public.profils_busaf p on p.id = pr.createur_id
      where pr.id = p_product_id
        and p.user_id = (select auth.uid())
        and (p_profile_id is null or p.id = p_profile_id)
        and (
          lower(trim(coalesce(p.role, ''))) = 'fondateur'
          or lower(coalesce(pr.type_produit, '')) = 'physical'
        )
    );
$function$;
