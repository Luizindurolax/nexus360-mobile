/**
 * build.js — Nexus360 PWA
 * Injeta credenciais Supabase no index.html antes do deploy no Vercel.
 *
 * Variáveis de ambiente esperadas (Vercel ↔ Supabase):
 *   SUPABASE_URL          ou  NEXT_PUBLIC_SUPABASE_URL
 *   SUPABASE_ANON_KEY     ou  NEXT_PUBLIC_SUPABASE_ANON_KEY
 */

const fs   = require('fs');
const path = require('path');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');

// ── Credenciais padrão (fallback fixo) ───────────────────────────────────────
const DEFAULT_URL = 'https://phmyhgjtxztzjzmkjfvt.supabase.co';
const DEFAULT_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBobXloZ2p0eHp0emp6bWtqZnZ0Iiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc4MTI3MTg4NSwiZXhwIjoyMDk2ODQ3ODg1fQ.VQr6UkQeCtQggJ5Hy0l-kr7JwgmObDesPFQ7t4wsXFk';

// ── Lê credenciais das env vars (ou usa fallback) ─────────────────────────────
const SUPABASE_URL =
  process.env.SUPABASE_URL ||
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  DEFAULT_URL;

const SUPABASE_ANON_KEY =
  process.env.SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  DEFAULT_KEY;

console.log(`✅ URL:  ${SUPABASE_URL}`);
console.log(`✅ KEY:  ${SUPABASE_ANON_KEY.substring(0, 24)}...`);

// ── Cria pasta dist/ ──────────────────────────────────────────────────────────
if (!fs.existsSync(DIST)) {
  fs.mkdirSync(DIST, { recursive: true });
}

// ── Processa index.html ───────────────────────────────────────────────────────
const htmlSrc = path.join(ROOT, 'index.html');
let html = fs.readFileSync(htmlSrc, 'utf8');
html = html.replace(/__SUPABASE_URL__/g,      SUPABASE_URL);
html = html.replace(/__SUPABASE_ANON_KEY__/g, SUPABASE_ANON_KEY);

// ── Salva index.html ──────────────────────────────────────────────────────────
fs.writeFileSync(path.join(DIST, 'index.html'), html, 'utf8');
console.log('  ✓ index.html (credenciais injetadas)');

// ── Copia arquivos estáticos ──────────────────────────────────────────────────
const staticFiles = ['manifest.json', 'sw.js', 'icon-192.png', 'icon-512.png', 'vercel.json', 'nuke.html', 'nexus360_users.json'];
for (const f of staticFiles) {
  const src = path.join(ROOT, f);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(DIST, f));
    console.log('  ✓ ' + f);
  }
}

// ── Copia pasta api/ → dist/api/ ──────────────────────────────────────────────
const apiSrc  = path.join(ROOT, 'api');
const apiDist = path.join(DIST, 'api');
if (fs.existsSync(apiSrc)) {
  if (!fs.existsSync(apiDist)) fs.mkdirSync(apiDist, { recursive: true });
  for (const f of fs.readdirSync(apiSrc)) {
    fs.copyFileSync(path.join(apiSrc, f), path.join(apiDist, f));
    console.log('  ✓ api/' + f);
  }
}

// ── Garante .vercel/project.json aponta para o projeto certo ──────────────────
const vercelDir = path.join(DIST, '.vercel');
if (!fs.existsSync(vercelDir)) fs.mkdirSync(vercelDir, { recursive: true });
fs.writeFileSync(
  path.join(vercelDir, 'project.json'),
  JSON.stringify({
    projectId:   'prj_0mbJqX6NS9D0hCxCNtHV4rRadaUj',
    orgId:       'team_bzHIi9Hy1348CaTTYDcsojVx',
    projectName: 'nexus360-mobile',
  }),
  'utf8'
);
console.log('  ✓ .vercel/project.json → nexus360-mobile');

console.log('\n🚀 Build concluído → dist/');
