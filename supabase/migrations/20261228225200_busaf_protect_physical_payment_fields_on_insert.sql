create or replace function public.busaf_proteger_confirmation_commande_physique()
returns trigger language plpgsql set search_path=pg_catalog,public,auth as $$
begin
 if coalesce(auth.role(),'') <> 'service_role' then
  if (tg_op='INSERT' and (new.paiement_confirme_le is not null or new.reference_paiement is not null))
     or (tg_op='UPDATE' and (
       new.paiement_confirme_le is distinct from old.paiement_confirme_le
       or new.reference_paiement is distinct from old.reference_paiement
     )) then
   raise exception 'Les informations de confirmation de paiement physique sont réservées au serveur BuSAF.'
    using errcode='42501';
  end if;
 end if;
 return new;
end;
$$;
drop trigger if exists busaf_proteger_confirmation_commande_physique on public.commandes_boutique;
create trigger busaf_proteger_confirmation_commande_physique
before insert or update on public.commandes_boutique
for each row execute function public.busaf_proteger_confirmation_commande_physique();