-- Editor links: a page where a venue plan and its seating can be edited and saved
-- without a Layovr login. The link itself is the credential (HMAC of the id with the
-- server secret, so it can be shown again); it stops working when it expires, is
-- revoked, or the API key / user that made it is revoked or removed.
create table edit_links (
  id            text primary key,
  venue_id      text not null references venues(id) on delete cascade,
  partner_id    text not null references partners(id) on delete cascade,
  key_id        text references api_keys(id) on delete cascade,
  user_id       text references partner_users(id) on delete cascade,
  created_by    text not null,
  -- Sites allowed to show the editor in an iframe, e.g. ["https://tickets.example.com"].
  embed_origins jsonb not null default '[]',
  expires_at    timestamptz not null,
  revoked_at    timestamptz,
  last_used_at  timestamptz,
  created_at    timestamptz not null default now()
);
create index edit_links_venue on edit_links(venue_id);

-- Saves made through a link are audited as the key or user that made it.
alter table api_audit drop constraint api_audit_channel_check;
alter table api_audit add constraint api_audit_channel_check check (channel in ('api', 'mcp', 'dashboard', 'link'));
