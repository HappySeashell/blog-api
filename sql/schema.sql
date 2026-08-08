-- Reviewable schema for the protected POST /api/setup/init operation.
-- Deliberately contains no reference to the existing wl_* tables.
create extension if not exists pgcrypto;

create table if not exists momentide_users (
  id uuid primary key default gen_random_uuid(), username text not null unique,
  password_hash text not null, password_salt text not null,
  attributes jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists momentide_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references momentide_users(id) on delete cascade,
  token_hash text not null unique, expires_at timestamptz not null,
  revoked_at timestamptz, created_at timestamptz not null default now()
);
create table if not exists momentide_talks (
  id uuid primary key default gen_random_uuid(), object_id text not null unique,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  hidden_at timestamptz
);
create table if not exists momentide_comments (
  id uuid primary key default gen_random_uuid(), object_id text not null unique,
  talk_object_id text not null references momentide_talks(object_id),
  data jsonb not null default '{}'::jsonb, idempotency_key text unique,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  hidden_at timestamptz
);
create table if not exists momentide_comment_rate_limits (
  id bigserial primary key, ip_hash text not null, created_at timestamptz not null default now()
);
create index if not exists momentide_rate_ip_time on momentide_comment_rate_limits(ip_hash, created_at desc);
create table if not exists momentide_setup_state (
  singleton boolean primary key default true check (singleton),
  setup_locked boolean not null default false, completed_at timestamptz
);
insert into momentide_setup_state(singleton) values(true) on conflict do nothing;

alter table momentide_users enable row level security;
alter table momentide_sessions enable row level security;
alter table momentide_talks enable row level security;
alter table momentide_comments enable row level security;
alter table momentide_comment_rate_limits enable row level security;
alter table momentide_setup_state enable row level security;
revoke all on momentide_users, momentide_sessions, momentide_talks, momentide_comments,
  momentide_comment_rate_limits, momentide_setup_state from anon, authenticated;
revoke all on sequence momentide_comment_rate_limits_id_seq from anon, authenticated;
