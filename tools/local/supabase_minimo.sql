-- Lo mínimo de Supabase que necesitan los scripts de Planificación, para correrlos en la base local. NO es para Supabase.
-- Sesión: el servidor local deja en request.jwt.claims el correo y el rol, igual que hace Supabase con el token.
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create schema pamex;
create schema vault;
create schema net;
create schema cron;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt() ->> 'sub')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant usage on schema pamex to authenticated;

-- En Supabase el rol sale de pamex.usuarios_modulo; aquí, de la sesión local.
create function pamex.rol_actual() returns text language sql stable security definer as $$ select auth.jwt() ->> 'rol' $$;

create table vault.secrets (id uuid default gen_random_uuid(), name text unique, secret text, description text);
create view vault.decrypted_secrets as select id, name, secret as decrypted_secret from vault.secrets;
create function vault.create_secret(s text, n text, d text) returns uuid language sql as
  $$ insert into vault.secrets (secret, name, description) values (s, n, d) returning id $$;

-- La lectura del buzón cada 30 minutos no corre en local: la función existe, pero no llama a nadie.
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}',
                              timeout_milliseconds integer default 2000) returns bigint language sql as $$ select 0::bigint $$;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
