-- The parts of a Supabase database the migration relies on, for running it in plain Postgres:
-- the anon/authenticated roles, auth.users, auth.uid(), Supabase's generous default privileges
-- (so the test proves the migration's own REVOKEs hold) and the realtime publication.

create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role authenticator login password 'authenticator' noinherit;
grant anon, authenticated to authenticator;

create schema auth;
create table auth.users (id uuid primary key, email text);

create function auth.uid() returns uuid language sql stable as $$
	select coalesce(
		nullif(current_setting('request.jwt.claim.sub', true), ''),
		(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
	)::uuid
$$;

grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant usage on schema public to anon, authenticated;

-- Supabase grants everything in public to these roles by default; RLS and REVOKEs must do the work.
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;

create publication supabase_realtime;
