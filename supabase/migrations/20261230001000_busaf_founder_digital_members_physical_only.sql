-- BuSAF: the founder publishes digital products only; members/partners publish physical products only.
create or replace function busaf_private.enforce_member_physical_products()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $function$
declare
  v_role text;
begin
  if (select auth.uid()) is null then
    return new;
  end if;

  select lower(trim(coalesce(p.role, '')))
    into v_role
  from public.profils_busaf p
  where p.id = new.createur_id
    and p.user_id = (select auth.uid())
  limit 1;

  if v_role is null then
    raise exception 'Profil BuSAF propriétaire invalide pour cette session.'
      using errcode = '42501';
  end if;

  if v_role = 'fondateur'
     and lower(trim(coalesce(new.type_produit, ''))) <> 'digital' then
    raise exception 'Règle BuSAF : le fondateur peut publier uniquement des produits numériques.'
      using errcode = '42501';
  end if;

  if v_role <> 'fondateur'
     and lower(trim(coalesce(new.type_produit, ''))) <> 'physical' then
    raise exception 'Règle BuSAF : les membres et Partners peuvent publier uniquement des produits physiques dans leur Boutique.'
      using errcode = '42501';
  end if;

  return new;
end;
$function$;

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
          (lower(trim(coalesce(p.role, ''))) = 'fondateur'
            and lower(trim(coalesce(pr.type_produit, ''))) = 'digital')
          or
          (lower(trim(coalesce(p.role, ''))) <> 'fondateur'
            and lower(trim(coalesce(pr.type_produit, ''))) = 'physical')
        )
    );
$function$;

drop trigger if exists busaf_member_physical_products_only on public.produits;
create trigger busaf_member_physical_products_only
before insert or update of type_produit, createur_id
on public.produits
for each row
execute function busaf_private.enforce_member_physical_products();
