create schema if not exists busaf_private;

create table if not exists busaf_private.ui_presets (
  preset_key text primary key,
  config jsonb not null,
  updated_at timestamptz not null default now()
);

revoke all on table busaf_private.ui_presets from public, anon, authenticated;

insert into busaf_private.ui_presets (preset_key, config, updated_at)
values (
  'market_product_cards_v1',
  '{"layout":"two-columns-mobile-three-columns-wide","image_position":"top","image_ratio":"1.15:1","image_fit":"cover","compact_spacing":true,"inspiration":"AliExpress","scope":"BuSAF market cards"}'::jsonb,
  now()
)
on conflict (preset_key) do update
set config = excluded.config, updated_at = now();
