-- Hooklens schema: endpoints receive events, events retry into a target URL.
create extension if not exists pgcrypto;

create table if not exists endpoints (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  name text not null check (length(name) between 1 and 120),
  secret text,
  target_url text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists events (
  id uuid primary key default gen_random_uuid(),
  endpoint_id uuid not null references endpoints(id) on delete cascade,
  dedupe_key text not null,
  method text not null default 'POST',
  headers jsonb not null,
  body text not null,
  body_sha256 text not null,
  signature_ok boolean,
  status text not null default 'pending' check (status in ('pending', 'delivered', 'dead')),
  attempts int not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz,
  received_at timestamptz not null default now(),
  unique (endpoint_id, dedupe_key)
);

create index if not exists events_due_idx on events (next_attempt_at) where status = 'pending';
create index if not exists events_endpoint_idx on events (endpoint_id, received_at desc);

create table if not exists attempts (
  id bigserial primary key,
  event_id uuid not null references events(id) on delete cascade,
  attempt_no int not null,
  status_code int,
  error text,
  duration_ms int,
  attempted_at timestamptz not null default now()
);

create index if not exists attempts_event_idx on attempts (event_id, attempt_no);
