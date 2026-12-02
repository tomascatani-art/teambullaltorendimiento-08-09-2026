-- =====================================================================================
-- Team Bull — modo seguro dentro de Supabase (1/12/2026)
--
-- La app ya no lee ni escribe las tablas directo con la clave pública. Entra por estas
-- funciones, que revisan usuario y contraseña, dan un pase firmado y filtran:
--   * el coach ve y guarda todo;
--   * cada alumno/a ve solo su ficha (de sus compañeros/as, nombre y tiempos de reacción
--     para el ranking) y solo guarda la suya, sin poder tocar cuota, usuario ni contraseña.
-- Además guarda una copia de seguridad por día (las últimas 60).
--
-- Se puede correr más de una vez. NO cierra las tablas: eso es el archivo cerrar.sql,
-- que se corre recién después de probar que se entra bien.
-- =====================================================================================

create extension if not exists pgcrypto with schema extensions;

create schema if not exists tb_priv;
revoke all on schema tb_priv from public;

-- clave para firmar los pases (se genera sola, nunca sale de la base)
create table if not exists tb_priv.config (clave text primary key, valor text not null);
insert into tb_priv.config (clave, valor)
  values ('secreto', encode(extensions.gen_random_bytes(32), 'hex'))
  on conflict (clave) do nothing;

-- intentos fallidos de contraseña o PIN
create table if not exists tb_priv.intentos (clave text primary key, n int not null, desde timestamptz not null);

create table if not exists public.team_data_backups (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  data jsonb not null
);
alter table public.team_data_backups enable row level security;
revoke all on public.team_data_backups from anon, authenticated;

-- ---------------------------------------------------------------- ayudas internas
create or replace function tb_priv.b64url(b bytea) returns text language sql immutable as $$
  select translate(encode(b, 'base64'), E'+/=\n', '-_')
$$;
create or replace function tb_priv.de_b64url(t text) returns bytea language sql immutable as $$
  select decode(rpad(translate(t, '-_', '+/'), (ceil(length(t) / 4.0) * 4)::int, '='), 'base64')
$$;
create or replace function tb_priv.firmar(t text) returns text language sql stable as $$
  select tb_priv.b64url(extensions.hmac(convert_to(t, 'UTF8'), convert_to((select valor from tb_priv.config where clave = 'secreto'), 'UTF8'), 'sha256'))
$$;
create or replace function tb_priv.huella(pw text) returns text language sql stable as $$
  select left(tb_priv.firmar('pw:' || coalesce(pw, '')), 16)
$$;
create or replace function tb_priv.crear_pase(rol text, id text, pw text) returns text language sql stable as $$
  select c || '.' || tb_priv.firmar(c) from (
    select tb_priv.b64url(convert_to(jsonb_build_object(
      'r', rol, 'i', id, 'h', tb_priv.huella(pw),
      'e', (extract(epoch from now()) * 1000)::bigint + 30::bigint * 24 * 3600 * 1000)::text, 'UTF8')) as c
  ) x
$$;

-- Devuelve {r, i} si el pase es válido, está vigente y la persona sigue existiendo con la misma
-- contraseña (si el coach la cambia, el pase viejo deja de servir). Si no, null.
create or replace function tb_priv.leer_pase(tok text, data jsonb) returns jsonb language plpgsql stable as $$
declare partes text[]; p jsonb; quien jsonb;
begin
  if tok is null or tok = '' then return null; end if;
  partes := string_to_array(tok, '.');
  if array_length(partes, 1) <> 2 then return null; end if;
  if tb_priv.firmar(partes[1]) <> partes[2] then return null; end if;
  begin p := convert_from(tb_priv.de_b64url(partes[1]), 'UTF8')::jsonb; exception when others then return null; end;
  if (p->>'e')::bigint < (extract(epoch from now()) * 1000)::bigint then return null; end if;
  if data is null then return p; end if;
  select x into quien from jsonb_array_elements(coalesce(data -> (case when p->>'r' = 'coach' then 'coaches' else 'alumnos' end), '[]')) x
    where x->>'id' = p->>'i' limit 1;
  if quien is null then return null; end if;
  if p->>'r' <> 'coach' and (quien->'activo') = 'false'::jsonb then return null; end if;
  if p ? 'h' and p->>'h' <> tb_priv.huella(quien->>'password') then return null; end if;
  return p;
end $$;

create or replace function tb_priv.datos() returns table (data jsonb, updated_at timestamptz) language sql stable as $$
  select t.data, t.updated_at from public.team_data t where t.id = 'main'
$$;

-- lo que ve cada uno
create or replace function tb_priv.vista(data jsonb, p jsonb) returns jsonb language sql stable as $$
  select case
    when data is null then null
    when p->>'r' = 'coach' then data
    else data || jsonb_build_object(
      'coaches', coalesce((select jsonb_agg(c - 'password' - 'recoveryPin') from jsonb_array_elements(coalesce(data->'coaches', '[]')) c), '[]'),
      'alumnos', coalesce((select jsonb_agg(case when a->>'id' = p->>'i' then a else jsonb_strip_nulls(jsonb_build_object(
          'id', a->'id', 'nombre', a->'nombre', 'activo', a->'activo', 'plantelGrupoId', a->'plantelGrupoId')) || jsonb_build_object('reacciones', coalesce(a->'reacciones', '[]'))
        end) from jsonb_array_elements(coalesce(data->'alumnos', '[]')) a), '[]'),
      'logActividad', '[]'::jsonb)
  end
$$;

-- freno a intentos: 10 fallidos en 15 minutos y esa cuenta espera
create or replace function tb_priv.bloqueado(k text) returns boolean language sql stable as $$
  select coalesce((select n >= 10 and desde > now() - interval '15 minutes' from tb_priv.intentos where clave = k), false)
$$;
create or replace function tb_priv.fallo(k text) returns void language sql as $$
  insert into tb_priv.intentos as i (clave, n, desde) values (k, 1, now())
  on conflict (clave) do update set
    n = case when i.desde < now() - interval '15 minutes' then 1 else i.n + 1 end,
    desde = case when i.desde < now() - interval '15 minutes' then now() else i.desde end
$$;

create or replace function tb_priv.escribir(nuevo jsonb) returns timestamptz language sql as $$
  update public.team_data set data = nuevo, updated_at = now() where id = 'main' returning updated_at
$$;

-- una copia por día como máximo; quedan las últimas 60
create or replace function tb_priv.copia_del_dia(actual jsonb, forzar boolean) returns void language plpgsql as $$
begin
  if actual is null then return; end if;
  if not forzar and exists (select 1 from public.team_data_backups where created_at > now() - interval '20 hours') then return; end if;
  insert into public.team_data_backups (data) values (actual);
  delete from public.team_data_backups where id in (select id from public.team_data_backups order by created_at desc offset 60);
end $$;

-- ---------------------------------------------------------------- lo que llama la app
create or replace function public.tb_estado() returns boolean
language sql security definer set search_path = public, pg_temp as $$ select true $$;

create or replace function public.tb_login(p_usuario text, p_password text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare d jsonb; v timestamptz; u text := trim(coalesce(p_usuario, '')); pw text := trim(coalesce(p_password, ''));
  c jsonb; a jsonb; p jsonb; k text := 'login|' || lower(trim(coalesce(p_usuario, '')));
begin
  if tb_priv.bloqueado(k) then return jsonb_build_object('status', 429, 'error', 'Demasiados intentos. Esperá 15 minutos y probá de nuevo.'); end if;
  select x.data, x.updated_at into d, v from tb_priv.datos() x;
  select x into c from jsonb_array_elements(coalesce(d->'coaches', '[]')) x where x->>'usuario' = u and x->>'password' = pw limit 1;
  if c is null then
    select x into a from jsonb_array_elements(coalesce(d->'alumnos', '[]')) x where x->>'usuario' = u and x->>'password' = pw limit 1;
  end if;
  if c is null and a is null then
    perform tb_priv.fallo(k);
    perform pg_sleep(0.5);
    return jsonb_build_object('status', 401, 'error', 'Usuario o contraseña incorrectos.');
  end if;
  delete from tb_priv.intentos where clave = k;
  p := case when c is not null then jsonb_build_object('r', 'coach', 'i', c->>'id') else jsonb_build_object('r', 'athlete', 'i', a->>'id') end;
  return jsonb_build_object('status', 200, 'seguro', true,
    'token', tb_priv.crear_pase(p->>'r', p->>'i', coalesce(c, a)->>'password'),
    'rol', p->>'r', 'id', coalesce(c, a)->'id', 'data', tb_priv.vista(d, p), 'updated_at', v);
end $$;

create or replace function public.tb_recuperar(p_usuario text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare d jsonb; c jsonb; u text := trim(coalesce(p_usuario, '')); k text := 'pin|' || lower(trim(coalesce(p_usuario, '')));
begin
  if tb_priv.bloqueado(k) then return jsonb_build_object('ok', false, 'texto', 'Demasiados intentos. Esperá 15 minutos y probá de nuevo.'); end if;
  select x.data into d from tb_priv.datos() x;
  select x into c from jsonb_array_elements(coalesce(d->'coaches', '[]')) x where x->>'usuario' = u limit 1;
  if c is null then perform tb_priv.fallo(k); perform pg_sleep(0.5); return jsonb_build_object('ok', false, 'texto', 'No existe ese usuario.'); end if;
  if coalesce(c->>'recoveryPin', '') = '' then
    return jsonb_build_object('ok', false, 'texto', 'Ese usuario todavía no configuró un PIN de recuperación.', 'sinPin', true, 'telefono', coalesce(c->>'telefono', ''));
  end if;
  if c->>'recoveryPin' <> trim(coalesce(p_pin, '')) then perform tb_priv.fallo(k); perform pg_sleep(0.5); return jsonb_build_object('ok', false, 'texto', 'El PIN no coincide.'); end if;
  delete from tb_priv.intentos where clave = k;
  return jsonb_build_object('ok', true, 'texto', 'Tu contraseña es: ' || (c->>'password'));
end $$;

create or replace function public.tb_leer(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare d jsonb; v timestamptz; p jsonb;
begin
  select x.data, x.updated_at into d, v from tb_priv.datos() x;
  p := tb_priv.leer_pase(p_token, d);
  if p is null then return jsonb_build_object('status', 401, 'seguro', true, 'error', 'Tenés que ingresar de nuevo.'); end if;
  return jsonb_build_object('status', 200, 'seguro', true, 'data', tb_priv.vista(d, p), 'updated_at', v);
end $$;

create or replace function public.tb_version(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tb_priv.leer_pase(p_token, null) is null then return jsonb_build_object('status', 401, 'error', 'Tenés que ingresar de nuevo.'); end if;
  return jsonb_build_object('status', 200, 'updated_at', (select updated_at from public.team_data where id = 'main'));
end $$;

create or replace function public.tb_guardar(p_token text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare actual jsonb; p jsonb; mio jsonb; en_nube jsonb; ficha jsonb; k text; uid numeric;
begin
  if p_data is null or jsonb_typeof(p_data->'alumnos') <> 'array' then return jsonb_build_object('status', 400, 'error', 'Datos inválidos.'); end if;
  select x.data into actual from public.team_data x where x.id = 'main' for update;
  p := tb_priv.leer_pase(p_token, actual);
  if p is null then return jsonb_build_object('status', 401, 'seguro', true, 'error', 'Tenés que ingresar de nuevo.'); end if;
  if p->>'r' = 'coach' then
    perform tb_priv.copia_del_dia(actual, false);
    return jsonb_build_object('status', 200, 'ok', true, 'updated_at', tb_priv.escribir(p_data));
  end if;
  -- alumno/a: solo su ficha; lo que maneja el coach se toma siempre de la nube
  select x into mio from jsonb_array_elements(p_data->'alumnos') x where x->>'id' = p->>'i' limit 1;
  select x into en_nube from jsonb_array_elements(coalesce(actual->'alumnos', '[]')) x where x->>'id' = p->>'i' limit 1;
  if mio is null or en_nube is null then return jsonb_build_object('status', 403, 'error', 'No encontramos tu ficha.'); end if;
  ficha := mio || jsonb_build_object('id', en_nube->'id');
  foreach k in array array['usuario', 'password', 'coachIds', 'cuota', 'activo'] loop
    if en_nube ? k then ficha := ficha || jsonb_build_object(k, en_nube->k); else ficha := ficha - k; end if;
  end loop;
  uid := greatest(coalesce((actual->>'_uidMax')::numeric, 0), coalesce((case when jsonb_typeof(p_data->'_uidMax') = 'number' then (p_data->>'_uidMax')::numeric end), 0));
  return jsonb_build_object('status', 200, 'ok', true, 'updated_at', tb_priv.escribir(
    actual || jsonb_build_object('_uidMax', uid, 'alumnos',
      (select jsonb_agg(case when x->>'id' = p->>'i' then ficha else x end order by o) from jsonb_array_elements(actual->'alumnos') with ordinality t(x, o)))));
end $$;

create or replace function public.tb_copias(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare p jsonb;
begin
  p := tb_priv.leer_pase(p_token, (select data from public.team_data where id = 'main'));
  if p is null or p->>'r' <> 'coach' then return jsonb_build_object('status', 401, 'error', 'Solo el coach.'); end if;
  return jsonb_build_object('status', 200, 'tabla', true, 'copias',
    coalesce((select jsonb_agg(jsonb_build_object('id', id, 'created_at', created_at) order by created_at desc) from (select id, created_at from public.team_data_backups order by created_at desc limit 60) b), '[]'));
end $$;

create or replace function public.tb_restaurar(p_token text, p_copia bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare p jsonb; actual jsonb; copia jsonb;
begin
  select data into actual from public.team_data where id = 'main' for update;
  p := tb_priv.leer_pase(p_token, actual);
  if p is null or p->>'r' <> 'coach' then return jsonb_build_object('status', 401, 'error', 'Solo el coach.'); end if;
  select data into copia from public.team_data_backups where id = p_copia;
  if copia is null then return jsonb_build_object('status', 404, 'error', 'No encontramos esa copia.'); end if;
  perform tb_priv.copia_del_dia(actual, true);
  perform tb_priv.escribir(copia);
  return jsonb_build_object('status', 200, 'ok', true, 'data', copia);
end $$;

-- anota este celular para notificaciones, a nombre de quien ingresó (no de lo que diga la app)
create or replace function public.tb_suscribir(p_token text, p_sub jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare p jsonb; uid text;
begin
  p := tb_priv.leer_pase(p_token, (select data from public.team_data where id = 'main'));
  if p is null then return jsonb_build_object('status', 401, 'error', 'Tenés que ingresar de nuevo.'); end if;
  if p_sub is null or coalesce(p_sub->>'endpoint', '') !~ '^https://' then return jsonb_build_object('status', 400, 'error', 'Suscripción inválida.'); end if;
  uid := case when p->>'r' = 'coach' then 'coach' else p->>'i' end;
  delete from public.push_subscriptions where endpoint = p_sub->>'endpoint';
  insert into public.push_subscriptions (user_id, subscription, endpoint) values (uid, p_sub, p_sub->>'endpoint');
  return jsonb_build_object('status', 200, 'ok', true);
end $$;

-- ¿quién es? (lo usan los avisos y la IA del servidor para saber que ingresó alguien de verdad)
create or replace function public.tb_quien(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare p jsonb;
begin
  p := tb_priv.leer_pase(p_token, (select data from public.team_data where id = 'main'));
  if p is null then return null; end if;
  return jsonb_build_object('r', p->'r', 'i', p->'i');
end $$;

-- El recordatorio diario (Vercel Cron, 11:00 UTC) entra con su clave CRON_SECRET. La primera vez
-- que llama, la base guarda una huella de esa clave; desde ahí solo acepta esa misma. Para que
-- nadie se adelante, esa primera vez solo se acepta en la hora del cron (11:00 a 12:00 UTC; en el plan
-- gratis de Vercel el cron corre en algún momento de esa hora).
create or replace function tb_priv.es_cron(p_clave text, registrar boolean) returns boolean language plpgsql as $$
declare h text; guardada text; hora time := (now() at time zone 'utc')::time;
begin
  if coalesce(p_clave, '') = '' then return false; end if;
  h := encode(extensions.digest(p_clave, 'sha256'), 'hex');
  select valor into guardada from tb_priv.config where clave = 'cron';
  if guardada is null then
    if registrar and hora between '10:55' and '12:05' then insert into tb_priv.config values ('cron', h); return true; end if;
    return false;
  end if;
  return guardada = h;
end $$;

-- A quién mandarle un aviso: el coach a cualquiera, cada alumno/a solo al coach, el cron a cualquiera.
create or replace function public.tb_destinos(p_token text, p_user_id text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare p jsonb;
begin
  if not tb_priv.es_cron(p_token, false) then
    p := tb_priv.leer_pase(p_token, (select data from public.team_data where id = 'main'));
    if p is null then return jsonb_build_object('status', 401, 'error', 'Tenés que ingresar de nuevo.'); end if;
    if p->>'r' <> 'coach' and p_user_id <> 'coach' then return jsonb_build_object('status', 403, 'error', 'No podés mandarle avisos a esa persona.'); end if;
  end if;
  return jsonb_build_object('status', 200, 'subs',
    coalesce((select jsonb_agg(jsonb_build_object('id', id, 'subscription', subscription)) from public.push_subscriptions where user_id = p_user_id), '[]'));
end $$;

create or replace function public.tb_borrar_subs(p_token text, p_ids bigint[]) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tb_priv.es_cron(p_token, false) or tb_priv.leer_pase(p_token, (select data from public.team_data where id = 'main')) is not null then
    delete from public.push_subscriptions where id = any(p_ids);
  end if;
end $$;

-- Lo justo para el recordatorio diario (sin contraseñas ni datos de salud).
create or replace function tb_priv.dias_cron(plan jsonb) returns jsonb language sql immutable as $$
  select coalesce(jsonb_agg(jsonb_build_object('diaSemana', di->'diaSemana', 'bloques', (
    select coalesce(jsonb_agg(jsonb_build_object('ejercicios', (
      select coalesce(jsonb_agg(jsonb_build_object('semanas', coalesce(e->'semanas', '[]'::jsonb))), '[]'::jsonb)
      from jsonb_array_elements(coalesce(b->'ejercicios', '[]'::jsonb)) e))), '[]'::jsonb)
    from jsonb_array_elements(coalesce(di->'bloques', '[]'::jsonb)) b))), '[]'::jsonb)
  from jsonb_array_elements(case when jsonb_typeof(plan->'dias') = 'array' then plan->'dias' else '[]'::jsonb end) di
$$;
create or replace function public.tb_cron(p_clave text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare d jsonb; al jsonb;
begin
  if not tb_priv.es_cron(p_clave, true) then return jsonb_build_object('status', 401); end if;
  select data into d from public.team_data where id = 'main';
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a->'id', 'nombre', a->'nombre', 'activo', a->'activo',
      'plan', jsonb_build_object('meta', jsonb_build_object('fechaInicio', a#>'{plan,meta,fechaInicio}'), 'dias', tb_priv.dias_cron(a->'plan')),
      'wellness', jsonb_build_object('checkins', (
        select coalesce(jsonb_agg(jsonb_build_object('fecha', ch->'fecha')), '[]'::jsonb)
        from jsonb_array_elements(case when jsonb_typeof(a#>'{wellness,checkins}') = 'array' then a#>'{wellness,checkins}' else '[]'::jsonb end) ch)))), '[]'::jsonb)
    into al from jsonb_array_elements(coalesce(d->'alumnos', '[]'::jsonb)) a;
  return jsonb_build_object('status', 200, 'data', jsonb_build_object(
    'modoPausa', d->'modoPausa', 'diasAvisoPlan', d->'diasAvisoPlan', 'mensajeRecordatorio', d->'mensajeRecordatorio', 'alumnos', al));
end $$;

-- solo estas funciones quedan abiertas para la app
revoke all on all functions in schema tb_priv from public, anon, authenticated;
do $$ declare f text; begin
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'tb\_%' loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end $$;
notify pgrst, 'reload schema';
