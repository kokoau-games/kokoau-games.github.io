-- KOKOAU Team: tables, row level security and RPCs.
--
-- Everything a team writes (team name, member names, roadmap, mind map, chat) reaches this database
-- already encrypted in the browser. The database only decides WHO may read or write which rows.
-- Run this whole file once in the Supabase SQL editor (Dashboard -> SQL Editor -> New query).

create schema if not exists private;
grant usage on schema private to authenticated;

-- ---------------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------------

-- Public half of each user's key pair. Teammates read it to share team keys with them.
create table public.profiles (
	id uuid primary key references auth.users (id) on delete cascade,
	public_key text not null check (length(public_key) between 80 and 300),
	created_at timestamptz not null default now()
);

-- Private half, encrypted in the browser with a key derived from the user's password.
-- The server never sees that key: Supabase gets a different value derived from the same password.
create table public.private_keys (
	user_id uuid primary key references auth.users (id) on delete cascade,
	enc_private_key text not null check (length(enc_private_key) between 100 and 1000)
);

-- Who may create teams. Filled by hand in the SQL editor (see supabase/README.md).
create table public.team_creators (
	user_id uuid primary key references auth.users (id) on delete cascade
);

create table public.teams (
	id uuid primary key default gen_random_uuid(),
	name_enc text not null check (length(name_enc) <= 2000),
	key_version int not null default 1,
	created_by uuid not null references auth.users (id),
	created_at timestamptz not null default now()
);

create table public.team_members (
	team_id uuid not null references public.teams (id) on delete cascade,
	user_id uuid not null references auth.users (id) on delete cascade,
	role text not null check (role in ('head', 'member')),
	name_enc text check (length(name_enc) <= 1000),
	joined_at timestamptz not null default now(),
	primary key (team_id, user_id)
);
create unique index team_members_one_head on public.team_members (team_id) where role = 'head';
create index team_members_user on public.team_members (user_id);

-- The team key (one per version), wrapped separately for each member with that member's public key.
create table public.team_keys (
	team_id uuid not null references public.teams (id) on delete cascade,
	user_id uuid not null references auth.users (id) on delete cascade,
	version int not null check (version >= 1),
	wrapped text not null check (length(wrapped) <= 2000),
	primary key (team_id, user_id, version),
	-- Leaving or being removed deletes the member's key copies too.
	foreign key (team_id, user_id) references public.team_members (team_id, user_id) on delete cascade
);

-- Invite links. The link holds a secret that never reaches the server; the server only stores the
-- hash of a proof derived from it, and the team keys encrypted with another key derived from it.
create table public.invites (
	id uuid primary key,
	team_id uuid not null references public.teams (id) on delete cascade,
	proof_hash bytea not null check (length(proof_hash) = 32),
	wrapped_keys text not null check (length(wrapped_keys) <= 20000),
	created_by uuid not null default auth.uid() references auth.users (id) on delete cascade,
	created_at timestamptz not null default now(),
	expires_at timestamptz not null,
	max_uses int not null default 1 check (max_uses between 1 and 20),
	uses int not null default 0,
	revoked boolean not null default false,
	check (expires_at > created_at and expires_at <= created_at + interval '7 days')
);
create index invites_team on public.invites (team_id);

create table public.roadmap_items (
	id uuid primary key,
	team_id uuid not null references public.teams (id) on delete cascade,
	key_version int not null,
	payload text not null check (length(payload) <= 20000),
	created_by uuid default auth.uid() references auth.users (id) on delete set null,
	created_at timestamptz not null default now(),
	updated_by uuid default auth.uid() references auth.users (id) on delete set null,
	updated_at timestamptz not null default now()
);
create index roadmap_items_team on public.roadmap_items (team_id);

create table public.mindmap_nodes (
	id uuid primary key,
	team_id uuid not null references public.teams (id) on delete cascade,
	key_version int not null,
	payload text not null check (length(payload) <= 20000),
	created_by uuid default auth.uid() references auth.users (id) on delete set null,
	created_at timestamptz not null default now(),
	updated_by uuid default auth.uid() references auth.users (id) on delete set null,
	updated_at timestamptz not null default now()
);
create index mindmap_nodes_team on public.mindmap_nodes (team_id);

create table public.messages (
	id uuid primary key,
	team_id uuid not null references public.teams (id) on delete cascade,
	key_version int not null,
	payload text not null check (length(payload) <= 8000),
	sender_id uuid default auth.uid() references auth.users (id) on delete set null,
	created_at timestamptz not null default now()
);
create index messages_team_time on public.messages (team_id, created_at desc);
create index messages_sender_time on public.messages (sender_id, created_at desc);

-- ---------------------------------------------------------------------------------------------------
-- Helpers used by the policies (security definer, so policies on team_members do not recurse)
-- ---------------------------------------------------------------------------------------------------

create function private.is_member(t uuid) returns boolean
language sql stable security definer set search_path = '' as $$
	select exists (select 1 from public.team_members m where m.team_id = t and m.user_id = auth.uid())
$$;

create function private.is_head(t uuid) returns boolean
language sql stable security definer set search_path = '' as $$
	select exists (
		select 1 from public.team_members m
		where m.team_id = t and m.user_id = auth.uid() and m.role = 'head'
	)
$$;

create function private.shares_team(u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
	select exists (
		select 1 from public.team_members a
		join public.team_members b on a.team_id = b.team_id
		where a.user_id = auth.uid() and b.user_id = u
	)
$$;

create function private.current_key_version(t uuid) returns int
language sql stable security definer set search_path = '' as $$
	select key_version from public.teams where id = t
$$;

-- ---------------------------------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------------------------------

-- Content must use a key version the team actually has; edits record who made them.
create function private.content_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
	v_version int;
begin
	select key_version into v_version from public.teams where id = new.team_id;
	if v_version is null or new.key_version < 1 or new.key_version > v_version then
		raise exception 'invalid key version';
	end if;
	if tg_op = 'UPDATE' then
		new.updated_at := now();
		new.updated_by := auth.uid();
	end if;
	return new;
end
$$;

create trigger roadmap_items_guard before insert or update on public.roadmap_items
	for each row execute function private.content_guard();
create trigger mindmap_nodes_guard before insert or update on public.mindmap_nodes
	for each row execute function private.content_guard();

-- Chat: key version check plus a simple flood limit (15 messages per 10 seconds per user).
create function private.message_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
	v_version int;
begin
	select key_version into v_version from public.teams where id = new.team_id;
	if v_version is null or new.key_version < 1 or new.key_version > v_version then
		raise exception 'invalid key version';
	end if;
	if (
		select count(*) from public.messages
		where sender_id = auth.uid() and created_at > now() - interval '10 seconds'
	) >= 15 then
		raise exception 'too many messages, slow down';
	end if;
	return new;
end
$$;

create trigger messages_guard before insert on public.messages
	for each row execute function private.message_guard();

revoke all on all functions in schema private from public;
grant execute on function private.is_member(uuid), private.is_head(uuid), private.shares_team(uuid),
	private.current_key_version(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------------
-- Privileges: nothing for anonymous visitors, only the listed columns for signed-in users
-- ---------------------------------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.private_keys enable row level security;
alter table public.team_creators enable row level security;
alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.team_keys enable row level security;
alter table public.invites enable row level security;
alter table public.roadmap_items enable row level security;
alter table public.mindmap_nodes enable row level security;
alter table public.messages enable row level security;

revoke all on public.profiles, public.private_keys, public.team_creators, public.teams,
	public.team_members, public.team_keys, public.invites, public.roadmap_items,
	public.mindmap_nodes, public.messages from anon, authenticated;

grant select, insert on public.profiles to authenticated;
grant select, insert on public.private_keys to authenticated;
grant select on public.team_creators to authenticated;
grant select, delete on public.teams to authenticated;
grant update (name_enc) on public.teams to authenticated;
grant select, delete on public.team_members to authenticated;
grant update (name_enc) on public.team_members to authenticated;
grant select, insert on public.team_keys to authenticated;
grant select, delete on public.invites to authenticated;
grant insert (id, team_id, proof_hash, wrapped_keys, expires_at, max_uses) on public.invites to authenticated;
grant update (revoked) on public.invites to authenticated;
grant select, delete on public.roadmap_items, public.mindmap_nodes, public.messages to authenticated;
grant insert (id, team_id, key_version, payload) on public.roadmap_items, public.mindmap_nodes,
	public.messages to authenticated;
grant update (key_version, payload) on public.roadmap_items, public.mindmap_nodes to authenticated;

-- ---------------------------------------------------------------------------------------------------
-- Row level security policies
-- ---------------------------------------------------------------------------------------------------

create policy profiles_read on public.profiles for select to authenticated
	using (id = auth.uid() or private.shares_team(id));
create policy profiles_insert on public.profiles for insert to authenticated
	with check (id = auth.uid());

create policy private_keys_read on public.private_keys for select to authenticated
	using (user_id = auth.uid());
create policy private_keys_insert on public.private_keys for insert to authenticated
	with check (user_id = auth.uid());

create policy team_creators_read on public.team_creators for select to authenticated
	using (user_id = auth.uid());

create policy teams_read on public.teams for select to authenticated
	using (private.is_member(id));
create policy teams_rename on public.teams for update to authenticated
	using (private.is_head(id)) with check (private.is_head(id));
create policy teams_delete on public.teams for delete to authenticated
	using (private.is_head(id));

create policy members_read on public.team_members for select to authenticated
	using (private.is_member(team_id));
-- Members change only their own display name (column privileges block every other column).
create policy members_rename_self on public.team_members for update to authenticated
	using (user_id = auth.uid()) with check (user_id = auth.uid());
-- Anyone but the head may leave. The head removes others with remove_member(), which rotates the key.
create policy members_leave on public.team_members for delete to authenticated
	using (user_id = auth.uid() and role <> 'head');

create policy team_keys_read on public.team_keys for select to authenticated
	using (user_id = auth.uid());
-- After accepting an invite, a member stores the team keys wrapped for themselves.
create policy team_keys_insert_self on public.team_keys for insert to authenticated
	with check (
		user_id = auth.uid()
		and private.is_member(team_id)
		and version <= private.current_key_version(team_id)
	);

create policy invites_read on public.invites for select to authenticated
	using (private.is_head(team_id));
create policy invites_create on public.invites for insert to authenticated
	with check (private.is_head(team_id) and created_by = auth.uid());
-- The head may revoke an invite, never un-revoke one.
create policy invites_revoke on public.invites for update to authenticated
	using (private.is_head(team_id)) with check (private.is_head(team_id) and revoked);
create policy invites_delete on public.invites for delete to authenticated
	using (private.is_head(team_id));

create policy roadmap_read on public.roadmap_items for select to authenticated
	using (private.is_member(team_id));
create policy roadmap_insert on public.roadmap_items for insert to authenticated
	with check (private.is_member(team_id) and created_by = auth.uid());
create policy roadmap_update on public.roadmap_items for update to authenticated
	using (private.is_member(team_id)) with check (private.is_member(team_id));
create policy roadmap_delete on public.roadmap_items for delete to authenticated
	using (private.is_member(team_id));

create policy mindmap_read on public.mindmap_nodes for select to authenticated
	using (private.is_member(team_id));
create policy mindmap_insert on public.mindmap_nodes for insert to authenticated
	with check (private.is_member(team_id) and created_by = auth.uid());
create policy mindmap_update on public.mindmap_nodes for update to authenticated
	using (private.is_member(team_id)) with check (private.is_member(team_id));
create policy mindmap_delete on public.mindmap_nodes for delete to authenticated
	using (private.is_member(team_id));

create policy messages_read on public.messages for select to authenticated
	using (private.is_member(team_id));
create policy messages_insert on public.messages for insert to authenticated
	with check (private.is_member(team_id) and sender_id = auth.uid());
create policy messages_delete on public.messages for delete to authenticated
	using (sender_id = auth.uid() or private.is_head(team_id));

-- ---------------------------------------------------------------------------------------------------
-- RPCs (the only way to create teams, join them and rotate keys)
-- ---------------------------------------------------------------------------------------------------

-- The browser picks the team id, because the encrypted name and key are bound to it.
create function public.create_team(p_team uuid, p_name_enc text, p_wrapped_key text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
	v_uid uuid := auth.uid();
	v_team uuid;
begin
	if v_uid is null then
		raise exception 'not signed in';
	end if;
	if not exists (select 1 from public.team_creators where user_id = v_uid) then
		raise exception 'this account may not create teams';
	end if;
	if not exists (select 1 from public.profiles where id = v_uid) then
		raise exception 'profile missing';
	end if;
	if (select count(*) from public.teams where created_by = v_uid) >= 10 then
		raise exception 'team limit reached';
	end if;

	insert into public.teams (id, name_enc, created_by) values (p_team, p_name_enc, v_uid) returning id into v_team;
	insert into public.team_members (team_id, user_id, role) values (v_team, v_uid, 'head');
	insert into public.team_keys (team_id, user_id, version, wrapped) values (v_team, v_uid, 1, p_wrapped_key);
	return v_team;
end
$$;

-- Joins the team of a valid invite and returns the team keys encrypted for the invite secret.
-- Every failure gives the same message, so the RPC tells a guesser nothing.
create function public.accept_invite(p_invite uuid, p_proof text)
returns table (team_id uuid, wrapped_keys text)
language plpgsql security definer set search_path = '' as $$
declare
	v_uid uuid := auth.uid();
	v_invite public.invites%rowtype;
	v_hash bytea;
begin
	if v_uid is null then
		raise exception 'not signed in';
	end if;
	if not exists (select 1 from public.profiles where id = v_uid) then
		raise exception 'profile missing';
	end if;

	begin
		v_hash := sha256(decode(p_proof, 'hex'));
	exception when others then
		v_hash := null;
	end;

	select * into v_invite from public.invites i where i.id = p_invite for update;
	if not found or v_hash is null or v_invite.proof_hash <> v_hash
		or v_invite.revoked or v_invite.expires_at <= now() then
		raise exception 'invalid or expired invite';
	end if;

	-- Already in the team (e.g. the browser closed before the keys were saved): hand the keys out again.
	if exists (select 1 from public.team_members m where m.team_id = v_invite.team_id and m.user_id = v_uid) then
		return query select v_invite.team_id, v_invite.wrapped_keys;
		return;
	end if;

	if v_invite.uses >= v_invite.max_uses then
		raise exception 'invalid or expired invite';
	end if;

	insert into public.team_members (team_id, user_id, role) values (v_invite.team_id, v_uid, 'member');
	update public.invites set uses = uses + 1 where id = v_invite.id;
	return query select v_invite.team_id, v_invite.wrapped_keys;
end
$$;

-- New team key version, wrapped for every remaining member. Old invites stop working.
create function private.rotate_key(p_team uuid, p_keys jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare
	v_new int;
begin
	select key_version + 1 into v_new from public.teams where id = p_team for update;

	if jsonb_typeof(p_keys) <> 'array'
		or (select count(*) from public.team_members where team_id = p_team) <> jsonb_array_length(p_keys)
		or exists (
			select 1 from jsonb_array_elements(p_keys) e
			where not exists (
				select 1 from public.team_members m
				where m.team_id = p_team and m.user_id = (e ->> 'user_id')::uuid
			)
		) then
		raise exception 'keys must cover exactly the current members';
	end if;

	insert into public.team_keys (team_id, user_id, version, wrapped)
		select p_team, (e ->> 'user_id')::uuid, v_new, e ->> 'wrapped' from jsonb_array_elements(p_keys) e;
	update public.teams set key_version = v_new where id = p_team;
	update public.invites set revoked = true where team_id = p_team and not revoked;
	return v_new;
end
$$;
revoke all on function private.rotate_key(uuid, jsonb) from public, authenticated;

create function public.rotate_team_key(p_team uuid, p_keys jsonb) returns int
language plpgsql security definer set search_path = '' as $$
begin
	if not private.is_head(p_team) then
		raise exception 'only the head of the team can do this';
	end if;
	return private.rotate_key(p_team, p_keys);
end
$$;

-- Removes a member and, in the same transaction, moves the team to a new key the removed member never had.
create function public.remove_member(p_team uuid, p_user uuid, p_keys jsonb) returns int
language plpgsql security definer set search_path = '' as $$
begin
	if not private.is_head(p_team) then
		raise exception 'only the head of the team can do this';
	end if;
	if p_user = auth.uid() then
		raise exception 'the head cannot remove themselves';
	end if;
	delete from public.team_members where team_id = p_team and user_id = p_user;
	if not found then
		raise exception 'not a member';
	end if;
	return private.rotate_key(p_team, p_keys);
end
$$;

revoke all on function public.create_team(uuid, text, text), public.accept_invite(uuid, text),
	public.rotate_team_key(uuid, jsonb), public.remove_member(uuid, uuid, jsonb) from public, anon;
grant execute on function public.create_team(uuid, text, text), public.accept_invite(uuid, text),
	public.rotate_team_key(uuid, jsonb), public.remove_member(uuid, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------------
-- Realtime (chat, roadmap and mind map update live; Realtime applies the policies above)
-- ---------------------------------------------------------------------------------------------------

do $$
begin
	if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
		alter publication supabase_realtime add table public.messages, public.roadmap_items,
			public.mindmap_nodes, public.team_members;
	end if;
end
$$;
