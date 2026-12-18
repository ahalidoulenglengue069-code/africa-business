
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
  if coalesce(jsonb_typeof(p_reponses),'') <> 'array' then
    raise exception using errcode='22023', message='Les cinq réponses sont obligatoires.';
  end if;
  if jsonb_array_length(p_reponses) <> 5 or p_reponses <> v_expected then
    raise exception using errcode='22023', message='FORMATION_FAILED: les cinq réponses ne sont pas toutes correctes.';
  end if;

  select * into v_existing from public.busaf_formation_progress where user_id=v_uid;
  if found
     and coalesce(v_existing.modules_valides,'{}'::smallint[]) @> array[0,1,2,3,4]::smallint[]
     and nullif(trim(coalesce(v_existing.certificate_path,'')), '') is not null
     and exists (select 1 from storage.objects o where o.bucket_id='attestations-busaf' and o.name=v_existing.certificate_path) then
    return jsonb_build_object('success',true,'already_validated',true,'certificate_path',v_existing.certificate_path,'certificate_ref',v_existing.certificate_ref);
  end if;

  if nullif(trim(coalesce(p_certificate_path,'')), '') is null
     or split_part(p_certificate_path,'/',1) <> v_uid::text
     or not exists (select 1 from storage.objects o where o.bucket_id='attestations-busaf' and o.name=p_certificate_path) then
    raise exception using errcode='22023', message='Le fichier de l’attestation de formation est introuvable.';
  end if;

  insert into public.busaf_formation_progress(user_id,modules_valides,certificate_path,certificate_ref,certificate_created_at,updated_at)
  values(v_uid,array[0,1,2,3,4]::smallint[],p_certificate_path,nullif(trim(coalesce(p_certificate_ref,'')),''),now(),now())
  on conflict(user_id) do update set
    modules_valides=excluded.modules_valides,
    certificate_path=excluded.certificate_path,
    certificate_ref=excluded.certificate_ref,
    certificate_created_at=coalesce(public.busaf_formation_progress.certificate_created_at,now()),
    updated_at=now();

  return jsonb_build_object('success',true,'already_validated',false,'certificate_path',p_certificate_path,'certificate_ref',p_certificate_ref);
end;
$$;
revoke all on function public.busaf_valider_formation(jsonb,text,text) from public, anon;
grant execute on function public.busaf_valider_formation(jsonb,text,text) to authenticated;

create or replace function public.busaf_exiger_formation_avant_achat()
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
  select lower(coalesce(p.type_produit,'')) into v_type from public.produits p where p.id=new.produit_id;
  if v_type <> 'digital' then return new; end if;
  select pb.user_id into v_user_id from public.profils_busaf pb where pb.id=new.acheteur_id;
  if v_user_id is null then
    raise exception using errcode='42501', message='FORMATION_REQUIRED: profil acheteur introuvable.';
  end if;
  select fp.modules_valides,fp.certificate_path into v_modules,v_certificate_path
  from public.busaf_formation_progress fp where fp.user_id=v_user_id;
  if coalesce(v_modules,'{}'::smallint[]) @> array[0,1,2,3,4]::smallint[] is false
     or nullif(trim(coalesce(v_certificate_path,'')),'') is null
     or not exists(select 1 from storage.objects o where o.bucket_id='attestations-busaf' and o.name=v_certificate_path) then
    raise exception using errcode='42501', message='FORMATION_REQUIRED: les cinq réponses et l’attestation BuSAF sont obligatoires avant tout achat.';
  end if;
  return new;
end;
$$;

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
  select lower(coalesce(p.type_produit,'')) into v_type from public.produits p where p.id=new.produit_id;
  if v_type <> 'digital' then return new; end if;
  select pb.user_id into v_user_id from public.profils_busaf pb where pb.id=new.vendeur_id;
  if v_user_id is null then
    raise exception using errcode='42501', message='FORMATION_REQUIRED: profil vendeur introuvable.';
  end if;
  select fp.modules_valides,fp.certificate_path into v_modules,v_certificate_path
  from public.busaf_formation_progress fp where fp.user_id=v_user_id;
  if coalesce(v_modules,'{}'::smallint[]) @> array[0,1,2,3,4]::smallint[] is false
     or nullif(trim(coalesce(v_certificate_path,'')),'') is null
     or not exists(select 1 from storage.objects o where o.bucket_id='attestations-busaf' and o.name=v_certificate_path) then
    raise exception using errcode='42501', message='FORMATION_REQUIRED: les cinq réponses et l’attestation BuSAF sont obligatoires avant toute revente.';
  end if;
  return new;
end;
$$;
