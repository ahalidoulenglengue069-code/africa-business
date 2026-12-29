drop policy if exists busaf_produits_select_own_for_media on public.produits;
create policy busaf_produits_select_own_for_media
on public.produits
for select
to authenticated
using (busaf_private.user_owns_busaf_product(id, null));
