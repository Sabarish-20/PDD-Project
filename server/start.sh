#!/usr/bin/env bash
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
if ! curl -s --max-time 2 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  echo "Starting Ollama..."
  open -a Ollama 2>/dev/null || ollama serve >/tmp/ollama.log 2>&1 &
  sleep 2
fi
echo "Starting GriefBridge Local AI & Voice Cloning Server on http://0.0.0.0:8000"
exec "$DIR/.venv/bin/python" "$DIR/voice_server.py"
