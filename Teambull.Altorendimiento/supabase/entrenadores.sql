-- =====================================================================================
-- Team Bull — entrenadores con acceso limitado (15/12/2026)
--
-- Se corre DESPUÉS de seguridad.sql (lo completa; se puede correr más de una vez).
--   * El creador de la app (el entrenador marcado "principal", o si no el primero de la lista)
--     sigue viendo y guardando todo, igual que antes.
--   * Cualquier otro entrenador recibe SOLO los alumnos que puede ver:
--       - los de los subgrupos que el creador le habilitó (coach.ve.subgrupos),
--       - los alumnos sueltos que le habilitó (coach.ve.alumnos),
--       - los que creó él o le compartieron (alumno.coachIds),
--       - y, si el creador nunca le configuró nada (entrenador viejo sin "ve"), los "de todos".
--     Solo recibe sus propias plantillas. Las contraseñas de los demás entrenadores no le llegan. Al guardar, solo se toman sus
--     cambios en esos alumnos (más los alumnos nuevos que cree); no puede cambiar a quién ve,
--     los subgrupos, ni los entrenadores, ni restaurar copias.
-- La app aplica la misma regla en pantalla (coachVeAlumno en src/App.jsx).
-- =====================================================================================

create or replace function tb_priv.creador(data jsonb) returns text language sql immutable as $$
  select coalesce(
    (select c->>'id' from jsonb_array_elements(coalesce(data->'coaches', '[]')) c where (c->'principal') = 'true'::jsonb limit 1),
    data->'coaches'->0->>'id')
$$;

-- El entrenador (jsonb) si el pase es de un entrenador que NO es el creador; si no, null.
create or replace function tb_priv.coach_limitado(data jsonb, p jsonb) returns jsonb language sql immutable as $$
  select case when p->>'r' = 'coach' and p->>'i' is distinct from tb_priv.creador(data) then
    (select c from jsonb_array_elements(coalesce(data->'coaches', '[]')) c where c->>'id' = p->>'i' limit 1) end
$$;

-- Una plantilla es de un entrenador si figura en sus coachIds (las viejas o de base son del creador).
create or replace function tb_priv.plantilla_de(t jsonb, coach_id text) returns boolean language sql immutable as $$
  select coalesce(jsonb_typeof(t->'coachIds') = 'array' and (t->'coachIds') ? coach_id, false)
$$;

create or replace function tb_priv.coach_ve(a jsonb, c jsonb) returns boolean language sql immutable as $$
  select case
    when c is null or a is null then false
    when jsonb_typeof(a->'coachIds') = 'array' and (a->'coachIds') ? (c->>'id') then true
    when jsonb_typeof(c->'ve') = 'object' then
      (jsonb_typeof(c->'ve'->'subgrupos') = 'array' and a->>'plantelGrupoId' is not null and (c->'ve'->'subgrupos') ? (a->>'plantelGrupoId'))
      or (jsonb_typeof(c->'ve'->'alumnos') = 'array' and (c->'ve'->'alumnos') ? (a->>'id'))
    else coalesce(jsonb_typeof(a->'coachIds'), 'null') = 'null'
  end
$$;

-- lo que ve cada uno
create or replace function tb_priv.vista(data jsonb, p jsonb) returns jsonb language plpgsql stable as $$
declare c jsonb;
begin
  if data is null then return null; end if;
  if p->>'r' = 'coach' then
    c := tb_priv.coach_limitado(data, p);
    if c is null then return data; end if;
    return data || jsonb_build_object(
      'coaches', coalesce((select jsonb_agg(case when x->>'id' = p->>'i' then x else x - 'password' - 'recoveryPin' end order by o)
        from jsonb_array_elements(coalesce(data->'coaches', '[]')) with ordinality t(x, o)), '[]'),
      'alumnos', coalesce((select jsonb_agg(a order by o)
        from jsonb_array_elements(coalesce(data->'alumnos', '[]')) with ordinality t(a, o) where tb_priv.coach_ve(a, c)), '[]'),
      'logActividad', coalesce((select jsonb_agg(l order by o)
        from jsonb_array_elements(coalesce(data->'logActividad', '[]')) with ordinality t(l, o) where l->>'coachId' = p->>'i'), '[]'),
      'templates', coalesce((select jsonb_agg(x order by o)
        from jsonb_array_elements(case when jsonb_typeof(data->'templates') = 'array' then data->'templates' else '[]' end) with ordinality t(x, o)
        where tb_priv.plantilla_de(x, p->>'i')), '[]'));
  end if;
  return data || jsonb_build_object(
    'coaches', coalesce((select jsonb_agg(x - 'password' - 'recoveryPin') from jsonb_array_elements(coalesce(data->'coaches', '[]')) x), '[]'),
    'alumnos', coalesce((select jsonb_agg(case when a->>'id' = p->>'i' then a else jsonb_strip_nulls(jsonb_build_object(
        'id', a->'id', 'nombre', a->'nombre', 'activo', a->'activo', 'plantelGrupoId', a->'plantelGrupoId')) || jsonb_build_object('reacciones', coalesce(a->'reacciones', '[]'))
      end) from jsonb_array_elements(coalesce(data->'alumnos', '[]')) a), '[]'),
    'logActividad', '[]'::jsonb);
end $$;

-- Lo que guarda un entrenador limitado, combinado con lo que hay en la nube.
create or replace function tb_priv.combinar_limitado(actual jsonb, nuevo jsonb, c jsonb) returns jsonb language plpgsql stable as $$
declare res jsonb := '[]'::jsonb; x jsonb; y jsonb; k text; yo jsonb; coaches jsonb; log jsonb; uid numeric;
  ids_nube text[];
begin
  select coalesce(array_agg(v->>'id'), '{}') into ids_nube from jsonb_array_elements(coalesce(actual->'alumnos', '[]')) v;
  -- sus alumnos: se toman sus cambios (menos a quién pertenece y en qué subgrupo está)
  for x in select v from jsonb_array_elements(coalesce(actual->'alumnos', '[]')) with ordinality t(v, o) order by o loop
    if tb_priv.coach_ve(x, c) then
      y := null;
      select v into y from jsonb_array_elements(nuevo->'alumnos') v where v->>'id' = x->>'id' limit 1;
      if y is not null and jsonb_typeof(y) = 'object' then
        foreach k in array array['id', 'coachIds', 'plantelGrupoId'] loop
          if x ? k then y := y || jsonb_build_object(k, x->k); else y := y - k; end if;
        end loop;
        x := y;
      end if;
    end if;
    res := res || jsonb_build_array(x);
  end loop;
  -- alumnos nuevos que creó: quedan a su nombre
  for y in select v from jsonb_array_elements(nuevo->'alumnos') v
           where jsonb_typeof(v) = 'object' and v->>'id' is not null and not (v->>'id' = any(ids_nube)) loop
    y := y || jsonb_build_object('coachIds', jsonb_build_array(c->>'id'));
    if not (jsonb_typeof(c->'ve'->'subgrupos') = 'array' and y->>'plantelGrupoId' is not null and (c->'ve'->'subgrupos') ? (y->>'plantelGrupoId')) then
      y := y || jsonb_build_object('plantelGrupoId', null);
    end if;
    res := res || jsonb_build_array(y);
  end loop;
  -- entrenadores: solo puede cambiar sus propios datos (contraseña, PIN, teléfono, nombre)
  select v into yo from jsonb_array_elements(coalesce(nuevo->'coaches', '[]')) v where v->>'id' = c->>'id' limit 1;
  select jsonb_agg(case when v->>'id' = c->>'id' and yo is not null then v || jsonb_strip_nulls(jsonb_build_object(
      'password', case when jsonb_typeof(yo->'password') = 'string' then yo->'password' end,
      'recoveryPin', case when jsonb_typeof(yo->'recoveryPin') = 'string' then yo->'recoveryPin' end,
      'telefono', case when jsonb_typeof(yo->'telefono') = 'string' then yo->'telefono' end,
      'nombre', case when jsonb_typeof(yo->'nombre') = 'string' then yo->'nombre' end)) else v end order by o)
    into coaches from jsonb_array_elements(coalesce(actual->'coaches', '[]')) with ordinality t(v, o);
  -- actividad: se suman sus anotaciones nuevas
  select coalesce(jsonb_agg(l order by o), '[]') into log from (
    select l, o from jsonb_array_elements(case when jsonb_typeof(nuevo->'logActividad') = 'array' then nuevo->'logActividad' else '[]' end) with ordinality t(l, o)
    where l->>'coachId' = c->>'id' and not exists (select 1 from jsonb_array_elements(coalesce(actual->'logActividad', '[]')) w where w->>'id' = l->>'id')
    union all
    select l, 1000000 + o from jsonb_array_elements(coalesce(actual->'logActividad', '[]')) with ordinality t(l, o)
    order by o limit 50) z;
  uid := greatest(coalesce((actual->>'_uidMax')::numeric, 0), coalesce((case when jsonb_typeof(nuevo->'_uidMax') = 'number' then (nuevo->>'_uidMax')::numeric end), 0));
  x := actual || jsonb_build_object('alumnos', res, 'coaches', coalesce(coaches, actual->'coaches'), 'logActividad', log, '_uidMax', uid);
  -- lo compartido de la biblioteca sí lo puede tocar
  -- plantillas: las suyas salen de lo que mandó (puede crear, cambiar y borrar); las demás quedan como están
  x := x || jsonb_build_object('templates', coalesce((
    select jsonb_agg(v order by o) from (
      select v, o from jsonb_array_elements(case when jsonb_typeof(actual->'templates') = 'array' then actual->'templates' else '[]' end) with ordinality t(v, o)
        where not tb_priv.plantilla_de(v, c->>'id')
      union all
      select v, 1000000 + o from jsonb_array_elements(case when jsonb_typeof(nuevo->'templates') = 'array' then nuevo->'templates' else '[]' end) with ordinality t(v, o)
        where tb_priv.plantilla_de(v, c->>'id')
          and not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(actual->'templates') = 'array' then actual->'templates' else '[]' end) w
                          where w->>'id' = v->>'id' and not tb_priv.plantilla_de(w, c->>'id'))) z), '[]'));
  foreach k in array array['ejerciciosCustom', 'videosGuardados', 'favoritosIds', 'ejerciciosOcultosIds', 'rolesPersonalizados', 'gruposMuscularesPersonalizados'] loop
    if nuevo ? k then x := x || jsonb_build_object(k, nuevo->k); end if;
  end loop;
  return x;
end $$;

create or replace function public.tb_guardar(p_token text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare actual jsonb; p jsonb; c jsonb; mio jsonb; en_nube jsonb; ficha jsonb; k text; uid numeric;
begin
  if p_data is null or jsonb_typeof(p_data->'alumnos') <> 'array' then return jsonb_build_object('status', 400, 'error', 'Datos inválidos.'); end if;
  select x.data into actual from public.team_data x where x.id = 'main' for update;
  p := tb_priv.leer_pase(p_token, actual);
  if p is null then return jsonb_build_object('status', 401, 'seguro', true, 'error', 'Tenés que ingresar de nuevo.'); end if;
  if p->>'r' = 'coach' then
    perform tb_priv.copia_del_dia(actual, false);
    c := tb_priv.coach_limitado(actual, p);
    if c is null then
      return jsonb_build_object('status', 200, 'ok', true, 'updated_at', tb_priv.escribir(p_data));
    end if;
    return jsonb_build_object('status', 200, 'ok', true, 'updated_at', tb_priv.escribir(tb_priv.combinar_limitado(actual, p_data, c)));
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

-- copias de seguridad: solo el creador
create or replace function public.tb_copias(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare p jsonb; d jsonb;
begin
  select data into d from public.team_data where id = 'main';
  p := tb_priv.leer_pase(p_token, d);
  if p is null or p->>'r' <> 'coach' or tb_priv.coach_limitado(d, p) is not null then return jsonb_build_object('status', 401, 'error', 'Solo el coach.'); end if;
  return jsonb_build_object('status', 200, 'tabla', true, 'copias',
    coalesce((select jsonb_agg(jsonb_build_object('id', id, 'created_at', created_at) order by created_at desc) from (select id, created_at from public.team_data_backups order by created_at desc limit 60) b), '[]'));
end $$;

create or replace function public.tb_restaurar(p_token text, p_copia bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare p jsonb; actual jsonb; copia jsonb;
begin
  select data into actual from public.team_data where id = 'main' for update;
  p := tb_priv.leer_pase(p_token, actual);
  if p is null or p->>'r' <> 'coach' or tb_priv.coach_limitado(actual, p) is not null then return jsonb_build_object('status', 401, 'error', 'Solo el coach.'); end if;
  select data into copia from public.team_data_backups where id = p_copia;
  if copia is null then return jsonb_build_object('status', 404, 'error', 'No encontramos esa copia.'); end if;
  perform tb_priv.copia_del_dia(actual, true);
  perform tb_priv.escribir(copia);
  return jsonb_build_object('status', 200, 'ok', true, 'data', copia);
end $$;

-- avisos: un entrenador limitado solo a sus alumnos
create or replace function public.tb_destinos(p_token text, p_user_id text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare p jsonb; d jsonb; c jsonb;
begin
  if not tb_priv.es_cron(p_token, false) then
    select data into d from public.team_data where id = 'main';
    p := tb_priv.leer_pase(p_token, d);
    if p is null then return jsonb_build_object('status', 401, 'error', 'Tenés que ingresar de nuevo.'); end if;
    if p->>'r' <> 'coach' and p_user_id <> 'coach' then return jsonb_build_object('status', 403, 'error', 'No podés mandarle avisos a esa persona.'); end if;
    c := tb_priv.coach_limitado(d, p);
    if c is not null and p_user_id <> 'coach' and not exists (
      select 1 from jsonb_array_elements(coalesce(d->'alumnos', '[]')) a where a->>'id' = p_user_id and tb_priv.coach_ve(a, c)) then
      return jsonb_build_object('status', 403, 'error', 'No podés mandarle avisos a esa persona.');
    end if;
  end if;
  return jsonb_build_object('status', 200, 'subs',
    coalesce((select jsonb_agg(jsonb_build_object('id', id, 'subscription', subscription)) from public.push_subscriptions where user_id = p_user_id), '[]'));
end $$;

revoke all on all functions in schema tb_priv from public, anon, authenticated;
do $$ declare f text; begin
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'tb\_%' loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end $$;
notify pgrst, 'reload schema';
