#!/bin/bash
# macOS 로그인 시 Security Watch를 백그라운드로 실행하도록 launchd에 등록한다.
# 서버와 새 공지 알림(scripts/mac/agent.mjs)이 함께 뜨고, 종료되면 launchd가 다시 띄운다.
# Node.js를 다른 경로로 옮기거나 버전을 바꾼 뒤에는 이 스크립트를 다시 실행한다.
set -euo pipefail

LABEL="com.securitywatch.agent"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
if ! command -v node >/dev/null 2>&1; then
  echo "node를 찾을 수 없습니다. Node.js 22.13 이상을 설치한 뒤 다시 실행하세요." >&2
  exit 1
fi
# fnm·volta 같은 도구의 임시 경로나 shim 대신 실제 실행 파일 경로를 기록 (재부팅 뒤에도 실행되도록)
NODE="$(node -p process.execPath)"
if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'; then
  echo "Node.js 22.13 이상이 필요합니다. (현재 $(node -v))" >&2
  exit 1
fi
if [ ! -d "$ROOT/node_modules" ]; then
  echo "의존성이 없습니다. $ROOT 에서 npm install을 먼저 실행하세요." >&2
  exit 1
fi

# plist 안에 넣을 경로의 XML 특수문자 이스케이프
xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

mkdir -p "$ROOT/logs" "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$NODE")</string>
    <string>$(xml "$ROOT/scripts/mac/agent.mjs")</string>
  </array>
  <key>WorkingDirectory</key><string>$(xml "$ROOT")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$(xml "$ROOT/logs/mac-agent.log")</string>
  <key>StandardErrorPath</key><string>$(xml "$ROOT/logs/mac-agent.log")</string>
</dict>
</plist>
PLIST

# 이미 등록돼 있으면 내렸다가 새 설정으로 다시 올림
# 내려가는 중에 바로 bootstrap하면 'Input/output error'가 나므로 완전히 내려갈 때까지 기다림
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
for _ in $(seq 1 20); do
  launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || break
  sleep 0.5
done
launchctl bootstrap "gui/$(id -u)" "$PLIST"

echo "등록했습니다: $PLIST"
PORT="$(grep -E '^PORT=' "$ROOT/.env" 2>/dev/null | tail -1 | cut -d= -f2 | tr -d "\"' " || true)"
echo "대시보드: http://127.0.0.1:${PORT:-3080}"
echo "로그: $ROOT/logs/mac-agent.log"
if ! command -v terminal-notifier >/dev/null 2>&1 && [ ! -x /opt/homebrew/bin/terminal-notifier ] && [ ! -x /usr/local/bin/terminal-notifier ]; then
  echo "알림을 눌러 대시보드를 열려면: brew install terminal-notifier"
fi
