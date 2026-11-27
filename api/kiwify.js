// Rota Clara · recebe os avisos (webhooks) da Kiwify e libera ou bloqueia o acesso.
// Variáveis de ambiente (configuradas no painel da Vercel, NUNCA no código):
//   SUPABASE_URL                 ex.: https://xxxx.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY    chave secreta (secret / service_role) do Supabase
//   KIWIFY_WEBHOOK_KEY           palavra secreta que vai no fim do endereço do webhook (?key=...)
//   SITE_URL                     ex.: https://rotaclara-beta.vercel.app

const crypto = require('crypto');

const STATUS = {
  // nomes do painel da Kiwify e nomes técnicos que podem vir no aviso
  compra_aprovada: 'ativa', order_approved: 'ativa', paid: 'ativa', approved: 'ativa',
  subscription_renewed: 'ativa', assinatura_renovada: 'ativa',
  subscription_late: 'atraso', assinatura_atrasada: 'atraso', waiting_payment: null,
  subscription_canceled: 'cancelada', assinatura_cancelada: 'cancelada',
  compra_reembolsada: 'reembolso', order_refunded: 'reembolso', refunded: 'reembolso',
  chargeback: 'reembolso', chargedback: 'reembolso'
};

const pick = (o, paths) => {
  for (const p of paths) {
    let v = o;
    for (const k of p.split('.')) { v = v == null ? undefined : v[k]; }
    if (v != null && v !== '') return v;
  }
  return undefined;
};

const safeEq = (a, b) => {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};

module.exports = async (req, res) => {
  if (req.method === 'GET') return res.status(200).json({ ok: true, servico: 'rota-clara-webhook' });
  if (req.method !== 'POST') return res.status(405).json({ ok: false });

  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, KIWIFY_WEBHOOK_KEY, SITE_URL } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !KIWIFY_WEBHOOK_KEY) return res.status(500).json({ ok: false, erro: 'configuracao' });
  if (!safeEq(req.query && req.query.key, KIWIFY_WEBHOOK_KEY)) return res.status(401).json({ ok: false });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  body = body || {};

  const evento = String(pick(body, ['webhook_event_type', 'event', 'trigger', 'order_status']) || 'desconhecido').toLowerCase();
  const email = String(pick(body, ['Customer.email', 'customer.email', 'Customer.Email', 'email', 'buyer.email']) || '').trim().toLowerCase();
  const pedido = pick(body, ['order_id', 'order_ref', 'id', 'Subscription.id']);
  const produto = pick(body, ['Product.product_name', 'product.name', 'Product.name', 'product_name']);
  const fim = pick(body, ['Subscription.next_payment', 'subscription.next_payment', 'Subscription.charges.future.0.charge_date']);

  const H = { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SUPABASE_SERVICE_ROLE_KEY, 'Content-Type': 'application/json' };
  const rest = (path, opt) => fetch(SUPABASE_URL + '/rest/v1/' + path, Object.assign({ headers: H }, opt));

  // 1. Registra o aviso (o mesmo aviso repetido é ignorado)
  const chave = pedido ? evento + ':' + pedido : null;
  const reg = await rest('eventos_pagamento?on_conflict=chave', {
    method: 'POST',
    headers: Object.assign({}, H, { Prefer: 'resolution=ignore-duplicates,return=representation' }),
    body: JSON.stringify({ chave: chave, evento: evento, email: email || null, pedido: pedido ? String(pedido) : null, conteudo: body })
  });
  const regRows = reg.ok ? await reg.json() : [];
  if (reg.ok && chave && Array.isArray(regRows) && regRows.length === 0) return res.status(200).json({ ok: true, repetido: true });
  const regId = Array.isArray(regRows) && regRows[0] ? regRows[0].id : null;
  const marca = async (resultado) => { if (regId) await rest('eventos_pagamento?id=eq.' + regId, { method: 'PATCH', body: JSON.stringify({ resultado: resultado, processado_em: new Date().toISOString() }) }); };

  const novo = Object.prototype.hasOwnProperty.call(STATUS, evento) ? STATUS[evento] : undefined;
  if (!email || novo == null) { await marca(!email ? 'sem e-mail' : 'evento so registrado'); return res.status(200).json({ ok: true, registrado: true }); }

  try {
    const linha = { email: email, status: novo, atualizado_em: new Date().toISOString() };
    if (produto) linha.produto = String(produto);
    if (fim) linha.fim_periodo = new Date(fim).toISOString();
    if (novo === 'atraso') {
      // o atraso conta a partir do primeiro aviso; avisos repetidos não reiniciam o prazo
      const cur = await rest('assinaturas?select=status,atraso_desde&email=eq.' + encodeURIComponent(email));
      const cr = cur.ok ? await cur.json() : [];
      if (!(cr[0] && cr[0].status === 'atraso' && cr[0].atraso_desde)) linha.atraso_desde = new Date().toISOString();
    }
    if (novo === 'ativa') linha.atraso_desde = null;

    // 2. Compra aprovada: cria o usuário e manda o e-mail "criar senha" (convite)
    if (novo === 'ativa') {
      const atual = await rest('assinaturas?select=user_id&email=eq.' + encodeURIComponent(email));
      const rows = atual.ok ? await atual.json() : [];
      if (!rows[0] || !rows[0].user_id) {
        const redir = SITE_URL ? '?redirect_to=' + encodeURIComponent(SITE_URL) : '';
        const inv = await fetch(SUPABASE_URL + '/auth/v1/invite' + redir, { method: 'POST', headers: H, body: JSON.stringify({ email: email }) });
        const invJ = await inv.json().catch(() => ({}));
        if (inv.ok && invJ.id) linha.user_id = invJ.id;
        else {
          // já existe um usuário com esse e-mail: procura o id dele
          const lst = await fetch(SUPABASE_URL + '/auth/v1/admin/users?per_page=1000', { headers: H });
          const lj = lst.ok ? await lst.json() : {};
          const found = (lj.users || []).find((x) => String(x.email || '').toLowerCase() === email);
          if (found) linha.user_id = found.id;
        }
      }
    }

    // 3. Atualiza a assinatura
    const up = await rest('assinaturas?on_conflict=email', {
      method: 'POST',
      headers: Object.assign({}, H, { Prefer: 'resolution=merge-duplicates' }),
      body: JSON.stringify(linha)
    });
    await marca(up.ok ? 'ok: ' + novo : 'erro ao gravar assinatura ' + up.status);
    return res.status(200).json({ ok: true });
  } catch (e) {
    await marca('erro: ' + String(e && e.message || e).slice(0, 200));
    return res.status(500).json({ ok: false });
  }
};
