#!/usr/bin/env bash
# Sube (o actualiza) todos los secretos del Worker desde ~/cala-cloudflare.env.
# Uso:  npm run cf:secrets            (o: npm run cf:secrets -- otra/ruta.env)
set -euo pipefail
source "$(dirname "$0")/lib.sh"
FILE=${1:-$HOME/cala-cloudflare.env}
[ -f "$FILE" ] || { echo "No existe $FILE. Créalo con: bash deploy/cloudflare/armar-secretos.sh"; exit 1; }
DIR=$(mktemp -d); trap 'rm -rf "$DIR"' EXIT; TMP="$DIR/secretos.env"; (umask 077; : > "$TMP")
# Solo líneas NOMBRE=valor con valor; sin comentarios ni vacías.
grep -E '^[A-Z0-9_]+=.+' "$FILE" | grep -vE '^(DATA_BACKEND|CALA_PUBLIC_ORIGIN|CRONS_ACTIVE)=' > "$TMP" || true
echo "Subiendo $(wc -l < "$TMP" | tr -d ' ') secretos al Worker caballosonador…"
wr secret bulk "$TMP"
