#!/bin/sh
# Open your notes on your phone, through Tailscale.
#
#   scripts/phone.sh            turn it on and show the address to open on the phone
#   scripts/phone.sh status     show whether it is on
#   scripts/phone.sh off        turn it off again
#
# Options:
#   --port 4848     the port Canvas Notes runs on, if it is not 4747
#   --https 8443    another port for the address, if something else already uses 443
#   --yes           do not ask before turning it on
#
# Only the devices in your Tailscale network can open the address. The notes stay on this
# computer, and nothing is put on the public internet. The guide is docs/tailscale.md.
set -eu

ACTION=on
PORT=${PORT:-4747}
HTTPS=
YES=
HERE=$(dirname "$0")
DNS_PAGE=https://console.tailscale.com/admin/dns

say() { for line in "$@"; do printf '%s\n' "${line:+  $line}"; done; }
give_up() { { echo; say "$@"; echo; } >&2; exit 1; }
# Words for the computer this runs on: here <on a Mac> <on Linux>
here() { if [ "$(uname -s)" = Darwin ]; then echo "$1"; else echo "$2"; fi; }

# ---------- what Tailscale knows ----------
# The command is on the PATH, or inside the Mac app: the App Store version keeps it there.
find_tailscale() {
  TS=
  if command -v tailscale >/dev/null 2>&1; then TS=tailscale; fi
  for folder in /Applications "$HOME/Applications"; do
    inside=$folder/Tailscale.app/Contents/MacOS/Tailscale
    if [ -z "$TS" ] && [ -x "$inside" ]; then TS=$inside; fi
  done
  [ -n "$TS" ] || give_up 'Tailscale is not installed on this computer.' '' \
    'Get it from https://tailscale.com/download, sign in, then run this again.'
  # Keeps the Mac app's own program from opening a window.
  export TAILSCALE_BE_CLI=1
}

# One value from the status that read_status got: field <name>
field() {
  printf '%s\n' "$STATUS" | sed -n "s/^ *\"$1\": *\"\{0,1\}\([^\",]*\)\"\{0,1\},\{0,1\}\$/\1/p" | head -n 1
}

# Without HTTPS in the tailnet there are no names to get certificates for.
https_off() { case $(field CertDomains) in null|'[]') return 0 ;; *) return 1 ;; esac; }

read_status() {
  STATUS=$("$TS" status --json --peers=false 2>/dev/null || true)
  STATE=$(field BackendState)
  NAME=$(field DNSName)
  NAME=${NAME%.}
}

need_tailscale() {
  find_tailscale
  read_status
  case $STATE in
    Running) ;;
    Starting) give_up 'Tailscale is still starting. Run this again in a moment.' ;;
    Stopped) give_up 'Tailscale is switched off on this computer.' '' \
      "$(here 'Click its icon in the menu bar and switch it on, then run this again.' 'Switch it on with: sudo tailscale up')" ;;
    NeedsLogin|NoState) give_up 'Tailscale is not signed in on this computer.' '' \
      "$(here 'Open the Tailscale app and sign in, then run this again.' 'Sign in with: sudo tailscale up')" ;;
    NeedsMachineAuth) give_up 'This computer still has to be approved in your tailnet:' \
      'https://console.tailscale.com/admin/machines' ;;
    *) give_up 'Tailscale is installed, but it is not running.' '' \
      "$(here 'Open the Tailscale app, then run this again.' 'Start it with: sudo systemctl enable --now tailscaled')" ;;
  esac
  if [ -z "$NAME" ] || [ "$(field MagicDNSEnabled)" = false ]; then
    give_up 'This computer has no name in your tailnet yet, because MagicDNS is off.' '' \
      "Switch on MagicDNS here, then run this again: $DNS_PAGE"
  fi
  read_shared
}

# What this computer shares at the top of its https addresses, as "<port> <target>" lines,
# and "public <port>" where Tailscale Funnel opens one to the whole internet.
read_shared() {
  SHARED=$("$TS" serve status --json 2>/dev/null | awk -v name="$NAME" '
    /^  "/ { section = $1 }
    index($1, "\"" name ":") == 1 { port = $1; sub(/":$/, "", port); sub(/.*:/, "", port) }
    section == "\"Web\":" && $1 == "\"/\":" { top = 1; next }
    section == "\"Web\":" && top && /": "/ { value = $0; sub(/^[^:]*: "/, "", value); sub(/",?$/, "", value); print port, value; top = 0 }
    section == "\"AllowFunnel\":" && index($1, "\"" name ":") == 1 && $2 ~ /^true/ { print "public", port }
  ' | sed 's|http://localhost:|http://127.0.0.1:|; s|/$||')
}
# The ports whose address leads to Canvas Notes; what the address on a port leads to.
our_ports() { echo "$SHARED" | awk -v target="http://127.0.0.1:$PORT" '$2 == target { print $1 }'; }
target_on() { echo "$SHARED" | awk -v port="$1" '$1 == port { print $2 }'; }
is_public() { echo "$SHARED" | grep -q "^public $1\$"; }
address_on() { if [ "$1" = 443 ]; then echo "https://$NAME/"; else echo "https://$NAME:$1/"; fi; }

# ---------- what the app says ----------
# The text at an address, or nothing: fetch <address> <seconds to wait>
fetch() {
  if command -v curl >/dev/null 2>&1; then curl -fsS -m "$2" --noproxy '*' "$1" 2>/dev/null || true
  else http_proxy='' https_proxy='' wget -q -T "$2" -O - "$1" 2>/dev/null || true
  fi
}

read_app() {
  command -v curl >/dev/null 2>&1 || command -v wget >/dev/null 2>&1 || \
    give_up 'This needs curl or wget. Install one of them, then run this again.'
  APP=$(fetch "http://127.0.0.1:$PORT/healthz" 5)
  case $(fetch "http://127.0.0.1:$PORT/login/status" 5) in
    *'"password":true'*) PASSWORD=on ;;
    *) PASSWORD=off ;;
  esac
}

# ---------- on, status, off ----------
show_address() {
  echo
  say 'Open this address on your phone:' '' "    $1" ''
  if [ -t 1 ] && command -v node >/dev/null 2>&1; then node "$HERE/qr.js" "$1" 2>/dev/null || true; fi
  say 'The phone needs the Tailscale app, signed in to the same account and switched on.' \
    'To keep your notes at hand, add the page to the home screen: on an iPhone with Share,' \
    'then Add to Home Screen; on Android with the menu, then Add to Home screen.' ''
  if [ "$PASSWORD" = off ]; then
    say 'Canvas Notes does not ask for a password. That is fine while your tailnet is only' \
      'yours. If you share it with other people, set one: see docs/tailscale.md' ''
  fi
}

turn_on() {
  need_tailscale
  read_app
  [ "$APP" = ok ] || give_up "Canvas Notes does not answer on port $PORT of this computer." '' \
    'Start it first (node server.js, or docker compose up -d). If it runs on another port,' \
    "say which: $0 --port 4848"

  # Without --https: the address it already has, if any.
  if [ -z "$HTTPS" ]; then HTTPS=$(our_ports | head -n 1); fi
  HTTPS=${HTTPS:-443}
  address=$(address_on "$HTTPS")
  ours=http://127.0.0.1:$PORT
  now=$(target_on "$HTTPS")
  if [ -n "$now" ] && [ "$now" != "$ours" ]; then
    old=${now#http://127.0.0.1:}
    case $old in
      *[!0-9]*) old= ;;
      *) old="Or, if that is an old address of Canvas Notes, turn it off first: $0 off --port $old" ;;
    esac
    give_up "Something else on this computer already uses $address" "($now). It stays as it is." '' \
      "Give your notes another port: $0 --https 8443" "$old"
  fi

  echo
  if [ "$now" = "$ours" ] && ! is_public "$HTTPS"; then
    say 'It is already on.'
    show_address "$address"
    return
  fi
  if [ -n "$now" ]; then
    say 'Careful: this address is open to the whole internet now (Tailscale Funnel).' \
      'This closes that, and leaves it open to the devices in your Tailscale network only:'
  else
    say 'This lets the devices in your Tailscale network, and nobody else, open your notes at'
  fi
  say '' "    $address" '' 'by running' ''
  set -- serve --bg "$PORT"
  if [ "$HTTPS" != 443 ]; then set -- serve --bg "--https=$HTTPS" "$PORT"; fi
  say "    $TS $*" '' "It stays on, also after a restart, until you turn it off: $0 off" ''
  if https_off; then
    say 'HTTPS is not switched on in your tailnet yet. Tailscale will show a link for that:' \
      'open it, agree, and come back here. The name of this computer (not your notes) then' \
      'appears in the public list of all certificates.' ''
  fi
  if [ -z "$YES" ]; then
    [ -t 0 ] || give_up 'Nothing was changed. Run this in a terminal, or add --yes.'
    printf '  Go on? [Y/n] '
    read -r answer || answer=n
    case $answer in
      ''|[Yy]*) echo ;;
      *) say 'Nothing was changed.'; exit 0 ;;
    esac
  fi

  # Its own messages stay visible: it may show a link and wait for you to open it.
  "$TS" "$@" || true
  # It can end without an error and without having done anything, so look again.
  read_shared
  if is_public "$HTTPS"; then
    give_up 'It is still open to the whole internet. What Tailscale said is above.' '' \
      "To close it by hand: $TS funnel --https=$HTTPS off"
  fi
  if [ "$(target_on "$HTTPS")" != "$ours" ]; then
    read_status
    if https_off; then
      give_up 'It is not on: HTTPS is not switched on in your tailnet.' '' \
        "Open $DNS_PAGE, find HTTPS Certificates, press Enable HTTPS," 'then run this again.'
    fi
    give_up 'It is not on. What Tailscale said is above.' '' \
      "$(here 'If it does not know "serve --bg", update Tailscale and run this again.' \
        'If that is "access denied", run this once, then try again: sudo tailscale set --operator=$USER')"
  fi

  echo
  say 'It is on. Trying the address. The first time this can take a minute, because' 'Tailscale gets the certificate now...'
  if [ "$(fetch "${address}healthz" 60)" = ok ]; then
    say 'It works.'
  else
    say 'No answer yet. Wait a minute and try it on the phone. If it does not open there' \
      'either, see the list of problems in docs/tailscale.md'
  fi
  show_address "$address"
}

show_status() {
  need_tailscale
  read_app
  echo
  say "Tailscale:     running, this computer is $NAME"
  if [ "$APP" = ok ]; then say "Canvas Notes:  running on port $PORT, password $PASSWORD"
  else say "Canvas Notes:  no answer on port $PORT"
  fi
  ports=$(our_ports)
  for port in $ports; do
    if is_public "$port"; then
      say "On the phone:  $(address_on "$port")" '' \
        'Careful: Tailscale Funnel is on, so this address is open to the whole internet.' \
        "To open it to your own devices only: $0"
    else
      say "On the phone:  $(address_on "$port")"
    fi
  done
  if [ -z "$ports" ]; then say "On the phone:  off. Turn it on with: $0"; fi
  echo
}

turn_off() {
  need_tailscale
  # Every address that leads to the app, or the one given with --https.
  ports=$(our_ports)
  if [ -n "$HTTPS" ]; then ports=$(echo "$ports" | grep -x "$HTTPS" || true); fi
  echo
  if [ -z "$ports" ]; then
    say "It was not on: nothing here leads to Canvas Notes on port $PORT." ''
    return
  fi
  for port in $ports; do
    say "Turning off $(address_on "$port")"
    # Only the top of the address: other things shared on the same port stay.
    "$TS" serve "--https=$port" --set-path=/ off || true
  done
  read_shared
  for port in $ports; do
    if [ "$(target_on "$port")" = "http://127.0.0.1:$PORT" ]; then
      give_up 'It is still on. What Tailscale said is above.'
    fi
  done
  say 'It is off.' ''
}

while [ $# -gt 0 ]; do
  case $1 in
    on|status|off) ACTION=$1 ;;
    --port=*|--https=*) option=${1%%=*} value=${1#*=}; shift; set -- "$option" "$value" "$@"; continue ;;
    --port|--https)
      case ${2:-} in ''|*[!0-9]*) give_up "$1 needs a number, for example: $0 $1 8443" ;; esac
      if [ "$1" = --port ]; then PORT=$2; else HTTPS=$2; fi
      shift ;;
    -y|--yes) YES=1 ;;
    -h|--help|help) sed -n '2,14s/^# \{0,1\}//p' "$0"; exit 0 ;;
    *) give_up "There is no option \"$1\". To see what there is: $0 --help" ;;
  esac
  shift
done

case $ACTION in
  on) turn_on ;;
  status) show_status ;;
  off) turn_off ;;
esac
