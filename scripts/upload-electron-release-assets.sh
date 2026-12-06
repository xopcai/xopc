#!/usr/bin/env bash
set -euo pipefail

repo="$1"
tag="$2"
asset_dir="$3"
file_list="$(bash "$(dirname "${BASH_SOURCE[0]}")/list-electron-release-upload-files.sh" "$asset_dir")"
test -n "$file_list"
files=()
names=()
digests=()
while IFS= read -r file; do
  files+=("$file")
  names+=("${file##*/}")
  digest="$(sha256sum < "$file")"
  digests+=("sha256:${digest%% *}")
done <<< "$file_list"

duplicates="$(printf '%s\n' "${names[@]}" | sort | uniq -d)"
if [[ -n "$duplicates" ]]; then
  printf 'Duplicate Electron release assets:\n%s\n' "$duplicates" >&2
  exit 1
fi

if ! gh release view "$tag" --repo "$repo" >/dev/null 2>&1; then
  for attempt in {1..8}; do
    if gh release create "$tag" --verify-tag --generate-notes --title "$tag" --repo "$repo" ||
       gh release view "$tag" --repo "$repo" >/dev/null 2>&1; then
      break
    fi
    if (( attempt == 8 )); then exit 1; fi
    sleep "$((45 + attempt * 15))"
  done
fi

release_id="$(gh api "repos/$repo/releases/tags/$tag" --jq .id)"
list_assets() {
  gh api --paginate --slurp "repos/$repo/releases/$release_id/assets?per_page=100" | jq -c 'add // []'
}

asset_matches() {
  jq -e --arg name "${names[$1]}" --arg digest "${digests[$1]}" \
    'any(.[]; .name == $name and .digest == $digest and .state == "uploaded")' >/dev/null <<< "$2"
}

upload_asset() {
  local file="$1" attempt
  for attempt in {1..8}; do
    if gh release upload "$tag" "$file" --clobber --repo "$repo"; then return 0; fi
    if (( attempt == 8 )); then return 1; fi
    sleep "$((20 + attempt * 10 + RANDOM % 10))"
  done
}

wait_for_uploads() {
  local pid failed=0
  for pid in "$@"; do
    if ! wait "$pid"; then failed=1; fi
  done
  return "$failed"
}

remote_assets="$(list_assets)"
uploads=()
for index in "${!files[@]}"; do
  if asset_matches "$index" "$remote_assets"; then
    echo "Already verified: ${names[$index]}"
    continue
  fi
  upload_asset "${files[$index]}" &
  uploads+=("$!")
  if (( ${#uploads[@]} == 3 )); then
    wait_for_uploads "${uploads[@]}"
    uploads=()
  fi
done
if (( ${#uploads[@]} > 0 )); then wait_for_uploads "${uploads[@]}"; fi

remote_assets="$(list_assets)"
for index in "${!files[@]}"; do
  if ! asset_matches "$index" "$remote_assets"; then
    echo "Published Electron asset is missing or has the wrong SHA-256: ${names[$index]}" >&2
    exit 1
  fi
done

# Older releases can contain unpacked executables. Only keep the installable xopc-*.exe.
while IFS= read -r name; do
  gh release delete-asset "$tag" "$name" --repo "$repo" -y || true
done < <(jq -r '.[].name | select(endswith(".exe") and (startswith("xopc-") | not))' <<< "$remote_assets")
