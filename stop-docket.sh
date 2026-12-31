#!/bin/bash
# Quits this folder's Docket, whatever state it is in (stop-docket.mjs says how). ./stop-docket.sh --restart starts
# Docket again afterwards, with the environment as it is now, so programs installed while Docket ran are found.
folder="$(cd "$(dirname "$0")" && pwd)"
node=node
command -v node >/dev/null 2>&1 || for n in /opt/homebrew/bin/node /usr/local/bin/node; do [ -x "$n" ] && node="$n" && break; done
exec "$node" "$folder/stop-docket.mjs" "$@"
