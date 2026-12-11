#!/bin/sh
# Build the Docker image and use it for real: start it with compose.yaml, write a page,
# restart, edit the page from outside, stop, and try a notes folder it may not write to.
# Everything it makes is removed again. Needs Docker. GitHub runs it for every change.
#   scripts/docker-check.sh            (PORT=4860 to choose the port)
set -eu
cd "$(dirname "$0")/.."

PORT=${PORT:-4859}
APP=http://127.0.0.1:$PORT
WORK=$(mktemp -d)
IMAGE=canvas-notes:check
mkdir "$WORK/notes"
# A name of its own for the image, so that the one you use stays as it is.
printf 'services:\n  app:\n    image: %s\n' "$IMAGE" > "$WORK/check.yaml"
# These win over a .env file that may be here.
export NOTES_DIR="$WORK/notes" NOTES_PORT="$PORT" NOTES_PASSWORD='' ALLOWED_HOSTS=''
PUID=$(id -u) PGID=$(id -g)
export PUID PGID

compose() { docker compose -p canvas-notes-check -f compose.yaml -f "$WORK/check.yaml" "$@"; }
ok() { echo "ok    $1"; }
fail() { echo "FAIL  $1" >&2; compose ps -a >&2; compose logs app >&2; exit 1; }
check() { name=$1; shift; if "$@"; then ok "$name"; else fail "$name"; fi; }
# Try a command again and again until it works, for at most 20 seconds.
wait_for() { n=0; until "$@" >/dev/null 2>&1; do n=$((n + 1)); [ "$n" -lt 100 ] || return 1; sleep 0.2; done; }
get() { curl -fsS -m 5 --noproxy '*' "$APP$1"; }
page_has() { get '/api/page?name=Written%20in%20Docker' | grep -q "$1"; }

EVENTS=
cleanup() {
  if [ -n "$EVENTS" ]; then kill "$EVENTS" 2>/dev/null || true; fi
  compose down --volumes --timeout 5 >/dev/null 2>&1 || true
  docker image rm "$IMAGE" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

compose build
files=$(docker run --rm "$IMAGE" sh -c 'cd /app && echo * && ls -A /notes')
check 'the image holds the app and nothing else' [ "$files" = 'LICENSE THIRD_PARTY.md docker lib package.json public server.js' ]
docker image inspect -f '      {{.Architecture}}, {{.Size}} bytes' "$IMAGE"

compose up -d --wait --wait-timeout 90 || fail 'it starts and its health check passes'
ok 'it starts and its health check passes'
check 'it runs as the owner of the notes folder' [ "$(compose exec -T app id -u)" = "$PUID" ]
if compose exec -T app sh -c 'touch /app/new' 2>/dev/null; then fail 'its own files cannot be changed'; fi
ok 'its own files cannot be changed'

curl -fsS -m 5 --noproxy '*' -o /dev/null -H "Origin: $APP" -H 'Content-Type: application/json' \
  -d '{"name":"Written in Docker","content":"first words"}' "$APP/api/page" || fail 'a page can be made'
check 'the page is a file in the notes folder' grep -q 'first words' "$WORK/notes/Written in Docker.md"

compose restart
wait_for get /healthz || fail 'it comes back after a restart'
check 'the page is still there after a restart' page_has 'first words'

curl -sN --noproxy '*' "$APP/api/events" > "$WORK/events" &
EVENTS=$!
wait_for grep -q retry "$WORK/events" || fail 'a window can listen for changes'
echo 'edited outside' > "$WORK/notes/Written in Docker.md"
check 'an edit from outside reaches an open window' wait_for grep -q 'event: change' "$WORK/events"
check 'and the page has it' page_has 'edited outside'

# With that window still open. Docker would wait 10 seconds and then kill it.
before=$(date +%s)
compose stop
check 'it stops at once when asked' [ $(($(date +%s) - before)) -lt 5 ]
check 'and without an error' [ "$(docker inspect -f '{{.State.ExitCode}}' "$(compose ps -aq app)")" = 0 ]

# Docker Desktop lets every user write to a shared folder, so this can only be seen on Linux.
if [ "$(uname -s)" = Linux ]; then
  if said=$(export PUID=12345 PGID=12345; compose run --rm -T app 2>&1); then fail 'it refuses a folder it cannot write to'; fi
  echo "$said"
  explained() { echo "$said" | grep -q "belongs to user $PUID"; }
  check 'it explains why it cannot write to a folder' explained
fi

echo 'All good.'
