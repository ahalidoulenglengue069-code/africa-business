-- Expose only public metadata (never storage paths or signed URLs) for media
-- attached to both digital-market and published physical-boutique products.
create or replace function public.busaf_marche_contenus_resume(p_produit_ids uuid[])
returns table(produit_id uuid, titre text, type_contenu text, mime_type text)
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select c.produit_id, c.titre, c.type_contenu, c.mime_type
  from public.busaf_contenus_produits c
  join public.produits p on p.id = c.produit_id
  where p.id = any(coalesce(p_produit_ids, '{}'::uuid[]))
    and lower(coalesce(p.type_produit,'')) in ('digital','physical')
    and p.archived_at is null;
$function$;

revoke all on function public.busaf_marche_contenus_resume(uuid[]) from public;
grant execute on function public.busaf_marche_contenus_resume(uuid[]) to anon, authenticated;
