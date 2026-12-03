#!/usr/bin/env bash
# En tu Mac: arma ~/cala-cloudflare.env con los valores que ya existen en los
# .env locales del proyecto y lista los que faltan (cópialos de Vercel).
# Uso:  bash deploy/cloudflare/armar-secretos.sh
set -euo pipefail
KIT=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$KIT/../.." && pwd)
OUT="$HOME/cala-cloudflare.env"

# Solo estas se toman de los .env locales (las demás pueden ser de pruebas o del sitio viejo).
SAFE="NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY NEXT_PUBLIC_SUPABASE_ANON_KEY
SUPABASE_DATABASE_URL SUPABASE_SERVICE_ROLE_KEY CALA_ORGANIZATION_ID CALA_DEFAULT_PROPERTY_ID CLOUDINARY_URL"

lookup() { # clave → valor del primer .env que la tenga
  local f v
  for f in "$ROOT/.env.local" "$ROOT/.env"; do
    [ -f "$f" ] || continue
    v=$(sed -n "s/^$1=//p" "$f" | tail -n1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/")
    [ -n "$v" ] && { printf '%s' "$v"; return; }
  done
}

if [ -f "$OUT" ]; then
  echo "$OUT ya existe; no lo sobrescribo. Bórralo si quieres generarlo de nuevo."; exit 1
fi
umask 077
missing=()
while IFS= read -r line; do
  if [[ "$line" =~ ^([A-Z0-9_]+)=(.*)$ ]]; then
    k=${BASH_REMATCH[1]} v=${BASH_REMATCH[2]}
    if [ -z "$v" ] && [[ " $(echo $SAFE) " == *" $k "* ]]; then v=$(lookup "$k" || true); fi
    [ -z "$v" ] && missing+=("$k")
    printf '%s=%s\n' "$k" "$v"
  else
    printf '%s\n' "$line"
  fi
done <"$KIT/secretos.example" >"$OUT"
chmod 600 "$OUT"

echo "Creado $OUT (solo tú puedes leerlo)."
echo
echo "Copia de Vercel (caballosonadorxcala → Settings → Environment Variables) y pega en ese archivo:"
for k in ${missing[@]+"${missing[@]}"}; do echo "  - $k"; done
echo
echo "Si alguna no existe en Vercel, borra esa línea. Ábrelo con:  open -e \"$OUT\""
