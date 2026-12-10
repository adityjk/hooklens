-- Manual replay keeps provenance: a replayed event points at the row it came from.
alter table events
  add column if not exists replayed_from uuid references events(id) on delete set null;

create index if not exists events_replayed_from_idx on events (replayed_from);
