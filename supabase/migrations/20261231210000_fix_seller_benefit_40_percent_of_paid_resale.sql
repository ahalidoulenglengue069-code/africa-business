CREATE OR REPLACE FUNCTION public.busaf_confirmer_revente(p_revente_id uuid, p_confirmer boolean, p_reference_paiement text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_revente public.busaf_reventes%rowtype;
  v_admin uuid;
  v_benefice numeric := 0;
  v_benefice_unitaire numeric;
  v_commission_parrain numeric := 0;
  v_parrain uuid;
  v_taux_benefice numeric := 40;
  v_type_benefice text := 'benefice_vendeur_40';
  v_reference text := btrim(coalesce(p_reference_paiement,''));
begin
  if auth.uid() is null or not public.busaf_est_fondateur() then
    raise exception 'Action réservée au fondateur';
  end if;
  v_admin := public.mon_profil_busaf_id();
  select * into v_revente from public.busaf_reventes where id = p_revente_id for update;
  if not found then raise exception 'Revente introuvable'; end if;
  if v_revente.statut <> 'en_attente' then raise exception 'Cette revente a déjà été traitée'; end if;
  if p_confirmer then
    if length(v_reference) < 4 or length(v_reference) > 160 then
      raise exception 'La référence du paiement reçu est obligatoire (4 à 160 caractères).';
    end if;
    if exists (select 1 from public.busaf_reventes r where lower(btrim(r.reference_paiement)) = lower(v_reference) and r.id <> p_revente_id) then
      raise exception 'Cette référence de paiement est déjà utilisée.';
    end if;
    update public.busaf_depot_vente set quantite = quantite - v_revente.quantite, updated_at = now()
      where proprietaire_id = v_revente.vendeur_id and produit_id = v_revente.produit_id and quantite >= v_revente.quantite;
    if not found then raise exception 'Stock insuffisant : revente non confirmée'; end if;
    update public.busaf_reventes set statut = 'confirmee', reference_paiement = v_reference,
      mode_verification = 'manuelle', confirme_par = v_admin, confirme_le = now() where id = p_revente_id;

    -- 40 % du montant réellement payé : promotion comprise lorsqu'elle est appliquée.
    v_benefice_unitaire := case when coalesce(v_revente.quantite,0) > 0
      then round(coalesce(v_revente.montant,0) / v_revente.quantite,2) else 0 end;
    v_benefice := round(greatest(coalesce(v_revente.montant,0),0) * 0.40,2);
    v_taux_benefice := 40;
    v_type_benefice := 'benefice_vendeur_40';
    if v_benefice > 0 then
      insert into public.busaf_commissions (revente_id,beneficiaire_id,type_commission,taux,montant,statut)
      values (p_revente_id,v_revente.vendeur_id,v_type_benefice,v_taux_benefice,v_benefice,'confirmee')
      on conflict (revente_id,beneficiaire_id,type_commission) where revente_id is not null do nothing;
    end if;
    select parrain_id into v_parrain from public.profils_busaf where id = v_revente.vendeur_id;
    v_commission_parrain := round(v_revente.montant * 0.07,2);
    if v_parrain is not null and v_parrain <> v_revente.vendeur_id and v_commission_parrain > 0 then
      insert into public.busaf_commissions (revente_id,beneficiaire_id,type_commission,taux,montant,statut)
      values (p_revente_id,v_parrain,'parrain_direct_7',7,v_commission_parrain,'confirmee')
      on conflict (revente_id,beneficiaire_id,type_commission) where revente_id is not null do nothing;
    else v_commission_parrain := 0;
    end if;
  else
    update public.busaf_reventes set statut = 'refusee', confirme_par = v_admin, confirme_le = now() where id = p_revente_id;
  end if;
  return jsonb_build_object('id',p_revente_id,'statut',case when p_confirmer then 'confirmee' else 'refusee' end,
    'mode_verification',case when p_confirmer then 'manuelle' else null end,
    'reference_paiement',case when p_confirmer then v_reference else null end,
    'taux_benefice',case when p_confirmer then v_taux_benefice else 0 end,
    'benefice_vendeur',case when p_confirmer then v_benefice else 0 end,
    'benefice_unitaire',case when p_confirmer then v_benefice_unitaire else null end,
    'commission_parrain',case when p_confirmer then v_commission_parrain else 0 end);
end;
$function$;