#!/bin/bash
# Double-click to start the Fate's Hand table (FH2) and open the activity spy.
# Close this Terminal window (or press Ctrl+C) to close the table.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$(dirname "$0")" || exit 1
CODE="${1:-FH2}"
# Opens the spy in the browser as soon as the table server answers.
( for i in $(seq 1 90); do
    sleep 1
    if curl -s -o /dev/null http://127.0.0.1:8791/health; then open "http://127.0.0.1:8791/spy"; break; fi
  done ) &
node table-server.mjs "$CODE"
echo
read -n 1 -s -r -p "Table closed. Press any key to close this window."
