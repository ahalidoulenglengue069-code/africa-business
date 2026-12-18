-- BuSAF formation and certificate workflow
-- Applied to project hbfbocrodyfydvikxbql on 2026-12-18.

-- BuSAF: validation serveur de la formation et émission contrôlée des attestations.
create unique index if not exists busaf_attestations_user_type_period_uq
on public.busaf_attestations_commerciales(user_id, type_attestation, periode);

-- Chaque membre peut déposer et lire ses propres attestations dans les deux buckets privés.
drop policy if exists busaf_formation_cert_insert_own on storage.objects;
create policy busaf_formation_cert_insert_own on storage.objects
for insert to authenticated
with check (
  bucket_id = 'attestations-busaf'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);
drop policy if exists busaf_formation_cert_read_own on storage.objects;
create policy busaf_formation_cert_read_own on storage.objects
for select to authenticated
using (
  bucket_id = 'attestations-busaf'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);
drop policy if exists busaf_commercial_cert_insert_own on storage.objects;
create policy busaf_commercial_cert_insert_own on storage.objects
for insert to authenticated
with check (
  bucket_id = 'attestations-commerciales-busaf'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);
drop policy if exists busaf_commercial_cert_read_own on storage.objects;
create policy busaf_commercial_cert_read_own on storage.objects
for select to authenticated
using (
  bucket_id = 'attestations-commerciales-busaf'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create or replace function public.busaf_valider_formation(
  p_reponses jsonb,
  p_certificate_path text,
  p_certificate_ref text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_existing public.busaf_formation_progress%rowtype;
  v_expected jsonb := '[0,1,0,0,0]'::jsonb;
begin
  if v_uid is null then
    raise exception using errcode='42501', message='Connexion requise.';
  end if;

  if jsonb_typeof(p_reponses) <> 'array' or jsonb_array_length(p_reponses) <> 5
     or p_reponses <> v_expected then
    raise exception using errcode='22023', message='FORMATION_FAILED: les cinq réponses ne sont pas toutes correctes.';
  end if;

  select * into v_existing
  from public.busaf_formation_progress
  where user_id = v_uid;

  if found
     and coalesce(v_existing.modules_valides, '{}'::smallint[]) @> array[0,1,2,3,4]::smallint[]
     and nullif(trim(coalesce(v_existing.certificate_path,'')), '') is not null
     and exists (
       select 1 from storage.objects o
       where o.bucket_id='attestations-busaf' and o.name=v_existing.certificate_path
     ) then
    return jsonb_build_object(
      'success',true,'already_validated',true,
      'certificate_path',v_existing.certificate_path,
      'certificate_ref',v_existing.certificate_ref
    );
  end if;

  if nullif(trim(coalesce(p_certificate_path,'')), '') is null
     or split_part(p_certificate_path,'/',1) <> v_uid::text
     or not exists (
       select 1 from storage.objects o
       where o.bucket_id='attestations-busaf' and o.name=p_certificate_path
     ) then
    raise exception using errcode='22023', message='Le fichier de l’attestation de formation est introuvable.';
  end if;

  insert into public.busaf_formation_progress(
    user_id, modules_valides, certificate_path, certificate_ref, certificate_created_at, updated_at
  ) values (
    v_uid, array[0,1,2,3,4]::smallint[], p_certificate_path,
    nullif(trim(coalesce(p_certificate_ref,'')),''), now(), now()
  )
  on conflict (user_id) do update set
    modules_valides=excluded.modules_valides,
    certificate_path=excluded.certificate_path,
    certificate_ref=excluded.certificate_ref,
    certificate_created_at=coalesce(public.busaf_formation_progress.certificate_created_at, now()),
    updated_at=now();

  return jsonb_build_object(
    'success',true,'already_validated',false,
    'certificate_path',p_certificate_path,
    'certificate_ref',p_certificate_ref
  );
end;
$$;
revoke all on function public.busaf_valider_formation(jsonb,text,text) from public, anon;
grant execute on function public.busaf_valider_formation(jsonb,text,text) to authenticated;

create or replace function public.busaf_mes_stats_attestations()
returns table(ventes_total bigint, ventes_mois bigint, periode_mois text, mois_qualifies jsonb)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception using errcode='42501', message='Connexion requise.';
  end if;
  return query
  select s.ventes_total,s.ventes_mois,s.periode_mois,s.mois_qualifies
  from public.busaf_stats_attestations_commerciales(auth.uid()) s;
end;
$$;
revoke all on function public.busaf_mes_stats_attestations() from public, anon;
grant execute on function public.busaf_mes_stats_attestations() to authenticated;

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

  if p_type_attestation='VENTES_10_MOIS' then
    if p_periode is null or not exists (
      select 1 from jsonb_array_elements(coalesce(v_months,'[]'::jsonb)) m
      where m->>'periode'=p_periode and coalesce((m->>'total')::bigint,0)>=10
    ) then
      raise exception using errcode='42501', message='Le seuil de 10 ventes confirmées pour cette période n’est pas atteint.';
    end if;
  elsif p_type_attestation='VENTES_100_TOTAL' then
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
    case when p_type_attestation='VENTES_10_MOIS' then 10 else 100 end,
    v_ref,p_storage_path
  )
  on conflict (user_id,type_attestation,periode) do nothing;

  select * into v_row
  from public.busaf_attestations_commerciales
  where user_id=v_uid and type_attestation=p_type_attestation and periode=p_periode
  limit 1;

  return jsonb_build_object(
    'id',v_row.id,'type_attestation',v_row.type_attestation,'periode',v_row.periode,
    'ventes_confirmees',v_row.ventes_confirmees,'reference',v_row.reference,
    'storage_path',v_row.storage_path,'created_at',v_row.created_at
  );
end;
$$;
revoke all on function public.busaf_enregistrer_attestation_commerciale(text,text,text) from public, anon;
grant execute on function public.busaf_enregistrer_attestation_commerciale(text,text,text) to authenticated;

create or replace function public.busaf_exiger_formation_avant_revente()
returns trigger
language plpgsql
security definer
set search_path = 'public','pg_temp'
as $$
declare
  v_type text;
  v_user_id uuid;
  v_modules smallint[];
  v_certificate_path text;
begin
  select lower(coalesce(p.type_produit,'')) into v_type
  from public.produits p where p.id=new.produit_id;
  if v_type <> 'digital' then return new; end if;

  select pb.user_id into v_user_id
  from public.profils_busaf pb where pb.id=new.vendeur_id;
  if v_user_id is null then
    raise exception using errcode='42501', message='FORMATION_REQUIRED: profil vendeur introuvable.';
  end if;

  select fp.modules_valides,fp.certificate_path into v_modules,v_certificate_path
  from public.busaf_formation_progress fp where fp.user_id=v_user_id;

  if coalesce(v_modules,'{}'::smallint[]) @> array[0,1,2,3,4]::smallint[] is false
     or nullif(trim(coalesce(v_certificate_path,'')),'') is null then
    raise exception using errcode='42501', message='FORMATION_REQUIRED: les cinq réponses et l’attestation BuSAF sont obligatoires avant toute revente.';
  end if;
  return new;
end;
$$;
drop trigger if exists zzzz_busaf_formation_gate_reventes on public.busaf_reventes;
create trigger zzzz_busaf_formation_gate_reventes
before insert on public.busaf_reventes
for each row execute function public.busaf_exiger_formation_avant_revente();
