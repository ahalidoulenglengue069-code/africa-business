create table if not exists public.busaf_epay_sessions (
  id uuid primary key default gen_random_uuid(),
  type_operation text not null check (type_operation in ('vente','depot','publication')),
  reference_interne text not null,
  merchant_order_id text not null unique,
  session_id text unique,
  payment_reference text,
  montant numeric(14,2) not null check (montant > 0),
  devise text not null default 'XOF' check (devise = 'XOF'),
  statut text not null default 'initialisation' check (statut in ('initialisation','PENDING','COMPLETED','FAILED','EXPIRED','ERREUR_VERIFICATION')),
  checkout_url text,
  expires_at timestamptz,
  payload_verifie jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  confirme_le timestamptz
);
create index if not exists busaf_epay_sessions_reference_idx
  on public.busaf_epay_sessions(type_operation, reference_interne);
create index if not exists busaf_epay_sessions_status_idx
  on public.busaf_epay_sessions(statut, created_at desc);
alter table public.busaf_epay_sessions enable row level security;
revoke all on public.busaf_epay_sessions from anon, authenticated;
grant all on public.busaf_epay_sessions to service_role;
