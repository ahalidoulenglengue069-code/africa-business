-- BuSAF official certificate rules. The rule payload is also stored in public.busaf_regles_attestations.
create table if not exists public.busaf_regles_attestations (
  id boolean primary key default true check (id = true),
  regles jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.busaf_regles_attestations enable row level security;
revoke all on table public.busaf_regles_attestations from anon, authenticated;
grant select on table public.busaf_regles_attestations to authenticated;
drop policy if exists "Membres consultent les règles des attestations" on public.busaf_regles_attestations;
create policy "Membres consultent les règles des attestations"
on public.busaf_regles_attestations for select
to authenticated
using (true);
