#!/usr/bin/env bash
# 파일이 다 올라온 가장 새 데스크톱 릴리스(v*)를 "Latest" 로 둔다 (latest.yml 은 맨 마지막에 올린다).
# 데스크톱 자동 업데이트는 "Latest" 의 latest.yml 을 보는데, 웹에서 릴리스를 발행하면
# 아직 빈 릴리스나 휴대폰 릴리스가 Latest 가 되어 버린다 → 배포를 시작할 때와 끝낼 때 부른다
set -euo pipefail
T=$(gh api "repos/$GITHUB_REPOSITORY/releases?per_page=50" --jq '
  [.[] | select((.draft or .prerelease) | not)
       | select(.tag_name | test("^v[0-9]+\\.[0-9]+\\.[0-9]+$"))
       | select(any(.assets[]; .name == "latest.yml"))]
  | sort_by(.tag_name[1:] | split(".") | map(tonumber)) | last | .tag_name // empty')
echo "Latest: ${T:-없음}"
if [ -n "$T" ] && [ -z "${DRY:-}" ]; then gh release edit "$T" --repo "$GITHUB_REPOSITORY" --latest; fi
