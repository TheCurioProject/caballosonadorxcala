# Utilidades comunes para los scripts de Cloudflare.
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$ROOT"
# wrangler necesita Node 22.12 o más nuevo; si nvm tiene uno, úsalo.
node_ok() { node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)' 2>/dev/null; }
if ! node_ok; then
  for d in "$HOME"/.nvm/versions/node/v2[2-9].*/bin; do
    [ -x "$d/node" ] && PATH="$d:$PATH" && node_ok && break
  done
fi
node_ok || { echo "Necesitas Node 22.12+ (instálalo con: nvm install 22)"; exit 1; }
wr() { npx --yes wrangler "$@"; }
