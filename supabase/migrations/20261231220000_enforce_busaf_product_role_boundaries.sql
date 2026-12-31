-- BuSAF product role boundaries.
-- Founder: digital Market products only.
-- Members and Partners: physical products in their own boutiques only.
-- This migration changes policies only; it does not update or delete product rows.

drop policy if exists "fondateur_ajoute_tout_type_produit" on public.produits;
drop policy if exists "fondateur_modifie_tout_type_produit" on public.produits;

drop policy if exists "busaf_boutiques_physical_insert_own" on public.produits;
create policy "busaf_boutiques_physical_insert_own"
on public.produits
for insert
to authenticated
with check (
  lower(coalesce(type_produit, '')) = 'physical'
  and exists (
    select 1
    from public.profils_busaf p
    where p.id = produits.createur_id
      and p.user_id = (select auth.uid())
      and lower(trim(coalesce(p.role, ''))) in ('membre', 'partner')
  )
);

drop policy if exists "busaf_boutiques_physical_update_own" on public.produits;
create policy "busaf_boutiques_physical_update_own"
on public.produits
for update
to authenticated
using (
  lower(coalesce(type_produit, '')) = 'physical'
  and exists (
    select 1
    from public.profils_busaf p
    where p.id = produits.createur_id
      and p.user_id = (select auth.uid())
      and lower(trim(coalesce(p.role, ''))) in ('membre', 'partner')
  )
)
with check (
  lower(coalesce(type_produit, '')) = 'physical'
  and exists (
    select 1
    from public.profils_busaf p
    where p.id = produits.createur_id
      and p.user_id = (select auth.uid())
      and lower(trim(coalesce(p.role, ''))) in ('membre', 'partner')
  )
);

drop policy if exists "busaf_boutiques_physical_delete_own" on public.produits;
create policy "busaf_boutiques_physical_delete_own"
on public.produits
for delete
to authenticated
using (
  lower(coalesce(type_produit, '')) = 'physical'
  and exists (
    select 1
    from public.profils_busaf p
    where p.id = produits.createur_id
      and p.user_id = (select auth.uid())
      and lower(trim(coalesce(p.role, ''))) in ('membre', 'partner')
  )
);

drop policy if exists "fondateur_supprime_produit_marche" on public.produits;
create policy "fondateur_supprime_produit_marche"
on public.produits
for delete
to authenticated
using (
  lower(coalesce(type_produit, '')) = 'digital'
  and exists (
    select 1
    from public.profils_busaf p
    where p.user_id = (select auth.uid())
      and lower(trim(coalesce(p.role, ''))) = 'fondateur'
  )
);
