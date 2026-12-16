// macOS 백그라운드 에이전트: 서버를 띄우고, 새 관련 공지가 생기면 macOS 알림을 띄운다.
// Windows 트레이(scripts/TrayLauncher.cs)의 알림 동작과 같다.
// - /api/alerts/tray를 주기적으로 읽어 처음 보는 공지만 알림
// - 처음 실행할 때는 이미 있던 공지를 '본 것'으로만 기록하고 알리지 않음
// launchd(scripts/mac/install-launch-agent.sh)가 로그인할 때 실행하고, 종료되면 다시 띄운다.
// 사용: node scripts/mac/agent.mjs [--test]   (--test: 샘플 알림 한 번 띄우고 종료)
import { spawn, execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { appHome, codeRoot } from "../../src/paths.js";
import "../../src/env.js";

const POLL_MS = 60_000;
// 모든 주소에 바인딩(0.0.0.0, ::)하면 루프백으로 접속. IPv6 주소는 URL에서 [ ]로 감쌈
const rawHost = String(process.env.HOST || "").trim();
const host = !rawHost || rawHost === "0.0.0.0" || rawHost === "::" ? "127.0.0.1" : rawHost;
const url = `http://${host.includes(":") ? `[${host}]` : host}:${process.env.PORT || 3080}`;
const seenFile = path.join(appHome, "data", "mac-seen.txt");

// terminal-notifier가 있으면 알림을 눌렀을 때 대시보드가 열림. 없으면 osascript로 알림만 표시
function findNotifier() {
  for (const dir of ["/opt/homebrew/bin", "/usr/local/bin", ...String(process.env.PATH || "").split(":")]) {
    const p = path.join(dir, "terminal-notifier");
    if (dir && fs.existsSync(p)) return p;
  }
  return "";
}
const notifier = findNotifier();

function notify(title, message) {
  const text = message.length > 240 ? `${message.slice(0, 237)}...` : message;
  console.log(`[mac-agent] 알림: ${title} | ${text}`);
  if (notifier) {
    execFile(notifier, ["-title", "Security Watch", "-subtitle", title, "-message", text, "-open", url, "-group", "security-watch"], () => {});
    return;
  }
  // AppleScript 문자열 안의 따옴표와 역슬래시를 이스케이프
  const q = (s) => `"${String(s).replace(/[\\"]/g, "\\$&")}"`;
  execFile("/usr/bin/osascript", ["-e", `display notification ${q(text)} with title "Security Watch" subtitle ${q(title)}`], () => {});
}

if (process.argv.includes("--test")) {
  notify("신규 보안공지 (높음)", "Windows Server — [테스트] Microsoft 정기 보안 업데이트 권고");
  console.log(notifier ? `알림 전송: terminal-notifier (클릭하면 ${url} 열림)` : "알림 전송: osascript (클릭 동작 없음, brew install terminal-notifier 권장)");
  setTimeout(() => process.exit(0), 500);
} else {
  run().catch((err) => { console.error(`[mac-agent] 시작 실패: ${err.message}`); process.exit(1); });
}

function loadSeen() {
  try { return new Set(fs.readFileSync(seenFile, "utf8").split(/\r?\n/).filter(Boolean)); } catch { return null; }
}
function saveSeen(seen) {
  try {
    fs.mkdirSync(path.dirname(seenFile), { recursive: true });
    fs.writeFileSync(seenFile, [...seen].join("\n"), "utf8");
  } catch (err) {
    console.error(`[mac-agent] 본 공지 목록 저장 실패: ${err.message}`);
  }
}

async function serverUp() {
  try { return (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(3000) })).ok; } catch { return false; }
}

async function run() {
  // 이미 떠 있는 서버(터미널의 npm start 등)가 있으면 새로 띄우지 않고 알림만 맡음
  // (같이 띄우면 포트 충돌로 바로 꺼지고 launchd가 계속 다시 띄움)
  const external = await serverUp();
  let server = null;
  if (external) {
    console.log(`[mac-agent] 이미 실행 중인 서버(${url})에 연결해 알림만 확인합니다.`);
  } else {
    // 서버가 죽으면 에이전트도 끝내서 launchd가 둘 다 다시 띄우게 함
    server = spawn(process.execPath, [path.join(codeRoot, "src", "server.js")], { cwd: codeRoot, stdio: "inherit", env: process.env });
    server.on("exit", (code, signal) => {
      console.error(`[mac-agent] 서버 종료 (code=${code}, signal=${signal})`);
      process.exit(code || 1);
    });
  }
  // 종료 신호는 서버에 넘기고, 서버가 DB 저장을 마치고 끝나면 위 exit 핸들러가 에이전트를 끝냄
  for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => {
    if (!server) process.exit(0);
    server.kill(sig);
    setTimeout(() => process.exit(0), 3000).unref();
  });

  let seen = loadSeen();
  const firstRun = seen === null;
  seen ??= new Set();
  let initialized = !firstRun;
  let checking = false;
  let lastError = "";
  let externalFails = 0;

  async function check() {
    if (checking) return;
    checking = true;
    try {
      // 첫 기록은 수집·지난 공지 가져오기(백필)가 끝난 뒤에: 도중에 기록하면 나중에 들어온 과거 공지가 새 공지로 알려짐
      if (!initialized) {
        const health = await (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(5000) })).json();
        if (health.collecting || health.backfilling) { setTimeout(check, 5000); return; }
      }
      const res = await fetch(`${url}/api/alerts/tray`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      externalFails = 0;
      if (lastError) { console.log("[mac-agent] 공지 확인 재개"); lastError = ""; }
      const fresh = [];
      let dirty = false;
      for (const line of (await res.text()).split(/\r?\n/)) {
        const [id, sev = "", techs = "", title = ""] = line.split("\t");
        if (!id?.trim() || !title) continue;
        if (!seen.has(id)) {
          seen.add(id);
          dirty = true;
          if (initialized) fresh.push({ sev, techs, title });
        }
      }
      if (!initialized) { initialized = true; saveSeen(seen); return; }
      if (dirty) saveSeen(seen);
      if (!fresh.length) return;
      const [first] = fresh;
      const title = fresh.length === 1 ? `신규 보안공지${first.sev ? ` (${first.sev})` : ""}` : `신규 보안공지 ${fresh.length}건`;
      notify(title, `${first.techs ? `${first.techs} — ` : ""}${first.title}${fresh.length > 1 ? ` 외 ${fresh.length - 1}건` : ""}`);
    } catch (err) {
      // 같은 오류는 한 번만 기록 (서버가 뜨는 중이면 매번 실패하므로)
      if (err.message !== lastError) { console.error(`[mac-agent] 공지 확인 실패 (${url}): ${err.message}`); lastError = err.message; }
      // 연결해 둔 외부 서버가 3번 연속 응답하지 않으면 종료 → launchd가 다시 띄우며 직접 서버를 실행
      if (external && ++externalFails >= 3) process.exit(1);
      // 서버가 아직 뜨는 중이거나 외부 서버가 멈췄으면 5초 뒤 다시 시도 (그 밖에는 다음 주기)
      if (!initialized || external) setTimeout(check, 5000);
    } finally {
      checking = false;
    }
  }

  setTimeout(check, 5000);
  // 외부 서버에 연결했을 때는 서버가 멈춘 것을 빨리 알아채도록 5초마다 확인 (로컬 요청이라 부담 없음)
  setInterval(check, external ? 5000 : POLL_MS);
}
