-- KOKOAU site extras: newsletter sign-ups, cookie-free visit counts and encrypted team files.
-- Run this whole file once in the Supabase SQL editor, after 0001_team.sql.

-- ---------------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------------

create function private.is_creator() returns boolean
language sql stable security definer set search_path = '' as $$
	select exists (select 1 from public.team_creators c where c.user_id = auth.uid())
$$;

-- "<team uuid>/<file uuid>" -> the team uuid, or null for any other name (never raises, so policies
-- on storage.objects cannot break queries on other buckets).
create function private.object_team(p_name text) returns uuid
language sql immutable set search_path = '' as $$
	select case when p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
		then split_part(p_name, '/', 1)::uuid end
$$;

create function private.object_file(p_name text) returns uuid
language sql immutable set search_path = '' as $$
	select case when private.object_team(p_name) is not null then split_part(p_name, '/', 2)::uuid end
$$;

revoke all on function private.is_creator(), private.object_team(text), private.object_file(text) from public;
grant execute on function private.is_creator(), private.object_team(text), private.object_file(text)
	to authenticated;

-- ---------------------------------------------------------------------------------------------------
-- Newsletter: visitors can only add themselves; nobody can read the list through the API except
-- team creators (newsletter_export). Each address gets a random token for its unsubscribe link.
-- ---------------------------------------------------------------------------------------------------

create table public.newsletter (
	email text primary key check (length(email) <= 254),
	lang text not null default 'en' check (lang in ('en', 'sk')),
	token uuid not null unique default gen_random_uuid(),
	created_at timestamptz not null default now()
);
alter table public.newsletter enable row level security;
revoke all on public.newsletter from anon, authenticated;

create function public.subscribe(p_email text, p_lang text default 'en') returns void
language plpgsql security definer set search_path = '' as $$
declare
	v_email text := lower(trim(coalesce(p_email, '')));
begin
	if length(v_email) > 254 or v_email !~ '^[^@\s<>"'']+@[^@\s<>"'']+\.[a-z]{2,}$' then
		raise exception 'invalid email';
	end if;
	-- crude flood guard for the whole site
	if (select count(*) from public.newsletter where created_at > now() - interval '1 hour') >= 100 then
		raise exception 'too many sign-ups, try again later';
	end if;
	insert into public.newsletter (email, lang)
	values (v_email, case when p_lang = 'sk' then 'sk' else 'en' end)
	on conflict (email) do nothing;
end
$$;

create function public.unsubscribe(p_token uuid) returns void
language sql security definer set search_path = '' as $$
	delete from public.newsletter where token = p_token
$$;

create function public.newsletter_export()
returns table (email text, lang text, token uuid, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
	if not private.is_creator() then
		raise exception 'not allowed';
	end if;
	return query select n.email, n.lang, n.token, n.created_at from public.newsletter n order by n.created_at;
end
$$;

-- ---------------------------------------------------------------------------------------------------
-- Visit counts: one counter per page per day. No cookies, no IP addresses, nothing per visitor.
-- ---------------------------------------------------------------------------------------------------

create table public.page_views (
	day date not null default current_date,
	path text not null check (length(path) <= 120),
	views int not null default 0,
	primary key (day, path)
);
alter table public.page_views enable row level security;
revoke all on public.page_views from anon, authenticated;

create function public.track_view(p_path text) returns void
language plpgsql security definer set search_path = '' as $$
begin
	if p_path is null or p_path !~ '^/[a-z0-9/_.-]{0,119}$' then
		return;
	end if;
	-- at most 300 different paths a day, so junk paths cannot fill the table
	if not exists (select 1 from public.page_views where day = current_date and path = p_path)
		and (select count(*) from public.page_views where day = current_date) >= 300 then
		return;
	end if;
	insert into public.page_views (day, path, views) values (current_date, p_path, 1)
	on conflict (day, path) do update set views = public.page_views.views + 1;
end
$$;

create function public.site_stats(p_days int default 30)
returns table (day date, path text, views int)
language plpgsql stable security definer set search_path = '' as $$
begin
	if not private.is_creator() then
		raise exception 'not allowed';
	end if;
	return query select v.day, v.path, v.views from public.page_views v
		where v.day > current_date - least(greatest(p_days, 1), 366)
		order by v.day desc, v.views desc;
end
$$;

revoke all on function public.subscribe(text, text), public.unsubscribe(uuid), public.newsletter_export(),
	public.track_view(text), public.site_stats(int) from public;
grant execute on function public.subscribe(text, text), public.unsubscribe(uuid), public.track_view(text)
	to anon, authenticated;
grant execute on function public.newsletter_export(), public.site_stats(int) to authenticated;

-- ---------------------------------------------------------------------------------------------------
-- Team files: encrypted in the browser with the team key, stored in a private bucket under
-- "<team id>/<file id>". The name, type and size live encrypted in team_files.
-- ---------------------------------------------------------------------------------------------------

create table public.team_files (
	id uuid primary key,
	team_id uuid not null references public.teams (id) on delete cascade,
	key_version int not null,
	payload text not null check (length(payload) <= 2000),
	size_bytes int not null check (size_bytes between 1 and 10485760),
	created_by uuid default auth.uid() references auth.users (id) on delete set null,
	created_at timestamptz not null default now()
);
create index team_files_team on public.team_files (team_id, created_at desc);

create function private.file_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
	v_version int;
begin
	select key_version into v_version from public.teams where id = new.team_id;
	if v_version is null or new.key_version < 1 or new.key_version > v_version then
		raise exception 'invalid key version';
	end if;
	if (select count(*) from public.team_files where team_id = new.team_id) >= 300 then
		raise exception 'this team has too many files, delete some first';
	end if;
	return new;
end
$$;
revoke all on function private.file_guard() from public;

create trigger team_files_guard before insert on public.team_files
	for each row execute function private.file_guard();

alter table public.team_files enable row level security;
revoke all on public.team_files from anon, authenticated;
grant select, delete on public.team_files to authenticated;
grant insert (id, team_id, key_version, payload, size_bytes) on public.team_files to authenticated;

create policy team_files_read on public.team_files for select to authenticated
	using (private.is_member(team_id));
create policy team_files_insert on public.team_files for insert to authenticated
	with check (private.is_member(team_id) and created_by = auth.uid());
create policy team_files_delete on public.team_files for delete to authenticated
	using (private.is_member(team_id) and (created_by = auth.uid() or private.is_head(team_id)));

-- Private bucket, 10 MB per file (the encrypted file is 28 bytes larger than the original).
insert into storage.buckets (id, name, public, file_size_limit)
values ('team-files', 'team-files', false, 10485760)
on conflict (id) do update set public = false, file_size_limit = 10485760;

-- Read: any member of the team. Upload: only for a file row you created in a team you are in.
-- Delete: the uploader or the head of the team. No updates (files are never overwritten).
create policy team_files_obj_read on storage.objects for select to authenticated
	using (bucket_id = 'team-files' and private.is_member(private.object_team(name)));
create policy team_files_obj_insert on storage.objects for insert to authenticated
	with check (
		bucket_id = 'team-files'
		and private.is_member(private.object_team(name))
		and exists (
			select 1 from public.team_files f
			where f.id = private.object_file(name) and f.team_id = private.object_team(name)
				and f.created_by = auth.uid()
		)
	);
create policy team_files_obj_delete on storage.objects for delete to authenticated
	using (
		bucket_id = 'team-files'
		and private.is_member(private.object_team(name))
		and (
			private.is_head(private.object_team(name))
			or exists (
				select 1 from public.team_files f
				where f.id = private.object_file(name) and f.created_by = auth.uid()
			)
		)
	);

do $$
begin
	if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
		alter publication supabase_realtime add table public.team_files;
	end if;
end
$$;
