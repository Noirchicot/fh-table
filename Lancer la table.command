#!/bin/bash
# Double-click to start the Fate's Hand table (FH2) and open the activity spy.
# Close this Terminal window (or press Ctrl+C) to close the table.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$(dirname "$0")" || exit 1
CODE="${1:-FH2}"
PORT=8791

# A table left running (another window, or from an earlier session) keeps the
# port and its dead tunnel: stop it first, but only if it IS a table server.
OLD=$(lsof -ti "tcp:$PORT" -sTCP:LISTEN 2>/dev/null)
for pid in $OLD; do
  if ps -o command= -p "$pid" | grep -q "table-server.mjs"; then
    echo "Stopping the table already running (pid $pid)…"
    kill -TERM "$pid" 2>/dev/null
    for i in $(seq 1 10); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    kill -0 "$pid" 2>/dev/null && kill -KILL "$pid" 2>/dev/null
  else
    echo "Port $PORT is used by another program: $(ps -o command= -p "$pid")"
    read -n 1 -s -r -p "Close it, then press any key to retry." ; echo
  fi
done
# Its quick tunnel, if it outlived it.
pkill -f "cloudflared tunnel --url http://127.0.0.1:$PORT" 2>/dev/null
sleep 1

# Opens the spy in the browser as soon as the table server answers.
( for i in $(seq 1 90); do
    sleep 1
    if curl -s -o /dev/null "http://127.0.0.1:$PORT/health"; then open "http://127.0.0.1:$PORT/spy"; break; fi
  done ) &
node table-server.mjs "$CODE"
echo
read -n 1 -s -r -p "Table closed. Press any key to close this window."
