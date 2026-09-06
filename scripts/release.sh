#!/usr/bin/env bash
# cal2sheet 릴리즈: 테스트 → git tag → clasp push → clasp version
# 사용법: scripts/release.sh vX.Y.Z
set -euo pipefail

VERSION="${1:-}"
if [[ ! "$VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "사용법: scripts/release.sh vX.Y.Z (예: v0.1.0)" >&2
  exit 1
fi

cd "$(dirname "$0")/.."

if [[ -n "$(git status --porcelain)" ]]; then
  echo "작업 트리가 깨끗하지 않습니다. 커밋 후 릴리즈하세요." >&2
  exit 1
fi
if git rev-parse "$VERSION" >/dev/null 2>&1; then
  echo "태그 $VERSION 이(가) 이미 존재합니다." >&2
  exit 1
fi
if [[ ! -f .clasp.json ]]; then
  echo ".clasp.json이 없습니다. README의 clasp 설정을 먼저 진행하세요." >&2
  exit 1
fi

TZ=Asia/Seoul node --test test/pure.test.mjs

git tag -a "$VERSION" -m "$VERSION"
clasp push -f
clasp version "$VERSION"

echo ""
echo "완료: git tag $VERSION + Apps Script 버전 스냅샷 생성"
echo "원격 반영: git push origin main --tags"
