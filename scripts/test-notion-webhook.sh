#!/usr/bin/env bash
# Send sample Notion webhook payloads to a running mls-bot instance.
#
# Usage:
#   ./scripts/test-notion-webhook.sh [url]
#
# url defaults to http://localhost:3000/webhooks/notion.
# Set NOTION_WEBHOOK_SECRET to also send a valid X-Notion-Signature header.
set -euo pipefail

URL="${1:-http://localhost:3000/webhooks/notion}"
SECRET="${NOTION_WEBHOOK_SECRET:-}"

send() {
  local body="$1"
  local args=(-sS -X POST "$URL" -H 'Content-Type: application/json' -d "$body")

  if [[ -n "$SECRET" ]]; then
    local signature
    signature="sha256=$(printf '%s' "$body" \
      | openssl dgst -sha256 -hmac "$SECRET" -hex \
      | awk '{print $NF}')"
    args+=(-H "X-Notion-Signature: $signature")
  fi

  echo "POST $URL"
  echo "  $body"
  curl "${args[@]}" -w '\n  HTTP %{http_code}\n'
  echo
}

# Same page id twice: the second call must update the existing row.
send '{"id":"ticket-1","project":"MLS","title":"Fix login","status":"Open","assignee":"Helmi","url":"https://www.notion.so/ticket-1"}'
send '{"id":"ticket-1","status":"In progress"}'

send '{"id":"ticket-2","project":"MLS","title":"Export fails","status":"Open","assignee":"Ayu","url":"https://www.notion.so/ticket-2"}'
send '{"id":"ticket-3","project":"Billing","title":"Invoice rounding","status":"Done","url":"https://www.notion.so/ticket-3"}'

# Native Notion page-event shape.
send '{"type":"page.properties_updated","entity":{"id":"ticket-4","type":"page"},"data":{"properties":{"Name":{"title":[{"plain_text":"Webhook from Notion"}]},"Status":{"status":{"name":"In review"}},"Assignee":{"people":[{"name":"Helmi"}]},"Project":{"select":{"name":"MLS"}}}}}'

# Verification handshake (logged by the bot, nothing stored).
send '{"verification_token":"test-verification-token"}'
