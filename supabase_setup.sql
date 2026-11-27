-- Rota Clara · tabelas de acesso e assinatura
-- Cole tudo no Supabase > SQL Editor > New query e clique em Run.

create table if not exists public.assinaturas (
  email         text primary key,
  user_id       uuid references auth.users(id) on delete set null,
  status        text not null default 'ativa',   -- ativa, atraso, cancelada, reembolso, suspensa
  produto       text,
  atraso_desde  timestamptz,
  fim_periodo   timestamptz,
  atualizado_em timestamptz not null default now()
);
create index if not exists assinaturas_user_id_idx on public.assinaturas(user_id);

create table if not exists public.eventos_pagamento (
  id            bigint generated always as identity primary key,
  chave         text unique,          -- evento + pedido: evita processar o mesmo aviso duas vezes
  evento        text,
  email         text,
  pedido        text,
  conteudo      jsonb,
  recebido_em   timestamptz not null default now(),
  processado_em timestamptz,
  resultado     text
);

-- Segurança: cada cliente só enxerga a própria assinatura; ninguém lê os avisos pelo site.
alter table public.assinaturas enable row level security;
alter table public.eventos_pagamento enable row level security;

drop policy if exists "cliente le a propria assinatura" on public.assinaturas;
create policy "cliente le a propria assinatura" on public.assinaturas
  for select to authenticated using (auth.uid() = user_id);

grant select on public.assinaturas to authenticated;
grant all on public.assinaturas to service_role;
grant all on public.eventos_pagamento to service_role;
grant usage, select on all sequences in schema public to service_role;
