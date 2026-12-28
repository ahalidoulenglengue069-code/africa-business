drop policy if exists busaf_contenus_vendeur_update on public.busaf_contenus_produits;
create policy busaf_contenus_vendeur_update on public.busaf_contenus_produits
for update to authenticated
using (vendeur_user_id=(select auth.uid()))
with check (vendeur_user_id=(select auth.uid()) and exists (
 select 1 from public.profils_busaf p join public.produits pr on pr.createur_id=p.id
 where p.user_id=(select auth.uid()) and p.id=vendeur_profil_id and pr.id=produit_id
 and lower(coalesce(pr.type_produit,'')) in ('digital','physical')
));
