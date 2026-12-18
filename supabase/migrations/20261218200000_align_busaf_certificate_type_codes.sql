-- Correct the existing type_attestation constraint codes without changing the table schema.

-- Aligner les valeurs métier sur la contrainte déjà présente dans la table.
drop index if exists public.busaf_attestations_user_type_period_uq;

create or replace function public.busaf_enregistrer_attestation_commerciale(
  p_type_attestation text,
  p_periode text,
  p_storage_path text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_profile_id uuid;
  v_total bigint;
  v_months jsonb;
  v_ref text;
  v_row public.busaf_attestations_commerciales%rowtype;
begin
  if v_uid is null then
    raise exception using errcode='42501', message='Connexion requise.';
  end if;
  select id into v_profile_id from public.profils_busaf where user_id=v_uid limit 1;
  if v_profile_id is null then
    raise exception using errcode='P0002', message='Profil BuSAF introuvable.';
  end if;
  select s.ventes_total,s.mois_qualifies into v_total,v_months
  from public.busaf_stats_attestations_commerciales(v_uid) s;

  if p_type_attestation='10_mensuelles' then
    if p_periode is null or not exists (
      select 1 from jsonb_array_elements(coalesce(v_months,'[]'::jsonb)) m
      where m->>'periode'=p_periode and coalesce((m->>'total')::bigint,0)>=10
    ) then
      raise exception using errcode='42501', message='Le seuil de 10 ventes confirmées pour cette période n’est pas atteint.';
    end if;
  elsif p_type_attestation='100_cumulees' then
    if coalesce(v_total,0)<100 or p_periode<>'CUMUL' then
      raise exception using errcode='42501', message='Le seuil cumulatif de 100 ventes confirmées n’est pas atteint.';
    end if;
  else
    raise exception using errcode='22023', message='Type d’attestation inconnu.';
  end if;

  if nullif(trim(coalesce(p_storage_path,'')), '') is null
     or split_part(p_storage_path,'/',1) <> v_uid::text
     or not exists (
       select 1 from storage.objects o
       where o.bucket_id='attestations-commerciales-busaf' and o.name=p_storage_path
     ) then
    raise exception using errcode='22023', message='Le fichier de l’attestation commerciale est introuvable.';
  end if;

  v_ref := 'BUSAF-COM-' || upper(replace(gen_random_uuid()::text,'-',''));
  insert into public.busaf_attestations_commerciales(
    user_id,profil_id,type_attestation,periode,ventes_confirmees,reference,storage_path
  ) values (
    v_uid,v_profile_id,p_type_attestation,p_periode,
    case when p_type_attestation='10_mensuelles' then 10 else 100 end,
    v_ref,p_storage_path
  )
  on conflict (user_id,type_attestation,periode) do nothing;

  select * into v_row from public.busaf_attestations_commerciales
  where user_id=v_uid and type_attestation=p_type_attestation and periode=p_periode limit 1;

  return jsonb_build_object(
    'id',v_row.id,'type_attestation',v_row.type_attestation,'periode',v_row.periode,
    'ventes_confirmees',v_row.ventes_confirmees,'reference',v_row.reference,
    'storage_path',v_row.storage_path,'created_at',v_row.created_at
  );
end;
$$;
revoke all on function public.busaf_enregistrer_attestation_commerciale(text,text,text) from public, anon;
grant execute on function public.busaf_enregistrer_attestation_commerciale(text,text,text) to authenticated;
