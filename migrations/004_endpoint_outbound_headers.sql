-- Delivery needs static headers (an API key, a signature scheme) that come from
-- the endpoint, not from the sender.
alter table endpoints add column if not exists outbound_headers jsonb not null default '{}'::jsonb;
