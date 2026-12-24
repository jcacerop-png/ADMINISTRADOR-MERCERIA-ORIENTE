-- ============================================================================
-- MERCERÍA ORIENTE · Actualización 19: Sistema de Pedidos en Tiempo Real
-- ----------------------------------------------------------------------------
-- Ejecutar TODO en Supabase → SQL Editor → Run:
--   https://supabase.com/dashboard/project/rilvpaopsnstcemtshlo/sql/new
--
-- Es 100% seguro e idempotente (puedes ejecutarlo varias veces).
-- NO borra ni modifica productos, categorías, fotos, ventas Cashea ni cierres.
--
-- Qué agrega:
--   1. Función segura public.es_admin_merceria() que identifica las cuentas
--      autorizadas del panel sin lanzar excepciones en políticas RLS.
--   2. Tabla public.pedidos con cola FIFO (más antiguo primero), estados
--      ('pendiente', 'aceptado', 'aceptado_con_condiciones', 'rechazado'),
--      totales en USD y Bs. con tasa BCV, modalidad de entrega, método de pago,
--      aceptación de políticas, notas y motivo de rechazo.
--   3. Activación de Supabase Realtime (REPLICA IDENTITY FULL + publicación
--      supabase_realtime) para notificaciones instantáneas en catálogo y panel.
--   4. Políticas RLS seguras:
--      - Clientes anónimos pueden crear pedidos pendientes aceptando políticas
--        y consultar/escuchar pedidos de las últimas 24 h.
--      - Solo administradores autenticados de Mercería Oriente pueden ver todo
--        el historial, aceptar, aceptar con condiciones, rechazar o eliminar.
-- ============================================================================

begin;

-- 1) Función auxiliar RLS para validar administradores de Mercería Oriente
create or replace function public.es_admin_merceria()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select lower(btrim(coalesce(auth.jwt() ->> 'email', ''))) in (
    'rodolfo019@merceria.com',
    'administrador029@merceria.com'
  );
$$;

revoke all on function public.es_admin_merceria() from public;
grant execute on function public.es_admin_merceria() to anon, authenticated;

-- 2) Tabla public.pedidos para pedidos en tiempo real (Cola FIFO)
create table if not exists public.pedidos (
  id uuid primary key default gen_random_uuid(),
  codigo_pedido text not null unique,
  cliente_nombre text not null check (char_length(trim(cliente_nombre)) between 1 and 120),
  cliente_telefono text not null check (char_length(trim(cliente_telefono)) between 7 and 30),
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  total_usd numeric(10, 2) not null default 0 check (total_usd >= 0),
  total_bs numeric(14, 2),
  tasa_bcv numeric(12, 4),
  estado text not null default 'pendiente'
    check (estado in ('pendiente', 'aceptado', 'aceptado_con_condiciones', 'rechazado')),
  motivo_rechazo text not null default '',
  nota_admin text not null default '',
  acepto_politicas boolean not null default false,
  entrega_modo text not null default 'pickup' check (entrega_modo in ('pickup', 'delivery')),
  entrega_zona text not null default '' check (char_length(entrega_zona) <= 160),
  metodo_pago text not null default '' check (char_length(metodo_pago) <= 80),
  notas_cliente text not null default '' check (char_length(notas_cliente) <= 400),
  origen text not null default 'web',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Índices (incluye índice ascendente para cola FIFO)
create index if not exists idx_pedidos_created_asc on public.pedidos (created_at asc);
create index if not exists idx_pedidos_estado_created_asc on public.pedidos (estado, created_at asc);
create index if not exists idx_pedidos_codigo on public.pedidos (codigo_pedido);

-- Trigger updated_at
create or replace function public.set_pedidos_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_pedidos_updated on public.pedidos;
create trigger trg_pedidos_updated
  before update on public.pedidos
  for each row execute function public.set_pedidos_updated_at();

-- 3) Habilitar Supabase Realtime en public.pedidos
alter table public.pedidos replica identity full;

do $$
begin
  alter publication supabase_realtime add table public.pedidos;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;

-- 4) Permisos y políticas RLS para public.pedidos
alter table public.pedidos enable row level security;

revoke all on public.pedidos from anon, authenticated;
grant insert, select on public.pedidos to anon;
grant select, insert, update, delete on public.pedidos to authenticated;

-- El cliente (anónimo o autenticado) puede crear pedidos nuevos aceptando políticas
drop policy if exists "pedidos_public_insert" on public.pedidos;
create policy "pedidos_public_insert" on public.pedidos
  for insert to anon, authenticated
  with check (
    estado = 'pendiente'
    and acepto_politicas = true
    and total_usd >= 0
  );

-- Permite al cliente escuchar vía Realtime / consultar el estado de su pedido reciente
-- (solo lectura limitada a pedidos de las últimas 24 h; no puede editar ni borrar)
drop policy if exists "pedidos_public_track_select" on public.pedidos;
create policy "pedidos_public_track_select" on public.pedidos
  for select to anon
  using (created_at > now() - interval '24 hours');

-- Solo administradores autenticados de Mercería Oriente pueden ver todo el historial,
-- aceptar, aceptar con condiciones, rechazar o eliminar pedidos
drop policy if exists "pedidos_admin_all" on public.pedidos;
create policy "pedidos_admin_all" on public.pedidos
  for all to authenticated
  using (public.es_admin_merceria())
  with check (public.es_admin_merceria());

commit;

-- Verificación rápida
select 'Tabla public.pedidos lista para Mercería Oriente' as estado, count(*) as total_pedidos
  from public.pedidos;
