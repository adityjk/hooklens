-- Delivery debugging needs the receiver's reply, not just its status code.
alter table attempts add column if not exists response_body text;
