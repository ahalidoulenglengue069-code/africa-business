-- BuSAF: droits complets du fondateur et frais physiques réservés aux membres.
create or replace function busaf_private.creer_demande_frais_boutique()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public
as $function$
declare v_role text; v_reference text; v_fee numeric(14,2);
begin
  if lower(trim(coalesce(new.type_produit, ''))) <> 'physical' then return new; end if;
  select lower(trim(coalesce(p.role, ''))) into v_role
  from public.profils_busaf p where p.id = new.createur_id limit 1;
  if v_role = 'fondateur' then return new; end if;
  v_reference := 'BUSAF-BOUTIQUE-' || upper(replace(gen_random_uuid()::text, '-', ''));
  v_fee := ceil(coalesce(new.prix, 0) * 0.05);
  insert into public.busaf_boutique_publications
    (profil_id, produit_id, reference, prix_produit, taux_frais, frais_publication, statut)
  values (new.createur_id, new.id, v_reference, new.prix, 5.00, v_fee, 'configuration_requise');
  return new;
end;
$function$;

create or replace function busaf_private.proteger_publication_physique()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public
as $function$
declare v_role text;
begin
  if lower(trim(coalesce(new.type_produit, ''))) <> 'physical' then return new; end if;
  select lower(trim(coalesce(p.role, ''))) into v_role
  from public.profils_busaf p where p.id = new.createur_id limit 1;
  if v_role = 'fondateur' then return new; end if;
  if tg_op = 'INSERT' then
    new.archived_at := coalesce(new.archived_at, now());
  elsif old.archived_at is not null and new.archived_at is null
    and coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Publication physique interdite : les frais de 5%% doivent être confirmés.';
  end if;
  return new;
end;
$function$;

drop policy if exists fondateur_ajoute_tout_type_produit on public.produits;
create policy fondateur_ajoute_tout_type_produit on public.produits
for insert to authenticated
with check (exists (
  select 1 from public.profils_busaf p
  where p.id = produits.createur_id and p.user_id = (select auth.uid())
    and lower(trim(coalesce(p.role, ''))) = 'fondateur'
));

drop policy if exists fondateur_modifie_tout_type_produit on public.produits;
create policy fondateur_modifie_tout_type_produit on public.produits
for update to authenticated
using (exists (
  select 1 from public.profils_busaf p
  where p.id = produits.createur_id and p.user_id = (select auth.uid())
    and lower(trim(coalesce(p.role, ''))) = 'fondateur'
))
with check (exists (
  select 1 from public.profils_busaf p
  where p.id = produits.createur_id and p.user_id = (select auth.uid())
    and lower(trim(coalesce(p.role, ''))) = 'fondateur'
));
