-- A rotated secret stays valid for a day so a sender can switch on its own clock.
alter table endpoints add column if not exists previous_secret text;
alter table endpoints add column if not exists previous_secret_expires_at timestamptz;
