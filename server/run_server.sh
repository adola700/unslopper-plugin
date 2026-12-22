#!/usr/bin/env bash
set -euo pipefail

# Local llama.cpp server launcher for Unslopper v9.2 (Qwen3.5-9B Q4_K_M, 5.68 GB).
# Usage:
#   bash server/run_server.sh                         # uses ~/unslopper-v92 GGUF (downloads via hf if missing)
#   bash server/run_server.sh /path/to/model.gguf     # uses any local GGUF

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HF_REPO="${HF_REPO:-akhilaaa3/unslopper-v92}"
GGUF_REL="${GGUF_REL:-gguf/unslopper-v9.2-qwen35-9b-Q4_K_M.gguf}"
MODEL_PATH="${1:-$HOME/unslopper-v92/$GGUF_REL}"
PORT="${PORT:-8080}"
CTX="${CTX:-10240}"

if ! command -v llama-server >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing llama.cpp via Homebrew..."
    brew install llama.cpp
  else
    echo "Error: llama-server not found. Install llama.cpp first: https://github.com/ggml-org/llama.cpp" >&2
    exit 1
  fi
fi

if [[ ! -f "$MODEL_PATH" ]]; then
  if ! command -v hf >/dev/null 2>&1; then
    echo "Error: model not found at $MODEL_PATH and 'hf' CLI not installed (pip install huggingface_hub)." >&2
    exit 1
  fi
  echo "Downloading $GGUF_REL from $HF_REPO..."
  mkdir -p "$HOME/unslopper-v92"
  HF_XET_HIGH_PERFORMANCE=1 hf download "$HF_REPO" --include "$GGUF_REL" --local-dir "$HOME/unslopper-v92"
fi

echo "Starting local Unslopper llama-server on http://127.0.0.1:${PORT} (-ngl 99 -c ${CTX})..."
exec llama-server \
  -m "$MODEL_PATH" \
  --chat-template-file "$SCRIPT_DIR/qwen35_nothink_sys.jinja" \
  --host 127.0.0.1 \
  --port "$PORT" \
  -ngl 99 \
  -c "$CTX" \
  -np 1 \
  --no-webui
