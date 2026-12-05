-- Year-End Awards Night: database schema for Supabase
-- Run this whole file once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- Safe to re-run: tables use IF NOT EXISTS and functions use CREATE OR REPLACE.
--
-- Security model
--   * The browser only ever uses the publishable (anon) key.
--   * No table can be read or written directly by the browser. Everything goes
--     through the SECURITY DEFINER functions below, which check the rules.
--   * The host is whoever holds the event's host key (created with the event).
--   * Ballots are tied to a random per-device token, so a name can only vote from
--     the device that first used it (the host can free a name up).
--   * The host can see nominations without nominators and vote totals only.

-- ---------------------------------------------------------------- tables
create table if not exists public.events (
  id         uuid primary key default gen_random_uuid(),
  data       jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.event_keys (
  event_id uuid primary key references public.events(id) on delete cascade,
  host_key text not null
);

create table if not exists public.participants (
  event_id uuid not null references public.events(id) on delete cascade,
  name     text not null,
  token    text not null,
  primary key (event_id, name)
);

create table if not exists public.nominations (
  id       bigint generated always as identity primary key,
  event_id uuid not null references public.events(id) on delete cascade,
  voter    text not null,
  cat      text not null,
  nominee  text not null,
  reason   text not null
);
create index if not exists nominations_event_idx on public.nominations(event_id, voter);

create table if not exists public.votes (
  event_id uuid not null references public.events(id) on delete cascade,
  voter    text not null,
  cat      text not null,
  choice   text not null,
  primary key (event_id, voter, cat)
);

-- Lock every table: RLS on, no policies, no direct grants.
alter table public.events       enable row level security;
alter table public.event_keys   enable row level security;
alter table public.participants enable row level security;
alter table public.nominations  enable row level security;
alter table public.votes        enable row level security;
revoke all on public.events, public.event_keys, public.participants, public.nominations, public.votes
  from anon, authenticated;

-- ---------------------------------------------------------------- internal helpers
create or replace function public._is_host(p_id uuid, p_key text)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (select 1 from event_keys where event_id = p_id and host_key = p_key);
$$;

create or replace function public._require_host(p_id uuid, p_key text)
returns void
language plpgsql stable security definer set search_path = public
as $$
begin
  if p_key is null or not public._is_host(p_id, p_key) then
    raise exception 'Only the host can do that';
  end if;
end;
$$;

create or replace function public._check_event_data(p_data jsonb)
returns void
language plpgsql immutable
as $$
begin
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'Invalid event data';
  end if;
  if octet_length(p_data::text) > 250000 then
    raise exception 'Event data is too large';
  end if;
end;
$$;

-- Binds a name to the device token that first used it.
create or replace function public._claim(p_id uuid, p_name text, p_token text)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_token text;
begin
  if p_token is null or length(p_token) < 16 then
    raise exception 'Missing device token. Reload the page and try again.';
  end if;
  select token into v_token from participants where event_id = p_id and name = p_name;
  if v_token is null then
    insert into participants(event_id, name, token) values (p_id, p_name, p_token);
  elsif v_token <> p_token then
    raise exception '% has already voted from another device. Ask the host to free up the name if this is a mistake.', p_name;
  end if;
end;
$$;

-- ---------------------------------------------------------------- public API
create or replace function public.create_event(p_data jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_id  uuid;
  v_key text;
begin
  perform public._check_event_data(p_data);
  insert into events(data) values (p_data) returning id into v_id;
  v_key := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into event_keys(event_id, host_key) values (v_id, v_key);
  return jsonb_build_object('id', v_id, 'host_key', v_key);
end;
$$;

create or replace function public.get_event(p_id uuid)
returns jsonb
language sql stable security definer set search_path = public
as $$
  select data from events where id = p_id;
$$;

create or replace function public.is_host(p_id uuid, p_key text)
returns boolean
language sql stable security definer set search_path = public
as $$
  select public._is_host(p_id, p_key);
$$;

create or replace function public.host_update_event(p_id uuid, p_key text, p_data jsonb)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  perform public._require_host(p_id, p_key);
  perform public._check_event_data(p_data);
  update events set data = p_data, updated_at = now() where id = p_id;
end;
$$;

create or replace function public.submit_nominations(p_id uuid, p_token text, p_voter text, p_items jsonb)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_data   jsonb;
  v_people jsonb;
  v_cat    text;
  v_item   jsonb;
  v_n      int := 0;
begin
  select data into v_data from events where id = p_id;
  if v_data is null then raise exception 'Awards night not found'; end if;
  if coalesce(v_data->>'stage', '') <> 'nominate' then raise exception 'Nominations are closed'; end if;
  v_people := coalesce(v_data->'people', '[]'::jsonb);
  if p_voter is null or not (v_people ? p_voter) then raise exception 'Pick your own name from the list first'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'object' then raise exception 'Invalid nominations'; end if;

  perform public._claim(p_id, p_voter, p_token);
  delete from nominations where event_id = p_id and voter = p_voter;

  for v_cat, v_item in select key, value from jsonb_each(p_items) loop
    if jsonb_typeof(v_item) = 'object'
       and exists (select 1 from jsonb_array_elements(coalesce(v_data->'categories', '[]'::jsonb)) c where c->>'id' = v_cat)
       and coalesce(v_item->>'nominee', '') <> ''
       and v_people ? (v_item->>'nominee')
       and v_item->>'nominee' <> p_voter
       and length(trim(coalesce(v_item->>'reason', ''))) between 1 and 140 then
      insert into nominations(event_id, voter, cat, nominee, reason)
      values (p_id, p_voter, v_cat, v_item->>'nominee', trim(v_item->>'reason'));
      v_n := v_n + 1;
    end if;
  end loop;
  if v_n = 0 then raise exception 'Nominate at least one colleague, with a reason'; end if;
end;
$$;

create or replace function public.submit_votes(p_id uuid, p_token text, p_voter text, p_items jsonb)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_data   jsonb;
  v_cat    text;
  v_choice text;
  v_n      int := 0;
begin
  select data into v_data from events where id = p_id;
  if v_data is null then raise exception 'Awards night not found'; end if;
  if coalesce(v_data->>'stage', '') <> 'vote' then raise exception 'Voting is closed'; end if;
  if p_voter is null or not (coalesce(v_data->'people', '[]'::jsonb) ? p_voter) then raise exception 'Pick your own name from the list first'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'object' then raise exception 'Invalid votes'; end if;

  perform public._claim(p_id, p_voter, p_token);
  delete from votes where event_id = p_id and voter = p_voter;

  for v_cat, v_choice in select key, value from jsonb_each_text(p_items) loop
    if v_choice is not null and v_choice <> p_voter
       and jsonb_typeof(v_data->'nominees'->v_cat) = 'array'
       and (v_data->'nominees'->v_cat) ? v_choice then
      insert into votes(event_id, voter, cat, choice) values (p_id, p_voter, v_cat, v_choice);
      v_n := v_n + 1;
    end if;
  end loop;
  if v_n = 0 then raise exception 'Pick at least one winner'; end if;
end;
$$;

-- What this device has already submitted, so a returning person sees their ballot.
create or replace function public.my_ballot(p_id uuid, p_token text, p_voter text default null)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  v_name text;
begin
  select name into v_name from participants
   where event_id = p_id and token = p_token and (p_voter is null or name = p_voter)
   limit 1;
  if v_name is null then return null; end if;
  return jsonb_build_object(
    'voter', v_name,
    'noms', coalesce((select jsonb_object_agg(cat, jsonb_build_object('nominee', nominee, 'reason', reason))
                        from nominations where event_id = p_id and voter = v_name), '{}'::jsonb),
    'votes', coalesce((select jsonb_object_agg(cat, choice)
                         from votes where event_id = p_id and voter = v_name), '{}'::jsonb));
end;
$$;

-- Host view: nominations without nominators, votes without voters,
-- and the list of names that have taken part (not what they chose).
create or replace function public.host_ballots(p_id uuid, p_key text)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
begin
  perform public._require_host(p_id, p_key);
  return jsonb_build_object(
    'noms', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'cat', cat, 'nominee', nominee, 'reason', reason)
                                       order by cat, nominee, id)
                        from nominations where event_id = p_id), '[]'::jsonb),
    'votes', coalesce((select jsonb_agg(jsonb_build_object('cat', cat, 'choice', choice))
                         from votes where event_id = p_id), '[]'::jsonb),
    'nom_voters', coalesce((select jsonb_agg(distinct voter) from nominations where event_id = p_id), '[]'::jsonb),
    'vote_voters', coalesce((select jsonb_agg(distinct voter) from votes where event_id = p_id), '[]'::jsonb));
end;
$$;

-- Lets a person vote again from a new device (their old ballot stays until they resubmit).
create or replace function public.host_release_name(p_id uuid, p_key text, p_name text)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  perform public._require_host(p_id, p_key);
  delete from participants where event_id = p_id and name = p_name;
end;
$$;

-- Start a fresh awards night under the same link and host key.
create or replace function public.host_reset(p_id uuid, p_key text, p_data jsonb)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  perform public._require_host(p_id, p_key);
  perform public._check_event_data(p_data);
  delete from nominations  where event_id = p_id;
  delete from votes        where event_id = p_id;
  delete from participants where event_id = p_id;
  update events set data = p_data, updated_at = now() where id = p_id;
end;
$$;

-- ---------------------------------------------------------------- permissions
-- Functions are executable by PUBLIC by default: lock them all, then open the API.
revoke execute on function
  public._is_host(uuid, text),
  public._require_host(uuid, text),
  public._check_event_data(jsonb),
  public._claim(uuid, text, text),
  public.create_event(jsonb),
  public.get_event(uuid),
  public.is_host(uuid, text),
  public.host_update_event(uuid, text, jsonb),
  public.submit_nominations(uuid, text, text, jsonb),
  public.submit_votes(uuid, text, text, jsonb),
  public.my_ballot(uuid, text, text),
  public.host_ballots(uuid, text),
  public.host_release_name(uuid, text, text),
  public.host_reset(uuid, text, jsonb)
from public, anon, authenticated;

grant execute on function
  public.create_event(jsonb),
  public.get_event(uuid),
  public.is_host(uuid, text),
  public.host_update_event(uuid, text, jsonb),
  public.submit_nominations(uuid, text, text, jsonb),
  public.submit_votes(uuid, text, text, jsonb),
  public.my_ballot(uuid, text, text),
  public.host_ballots(uuid, text),
  public.host_release_name(uuid, text, text),
  public.host_reset(uuid, text, jsonb)
to anon, authenticated;
