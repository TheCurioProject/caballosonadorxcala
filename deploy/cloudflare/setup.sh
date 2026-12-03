#!/usr/bin/env bash
# Una sola vez, en tu Mac: crea en tu cuenta de Cloudflare el almacenamiento que
# usa la caché del sitio (R2 + D1) y anota el id de D1 en wrangler.jsonc.
# Uso:  npm run cf:setup
set -euo pipefail
source "$(dirname "$0")/lib.sh"

wr whoami >/dev/null 2>&1 || wr login
wr whoami | grep -iE "account|email" | head -5 || true

echo "→ Bucket R2 para la caché de páginas (caballosonador-cache)"
wr r2 bucket create caballosonador-cache 2>&1 | grep -vi "already exists" || true

echo "→ Base D1 para revalidaciones (caballosonador-tags)"
wr d1 create caballosonador-tags 2>&1 | grep -vi "already exists" || true
ID=$(wr d1 info caballosonador-tags --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);process.stdout.write(j.uuid||j.database_id||"")}catch{}})')
if [ -z "$ID" ]; then
  ID=$(wr d1 list --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const d=JSON.parse(s).find(x=>x.name==="caballosonador-tags");process.stdout.write(d?d.uuid:"")})')
fi
[ -n "$ID" ] || { echo "No pude leer el id de D1; cópialo de 'npx wrangler d1 list' a wrangler.jsonc"; exit 1; }
sed -i '' -E "s/\"database_id\": \"[0-9a-f-]+\"/\"database_id\": \"$ID\"/" wrangler.jsonc
echo "→ wrangler.jsonc ahora usa la base D1 $ID"
echo
echo "Listo. Haz commit de wrangler.jsonc y sigue con el paso 4 de deploy/cloudflare/README.md"
