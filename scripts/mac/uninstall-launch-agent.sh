#!/bin/bash
# install-launch-agent.sh로 등록한 로그인 자동 실행을 해제하고 실행 중인 에이전트를 멈춘다.
# 공지 DB, 시스템 설정, 로그는 지우지 않는다.
set -euo pipefail

LABEL="com.securitywatch.agent"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$PLIST"
echo "해제했습니다: $LABEL"
