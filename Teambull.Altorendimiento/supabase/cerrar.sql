-- Team Bull — cerrar las tablas a la clave pública (correr DESPUÉS de seguridad.sql y de probar
-- que se entra bien). Saca la regla "Permitir lectura y escritura" que dejaba pasar a cualquiera.
-- Desde acá, la única puerta son las funciones tb_* (con usuario y contraseña).
drop policy if exists "Permitir lectura y escritura" on public.team_data;
drop policy if exists "Permitir lectura y escritura" on public.push_subscriptions;
alter table public.team_data enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.team_data_backups enable row level security;
revoke all on public.team_data, public.push_subscriptions, public.team_data_backups from anon, authenticated;

-- Para volver atrás (solo si algo falla):
--   create policy "Permitir lectura y escritura" on public.team_data for all using (true) with check (true);
--   create policy "Permitir lectura y escritura" on public.push_subscriptions for all using (true) with check (true);
--   grant all on public.team_data, public.push_subscriptions to anon;
