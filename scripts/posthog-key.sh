#!/bin/bash
# Turns on counting how Orbit is used: asks for PostHog's project key and saves it in apps/web/posthog.json on main,
# which builds and publishes the site (docs/plan/57-posthog.md). Needs only gh, signed in; no checkout:
#   bash <(gh api repos/princecharming001/orbit/contents/scripts/posthog-key.sh -H 'Accept: application/vnd.github.raw')
# --dry-run shows what would be sent and sends nothing.
set -euo pipefail
repo=princecharming001/orbit
file=apps/web/posthog.json

printf 'PostHog project key (starts with phc_): '
read -r key || true
key=$(printf '%s' "$key" | tr -d '[:space:]')
case "$key" in
  phx_*)
    echo 'That is a personal key (phx_). It can read your whole PostHog account, so it must not be used here.' >&2
    echo 'Copy the project key instead: PostHog, Settings, Project. Nothing was saved.' >&2
    exit 1 ;;
esac
if ! [[ "$key" =~ ^phc_[A-Za-z0-9_-]{16,}$ ]]; then
  echo 'That is not a project key: it starts with phc_ and has at least 16 letters or numbers after it. Nothing was saved.' >&2
  exit 1
fi

printf 'Region, US or EU (Enter for US): '
read -r region || true
case "$region" in
  ''|[Uu][Ss]) host=https://us.i.posthog.com ;;
  [Ee][Uu]) host=https://eu.i.posthog.com ;;
  *) echo 'Type US or EU. Nothing was saved.' >&2; exit 1 ;;
esac

content=$(printf '{\n  "projectKey": "%s",\n  "host": "%s"\n}\n' "$key" "$host" | base64 | tr -d '\n')
# the version being replaced: GitHub refuses the change if someone else changed the file in between
if [ "${1:-}" = --dry-run ]; then sha=dry-run
else sha=$(gh api "repos/$repo/contents/$file?ref=main" --jq .sha); fi
who='{"name":"Orbit","email":"orbit@tryorbit.today"}'
body=$(printf '{"message":"Count how Orbit is used: the PostHog project key","branch":"main","sha":"%s","content":"%s","author":%s,"committer":%s}' \
  "$sha" "$content" "$who" "$who")
if [ "${1:-}" = --dry-run ]; then echo; echo "$body"; exit 0; fi

printf '%s' "$body" | gh api -X PUT "repos/$repo/contents/$file" --input - --silent
echo 'Saved. GitHub now tests and publishes the site by itself, in about half an hour.'
echo "Follow it at https://github.com/$repo/actions. PostHog shows the first counts after that."
