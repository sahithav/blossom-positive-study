#!/usr/bin/env bash
set -euo pipefail

CONFIG_FILE="$HOME/.config/blossom-setup/client.env"

if [[ ! -f "$CONFIG_FILE" ]]; then
    echo "Missing launcher configuration: $CONFIG_FILE" >&2
    exit 1
fi

set -a
source "$CONFIG_FILE"
set +a

: "${BLOSSOM_REPO:?Missing BLOSSOM_REPO}"
: "${BLOSSOM_VENV:?Missing BLOSSOM_VENV}"
: "${BLOSSOM_SERVER:?Missing BLOSSOM_SERVER}"
: "${BLOSSOM_ROBOT_ID:?Missing BLOSSOM_ROBOT_ID}"
: "${BLOSSOM_ROBOT_NAME:?Missing BLOSSOM_ROBOT_NAME}"
: "${BLOSSOM_ROBOT_TOKEN:?Missing BLOSSOM_ROBOT_TOKEN}"
: "${BLOSSOM_CONFIG:?Missing BLOSSOM_CONFIG}"

source "$BLOSSOM_VENV/bin/activate"
cd "$BLOSSOM_REPO"

echo "Starting $BLOSSOM_ROBOT_NAME ($BLOSSOM_ROBOT_ID)"

exec python -u client.py \
    --server "$BLOSSOM_SERVER" \
    --id "$BLOSSOM_ROBOT_ID" \
    --name "$BLOSSOM_ROBOT_NAME" \
    --config "$BLOSSOM_CONFIG"
