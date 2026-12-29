create or replace function public.busaf_fondateur_sessions()
returns table (session_id uuid,user_id uuid,nom_complet text,email text,role text,created_at timestamptz,updated_at timestamptz,refreshed_at timestamp without time zone,user_agent text,ip_address text,assurance_level text)
language plpgsql stable security definer
set search_path = pg_catalog, public, auth
as $function$
begin
  if not exists (select 1 from public.profils_busaf p where p.user_id=(select auth.uid()) and lower(coalesce(p.role,''))='fondateur') then
    raise exception 'Accès réservé au fondateur BuSAF.' using errcode='42501';
  end if;
  return query
  select s.id,s.user_id,coalesce(p.nom_complet,'Membre BuSAF'),u.email::text,coalesce(p.role,'membre'),
         s.created_at,s.updated_at,s.refreshed_at,s.user_agent,s.ip::text,s.aal::text
  from auth.sessions s
  left join public.profils_busaf p on p.user_id=s.user_id
  left join auth.users u on u.id=s.user_id
  where s.not_after is null or s.not_after>now()
  order by s.refreshed_at desc nulls last,s.updated_at desc nulls last,s.created_at desc;
end;
$function$;
revoke all on function public.busaf_fondateur_sessions() from public,anon;
grant execute on function public.busaf_fondateur_sessions() to authenticated;

create or replace function public.busaf_fondateur_deconnecter_membre(p_user_id uuid)
returns integer language plpgsql security definer
set search_path = pg_catalog, public, auth
as $function$
declare deleted_count integer;
begin
  if not exists (select 1 from public.profils_busaf p where p.user_id=(select auth.uid()) and lower(coalesce(p.role,''))='fondateur') then
    raise exception 'Accès réservé au fondateur BuSAF.' using errcode='42501';
  end if;
  if p_user_id is null or p_user_id=(select auth.uid()) then raise exception 'Compte cible invalide ou protégé.'; end if;
  delete from auth.sessions where user_id=p_user_id;
  get diagnostics deleted_count=row_count;
  return deleted_count;
end;
$function$;
revoke all on function public.busaf_fondateur_deconnecter_membre(uuid) from public,anon;
grant execute on function public.busaf_fondateur_deconnecter_membre(uuid) to authenticated;
