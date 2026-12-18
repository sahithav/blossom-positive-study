#!/bin/sh
# Serves the mockup on localhost so the page can reach a local Ollama model.
cd "$(dirname "$0")" || exit 1
PORT=${PORT:-8765}
echo "Open http://localhost:$PORT  (Ctrl+C to stop)"
( sleep 1; open "http://localhost:$PORT" 2>/dev/null ) &
exec python3 -m http.server "$PORT" --bind 127.0.0.1
