create or replace function public.busaf_mes_sessions()
returns table (session_id uuid, created_at timestamptz, updated_at timestamptz, refreshed_at timestamp without time zone, user_agent text, ip_address text, assurance_level text, is_current boolean)
language sql stable security definer set search_path = pg_catalog, auth
as $function$
  select s.id, s.created_at, s.updated_at, s.refreshed_at, s.user_agent, s.ip::text, s.aal::text,
         (s.id = nullif(auth.jwt()->>'session_id', '')::uuid)
  from auth.sessions s
  where s.user_id = (select auth.uid()) and (s.not_after is null or s.not_after > now())
  order by s.updated_at desc nulls last, s.created_at desc;
$function$;
revoke all on function public.busaf_mes_sessions() from public;
revoke all on function public.busaf_mes_sessions() from anon;
grant execute on function public.busaf_mes_sessions() to authenticated;