alter table public.produits
  add column if not exists prix_promotionnel numeric,
  add column if not exists promotion_active boolean not null default false,
  add column if not exists promotion_debut timestamptz,
  add column if not exists promotion_fin timestamptz;

alter table public.produits
  add constraint produits_prix_promotionnel_valid
  check (prix_promotionnel is null or prix_promotionnel > 0) not valid;

alter table public.produits
  add constraint produits_promotion_dates_valid
  check (promotion_debut is null or promotion_fin is null or promotion_debut < promotion_fin) not valid;
