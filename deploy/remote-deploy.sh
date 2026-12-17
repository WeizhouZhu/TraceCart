#!/usr/bin/env bash
set -Eeuo pipefail

readonly ROOT_DIR="/srv/tracecart"
readonly SOURCE_DIR="$ROOT_DIR/source"

cd "$SOURCE_DIR"

# Do not pass runtime database access to dependency hooks, tests or builds.
unset TRACECART_DB TRACECART_TEST_DB TRACECART_DATA_DIR
for name in "${!TRACECART_MYSQL_@}"; do unset "$name"; done
export TRACECART_DB_DRIVER=sqlite
corepack pnpm install --frozen-lockfile
corepack pnpm run check

commit="$(git rev-parse --short=12 HEAD)"
release="$ROOT_DIR/releases/$(date +%Y%m%d%H%M%S)-$commit"

mkdir -p "$release"
tar --exclude=./.git --exclude=./node_modules --exclude=./data --exclude=./.local-test --exclude=./.env --exclude='./.env.*' -cf - . | tar -xf - -C "$release"
cp -a node_modules "$release/node_modules"
previous="$(readlink -f "$ROOT_DIR/current")"
rollback() {
  trap - ERR
  ln -sfn "$previous" "$ROOT_DIR/current.next"
  mv -Tf "$ROOT_DIR/current.next" "$ROOT_DIR/current"
  sudo systemctl restart tracecart tracecart-control
  echo "Deployment failed; restored $previous" >&2
}
trap rollback ERR

ln -sfn "$release" "$ROOT_DIR/current.next"
mv -Tf "$ROOT_DIR/current.next" "$ROOT_DIR/current"

sudo systemctl restart tracecart tracecart-control

for _ in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:3100/api/health >/dev/null && curl -fsS http://127.0.0.1:3102/api/health >/dev/null; then
    trap - ERR
    echo "TraceCart deployed: $release"
    exit 0
  fi
  sleep 1
done

echo "TraceCart did not become healthy after deployment." >&2
rollback
exit 1
