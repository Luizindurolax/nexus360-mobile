/**
 * api/sync.js — Nexus360 Cloud Sync (Vercel Serverless Function)
 * ================================================================
 * Chamado pelo cron-job.org a cada 3 horas (100% gratuito).
 * Busca pedidos recentes do Bling e atualiza o Supabase.
 *
 * Variáveis de ambiente (configure em Vercel → Settings → Environment Variables):
 *   SUPABASE_URL          — https://xxxx.supabase.co
 *   SUPABASE_SERVICE_KEY  — service_role key do Supabase
 *   BLING_CLIENT_ID       — client_id do app Bling
 *   BLING_CLIENT_SECRET   — client_secret do app Bling
 *   SYNC_SECRET           — token secreto para proteger esta rota
 */

const LOOKBACK_DAYS = 7; // busca últimos 7 dias (overlap para não perder nada)

module.exports = async function handler(req, res) {
  // ── Segurança: valida o token secreto ─────────────────────────────────────
  const secret   = process.env.SYNC_SECRET || '';
  const provided = req.headers['x-sync-secret'] || req.query?.secret || '';
  if (secret && provided !== secret) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const SUPA_URL    = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const SUPA_KEY    = process.env.SUPABASE_SERVICE_KEY || '';
  const BLING_ID     = process.env.BLING_CLIENT_ID || '';
  const BLING_SECRET = process.env.BLING_CLIENT_SECRET || '';

  if (!SUPA_URL || !SUPA_KEY || !BLING_ID || !BLING_SECRET) {
    return res.status(500).json({ error: 'Variáveis de ambiente incompletas' });
  }

  const log = [];
  const ts  = () => new Date().toISOString().slice(11, 19);

  try {
    // 1. Lê token Bling do Supabase
    log.push(`[${ts()}] Lendo token Bling...`);
    const auth = await getBlingAuth(SUPA_URL, SUPA_KEY);
    let { access_token, refresh_token, expires_at } = auth;

    // 2. Renova se expirado (ou próximo de expirar)
    const exp = expires_at ? new Date(expires_at) : new Date(0);
    if (exp <= new Date(Date.now() + 10 * 60 * 1000)) {
      log.push(`[${ts()}] Token expirado — renovando...`);
      const newAuth  = await refreshBlingToken(BLING_ID, BLING_SECRET, refresh_token);
      access_token   = newAuth.access_token;
      refresh_token  = newAuth.refresh_token || refresh_token;
      const expiresIn = parseInt(newAuth.expires_in || '21600') - 300;
      expires_at      = new Date(Date.now() + expiresIn * 1000).toISOString().slice(0, 19);
      await saveBlingAuth(SUPA_URL, SUPA_KEY, access_token, refresh_token, expires_at);
      log.push(`[${ts()}] Token renovado ✓`);
    } else {
      log.push(`[${ts()}] Token válido até ${expires_at} ✓`);
    }

    // Janela de datas
    const dateTo   = fmtDate(new Date());
    const dateFrom = fmtDate(new Date(Date.now() - LOOKBACK_DAYS * 86400000));

    // 3. Busca pedidos de VENDA
    log.push(`[${ts()}] [2/6] Buscando vendas ${dateFrom} → ${dateTo}...`);
    const orders = await fetchAllPages(access_token, 'pedidos/vendas', dateFrom, dateTo, log, ts);
    log.push(`[${ts()}] ${orders.length} vendas encontradas`);

    // 4. Detalhes das vendas (inclui itens)
    log.push(`[${ts()}] [3/6] Buscando detalhes das vendas...`);
    const detailedOrders = await fetchDetails(access_token, orders, 'pedidos/vendas', log, ts);
    const countSales = await upsertRecords(SUPA_URL, SUPA_KEY, detailedOrders, 'sale');
    log.push(`[${ts()}] ${countSales} vendas enviadas ao Supabase ✓`);

    // 5. Busca pedidos de COMPRA
    log.push(`[${ts()}] [4/6] Buscando compras ${dateFrom} → ${dateTo}...`);
    const purchases = await fetchAllPages(access_token, 'pedidos/compras', dateFrom, dateTo, log, ts);
    log.push(`[${ts()}] ${purchases.length} compras encontradas`);

    // 6. Detalhes das compras (inclui itens — necessário para aba CP)
    log.push(`[${ts()}] [5/6] Buscando detalhes das compras...`);
    const detailedPurchases = await fetchDetails(access_token, purchases, 'pedidos/compras', log, ts);
    const countPurch = await upsertRecords(SUPA_URL, SUPA_KEY, detailedPurchases, 'purchase');
    log.push(`[${ts()}] ${countPurch} compras enviadas ao Supabase ✓`);

    // 7. Sincroniza lojas/canais
    log.push(`[${ts()}] [6/6] Sincronizando lojas...`);
    const shops = await fetchShops(access_token);
    if (shops.length) {
      await upsertShops(SUPA_URL, SUPA_KEY, shops);
      log.push(`[${ts()}] ${shops.length} lojas sincronizadas ✓`);
    }

    log.push(`[${ts()}] Sync concluído!`);
    return res.status(200).json({ ok: true, log });

  } catch (err) {
    log.push(`[${ts()}] ERRO: ${err.message}`);
    console.error('[sync] ERRO:', err);
    return res.status(500).json({ ok: false, error: err.message, log });
  }
};

// ── Helpers Supabase ──────────────────────────────────────────────────────────
async function supaReq(url, key, method, path, body, params) {
  let endpoint = `${url}/rest/v1/${path}`;
  if (params) endpoint += '?' + new URLSearchParams(params);
  const r = await fetch(endpoint, {
    method,
    headers: {
      apikey:          key,
      Authorization:   `Bearer ${key}`,
      'Content-Type':  'application/json',
      Prefer:          'resolution=merge-duplicates,return=minimal',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`Supabase ${method} ${path}: ${r.status} ${await r.text()}`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

async function getBlingAuth(url, key) {
  const endpoint = `${url}/rest/v1/raw_records?kind=eq.config&record_id=eq.id%3Abling_auth&select=payload&limit=1`;
  const r = await fetch(endpoint, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  });
  const rows = await r.json();
  if (!rows?.length) throw new Error('Token Bling não encontrado no Supabase. Abra o Nexus360 exe primeiro.');
  return rows[0].payload;
}

async function saveBlingAuth(url, key, access_token, refresh_token, expires_at) {
  const now = new Date().toISOString().slice(0, 19);
  await supaReq(url, key, 'POST', 'raw_records', [{
    kind: 'config', record_id: 'id:bling_auth', record_date: '',
    payload: { id: 'bling_auth', access_token, refresh_token, expires_at, updated_at: now },
    updated_at: now,
  }], { on_conflict: 'kind,record_id' });
}

// ── Helpers Bling ─────────────────────────────────────────────────────────────
async function refreshBlingToken(clientId, clientSecret, refreshToken) {
  const creds = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const r = await fetch('https://www.bling.com.br/Api/v3/oauth/token', {
    method: 'POST',
    headers: {
      Authorization:  `Basic ${creds}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
  });
  if (!r.ok) throw new Error(`Bling OAuth: ${r.status} ${await r.text()}`);
  return r.json();
}

async function blingGet(token, path, params) {
  let url = `https://www.bling.com.br/Api/v3/${path}`;
  if (params) url += '?' + new URLSearchParams(params);
  const r = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  if (!r.ok) throw new Error(`Bling GET ${path}: ${r.status}`);
  return r.json();
}

async function fetchAllPages(token, endpoint, dateFrom, dateTo, log, ts) {
  const all = [];
  let page  = 1;
  while (true) {
    const resp  = await blingGet(token, endpoint, {
      pagina: page, limite: 100,
      dataEmissaoInicial: dateFrom, dataEmissaoFinal: dateTo,
    });
    const batch = resp.data || [];
    all.push(...batch);
    if (batch.length < 100) break;
    page++;
  }
  return all;
}

async function fetchDetails(token, items, endpoint, log, ts) {
  const detailed = [];
  for (let i = 0; i < items.length; i++) {
    const id = items[i].id;
    if (!id) { detailed.push(items[i]); continue; }
    try {
      const resp = await blingGet(token, `${endpoint}/${id}`);
      detailed.push(resp.data || items[i]);
    } catch {
      detailed.push(items[i]);
    }
    if ((i + 1) % 10 === 0) log.push(`[${ts()}]   ${i + 1}/${items.length} detalhados`);
  }
  return detailed;
}

async function fetchShops(token) {
  try {
    const resp = await blingGet(token, 'canais', { pagina: 1, limite: 100 });
    return resp.data || [];
  } catch { return []; }
}

// ── Upsert genérico ───────────────────────────────────────────────────────────
function recordDate(o) {
  for (const f of ['data', 'dataEmissao', 'dataCriacao']) {
    if (o[f]) return String(o[f]).slice(0, 10);
  }
  return '';
}

async function upsertRecords(url, key, records, kind) {
  const now  = new Date().toISOString().slice(0, 19);
  const rows = records.filter(o => o.id).map(o => ({
    kind,
    record_id:   `id:${o.id}`,
    record_date: recordDate(o),
    payload:     o,
    updated_at:  now,
  }));
  for (let i = 0; i < rows.length; i += 200) {
    await supaReq(url, key, 'POST', 'raw_records', rows.slice(i, i + 200), { on_conflict: 'kind,record_id' });
  }
  return rows.length;
}

async function upsertShops(url, key, shops) {
  const now  = new Date().toISOString().slice(0, 19);
  const rows = shops.filter(s => s.id).map(s => ({
    kind: 'shop', record_id: `id:${s.id}`,
    record_date: '', payload: s, updated_at: now,
  }));
  if (rows.length) await supaReq(url, key, 'POST', 'raw_records', rows, { on_conflict: 'kind,record_id' });
}

function fmtDate(d) {
  return d.toISOString().slice(0, 10);
}
