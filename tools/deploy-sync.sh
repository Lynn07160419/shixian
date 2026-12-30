#!/usr/bin/env bash
# 发布事线同步版：网页和同步服务代码一起更新，并把同一版本推送到 GitHub（公开仓库，MIT 开源）。
#
# 用法（在这台 Mac 的「终端」里）：
#   cd ~/Desktop/猫和老虎/我的尝试/事线 && bash tools/deploy-sync.sh
#
# 流程按《个人服务器部署方案》第六节：本地检查 → 接上 GitHub 上的新提交、检查只推项目文件 → 推送 GitHub → 本地构建 → 只读检查服务器
# → 上传到暂存目录并逐个文件校验 → 备份旧版本并切换 → 公网验收；验收不过自动换回旧版本。
# 网页：只替换 /var/www/shixian-shared 的静态文件。
# 同步服务：只在 server/ 里同步服务自己用的文件和线上不一样时才更新；先在线备份 SQLite 库并做
# 完整性检查，再逐个替换文件、只重启 shixian-sync。数据库本身从不覆盖，回滚只换回程序文件。
# 自习桥接服务（study_gateway.py、classroom_query.*）、Nginx、systemd 配置和其他网站都不动。
# 生产机上不构建，只做文件校验和切换。不读取、不输出任何密钥内容。
#
# 本地演练（不连服务器、不推送）可用环境变量替换目标，见文件末尾的说明。
set -euo pipefail
export LC_ALL=C

KEY=${SHIXIAN_SSH_KEY:-/Users/lynn/.ssh/ecs_deploy_39_96_206_228}
HOST=${SHIXIAN_HOST:-root@39.96.206.228}
SITE=${SHIXIAN_SITE:-https://39.96.206.228:8443}
R=${SHIXIAN_REMOTE_ROOT:-}                      # 演练时把服务器路径挪到一个本地目录下
LIVE="$R/var/www/shixian-shared"
BACKUPS="$R/var/backups"
STAMP=$(date +%Y%m%d-%H%M%S)
STAGE="$LIVE.new-$STAMP"
BACKUP="$BACKUPS/shixian-shared-$STAMP"
SVC_LIVE="$R/opt/shixian-sync"
SVC_STAGE="$SVC_LIVE.new-$STAMP"
SVC_BACKUP="$BACKUPS/shixian-sync-$STAMP"
DB="$R/var/lib/shixian-sync/records.sqlite3"
# 同步服务（shixian-sync）读取的文件。自习桥接服务的文件另有服务在用，这里只比对、不更新。
SVC_FILES=(sync_server.py codex_access.py codex_records.py assistant_service.py study_client.py schedule_math.py assistant-tools.json
  skills/daily-planning/SKILL.md skills/rest-and-meals/SKILL.md skills/SOURCES.md skills/LICENSES.md)
# 可选的个人表情与程序一起校验和备份，始终放在登录接口后面，不进入静态站点。
for sticker in server/stickers/*; do
  if [[ -f "$sticker" && ! -L "$sticker" && "$sticker" =~ ^server/stickers/[a-z][a-z0-9_-]{0,31}\.(png|jpg|webp)$ ]]; then
    SVC_FILES+=("${sticker#server/}")
  fi
done
BRIDGE_FILES=(study_gateway.py classroom_query.py classroom_query.mjs)
# 重启和查看服务状态的命令；本地演练时换成假的。状态命令在服务正常时输出主进程号。
SVC_RESTART=${SHIXIAN_SVC_RESTART:-systemctl restart shixian-sync}
SVC_STATUS=${SHIXIAN_SVC_STATUS:-systemctl is-active --quiet shixian-sync && systemctl show -p MainPID --value shixian-sync}
API_EXPECT=${SHIXIAN_API_EXPECT:-401}

if [ -n "${SHIXIAN_SSH:-}" ]; then
  read -r -a SSH <<<"$SHIXIAN_SSH"
else
  SSH=(ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10 "$HOST")
fi
remote() { "${SSH[@]}" "$1"; }
# 把本地写好的一段脚本交给服务器执行，参数原样带过去。
remote_script() { local file=$1; shift; "${SSH[@]}" "bash -s -- $(printf '%q ' "$@")" < "$file"; }

cd "$(dirname "$0")/.."
ROOT=$(pwd)
LOG_DIR="$ROOT/docs/deploy-logs"          # docs/ 不进 Git，日志只留在本机
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/$STAMP.log"
exec > >(tee -a "$LOG") 2>&1

step() { printf '\n== %s\n' "$*"; }
fail() { printf '\n✗ %s\n' "$*"; printf '日志：%s\n' "$LOG"; exit 1; }
SWITCHED=0
VERIFIED=0
SVC_SWITCHED=0
SVC_VERIFIED=0
SVC_CHANGED=()
# 收尾时的话直接写到终端和日志：按了 Ctrl-C 之后，记日志的管道可能已经不在了。
say() {
  if { : >/dev/tty; } 2>/dev/null; then printf '%s\n' "$1" >/dev/tty; printf '%s\n' "$1" >>"$LOG" 2>/dev/null
  else printf '%s\n' "$1" 2>/dev/null; fi
  return 0
}
rollback() {
  # 先恢复、后说话：中断时输出管道可能已经断了，说话失败不能耽误恢复。
  # 不论切换停在哪一步都能恢复：有备份才动；新版本若已就位，先挪开再把备份放回。
  if remote "set -e; test -d '$BACKUP' || exit 0; if [ -e '$LIVE' ]; then mv '$LIVE' '$LIVE.failed-$STAMP'; fi; mv '$BACKUP' '$LIVE'"; then
    say "已换回旧版本；没通过的新版本留在 $LIVE.failed-$STAMP 供排查。"
  else
    say "自动换回失败！请登录服务器手动执行：mv $LIVE $LIVE.failed-$STAMP && mv $BACKUP $LIVE"
  fi
}
# 同步服务只换回程序文件（本次新增的文件删掉），再重启；数据库保持现状，不回灌备份。
rollback_service() {
  if remote_script "$WORK/svc-rollback.sh" "$SVC_LIVE" "$SVC_BACKUP" "$SVC_RESTART" "${SVC_CHANGED[@]}"; then
    say "同步服务已换回旧程序并重启；数据库没有动。旧程序和数据库备份在 $SVC_BACKUP"
  else
    say "同步服务自动换回失败！旧程序在 $SVC_BACKUP/code，请登录服务器把这些文件放回 $SVC_LIVE 后执行：$SVC_RESTART"
  fi
}
# 切换之后、验收通过之前，不管因为什么中断（出错、按了 Ctrl-C、终端被关），都自动换回旧版本。
on_exit() {
  status=$?
  set +e
  trap '' PIPE INT TERM HUP
  if [ "$SVC_SWITCHED" = 1 ] && [ "$SVC_VERIFIED" = 0 ]; then
    rollback_service
    # 网页在这之前已经验收通过，留在新版本：新网页配旧同步服务也能正常用，只是少了这次服务端的改动。
    if [ "$VERIFIED" = 1 ]; then say "网页已更新并通过验收，保留新版本；同步服务仍是旧程序，可以排查后再运行一次本脚本。"; fi
  fi
  if [ "$SWITCHED" = 1 ] && [ "$VERIFIED" = 0 ]; then rollback; fi
  if [ "$status" != 0 ]; then say ""; say "发布没有完成（停在出错或中断的那一步）。日志：$LOG"; fi
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

step "1/9 本地检查"
[ -z "$(git status --porcelain)" ] || fail "有未提交的改动。先提交，再发布同一版本。"
[ "$(git rev-parse --abbrev-ref HEAD)" = "main" ] || fail "当前不在 main 分支。"
COMMIT=$(git rev-parse --short HEAD)
echo "要发布的版本：$COMMIT $(git log -1 --format=%s)"
if [ -z "${SHIXIAN_SKIP_PUSH:-}" ]; then
  # 仓库已按你的决定公开（MIT 开源）。这里只报告现状；真正的把关在下一步：推上去的只能是项目文件。
  code=$(curl -s -o /dev/null -w '%{http_code}' "${SHIXIAN_REPO_API:-https://api.github.com/repos/Lynn07160419/shixian}" || true)
  case "$code" in
    200) echo "GitHub 仓库是公开的：推上去的内容任何人都能看到。" ;;
    404) echo "GitHub 仓库是私有的。" ;;
    *) fail "读不到 GitHub 仓库的状态（返回 $code），先不推送。检查网络后再运行一次。" ;;
  esac
  [ -r "$KEY" ] || [ -n "${SHIXIAN_SSH:-}" ] || fail "找不到部署密钥 $KEY。"
fi

step "2/9 推送 GitHub"
if [ -n "${SHIXIAN_SKIP_PUSH:-}" ]; then
  echo "（演练：跳过推送）"
else
  git fetch -q origin main
  # GitHub 上有这台电脑还没有的提交（例如别处加的开源许可证）：把本地的新提交接在它们后面，不覆盖别人的提交。
  if ! git merge-base --is-ancestor origin/main HEAD; then
    echo "GitHub 上有这台电脑还没有的提交："
    git log --oneline HEAD..origin/main | sed 's/^/  /'
    if git rebase -q origin/main; then
      COMMIT=$(git rev-parse --short HEAD)
      echo "已把本地提交接在后面，要发布的版本变为：$COMMIT"
    else
      git rebase --abort || true
      fail "本地提交和 GitHub 上的新提交有冲突，没有推送，线上也没有改动。请先手动合并再发布。"
    fi
  fi
  # 公开仓库只放项目文件：数据库、密钥、配置、备份、日志和只留本机的资料一律不推。
  risky=$(git -c core.quotepath=off diff --name-only origin/main..HEAD | grep -E '\.(sqlite3?|db|key|pem|p12|env|log)$|(^|/)\.env|(^|/)(account|assistant|study|codex-devices|shixian-connection)\.json$|^server/stickers/|备份|旧记录|server-login|^docs/(deploy-logs|test-artifacts)/|^docs/(体验与美化讲解|需求偏好与核查记录|事线对话记录|课表数据)' || true)
  [ -z "$risky" ] || fail "这些文件不该推到公开仓库，没有推送：$(echo "$risky" | tr '\n' ' ')"
  echo "要推送的提交只含项目文件："
  git diff --stat origin/main..HEAD | tail -1 | sed 's/^/  /'
  git push origin main
  git fetch -q origin main
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || fail "推送后 GitHub 上的 main 与本地不一致。"
  echo "GitHub main 已是 $COMMIT。"
fi

step "3/9 本地构建"
WORK=$(mktemp -d)
BUILD="$WORK/shixian-$STAMP"
node tools/build-sync.mjs "$BUILD"
grep -q 'name="shixian-storage" content="server"' "$BUILD/index.html" || fail "构建出的 index.html 不是同步版。"
( cd "$BUILD" && find . -type f -print0 | sort -z | xargs -0 shasum -a 256 ) > "$WORK/local.sha256"
echo "构建完成：$(wc -l < "$WORK/local.sha256" | tr -d ' ') 个文件。"

step "4/9 只读检查服务器"
remote "set -e
  if [ -z '$R' ]; then systemctl is-active --quiet nginx && systemctl is-active --quiet shixian-sync || { echo '服务不在运行'; exit 1; }; fi
  test -d '$LIVE' && test ! -L '$LIVE' || { echo '$LIVE 不是普通目录'; exit 1; }
  test ! -e '$STAGE'
  echo \"磁盘可用：\$(df -h / | awk 'NR==2{print \$4}')\"
  if command -v free >/dev/null; then echo \"内存可用：\$(free -m | awk 'NR==2{print \$7}') MiB\"; fi" \
  || fail "服务器检查没通过，没有做任何改动。"
# 服务器上有、新版本里没有的文件：旧版本删掉的模块，或者有人手动放上去的东西。列出来让你确认。
remote "cd '$LIVE' && find . -type f | LC_ALL=C sort" > "$WORK/remote.list"
( cd "$BUILD" && find . -type f | sort ) > "$WORK/local.list"
EXTRA=$(comm -23 "$WORK/remote.list" "$WORK/local.list" || true)
if [ -n "$EXTRA" ]; then
  echo "线上有、新版本里没有的文件（切换后会只留在备份里）："
  echo "$EXTRA" | sed 's/^/  /'
  if [ -z "${SHIXIAN_ASSUME_YES:-}" ]; then
    read -r -p "继续发布吗？[y/N] " answer
    [ "$answer" = "y" ] || [ "$answer" = "Y" ] || fail "已取消，服务器没有改动。"
  fi
fi

# 同步服务：本地 server/ 与线上 /opt/shixian-sync 逐个文件比对，只更新不一样的。
( cd server && shasum -a 256 "${SVC_FILES[@]}" "${BRIDGE_FILES[@]}" ) > "$WORK/svc-local.sha256"
remote "cd '$SVC_LIVE' || exit 1; for f in ${SVC_FILES[*]} ${BRIDGE_FILES[*]}; do if [ -f \"\$f\" ]; then sha256sum \"\$f\"; else echo \"缺少 \$f\"; fi; done" \
  > "$WORK/svc-remote.sha256" || fail "读不到线上同步服务目录 $SVC_LIVE，没有做任何改动。"
differs() { [ "$(awk -v f="$1" '$2==f{print $1}' "$WORK/svc-local.sha256")" != "$(awk -v f="$1" '$2==f{print $1}' "$WORK/svc-remote.sha256")" ]; }
for f in "${SVC_FILES[@]}"; do if differs "$f"; then SVC_CHANGED+=("$f"); fi; done
BRIDGE_CHANGED=()
for f in "${BRIDGE_FILES[@]}"; do if differs "$f"; then BRIDGE_CHANGED+=("$f"); fi; done
if [ ${#BRIDGE_CHANGED[@]} -gt 0 ]; then
  echo "提醒：自习桥接服务的文件和线上不同（${BRIDGE_CHANGED[*]}）。它们属于另一个服务，这个脚本不更新。"
fi
if [ ${#SVC_CHANGED[@]} -eq 0 ]; then
  echo "同步服务代码与线上一致，这次不重启服务。"
else
  echo "同步服务要更新的文件（会重启 shixian-sync，几秒内恢复，打开着的页面会自己重连）："
  printf '  %s\n' "${SVC_CHANGED[@]}"
  remote "test -f '$DB' && command -v python3 >/dev/null" || fail "服务器上找不到数据库 $DB 或 python3，没有做任何改动。"
  if [ -z "${SHIXIAN_ASSUME_YES:-}" ]; then
    read -r -p "一起更新同步服务吗？[y/N] " answer
    [ "$answer" = "y" ] || [ "$answer" = "Y" ] || fail "已取消，服务器没有改动。"
  fi
fi

# 服务器上执行的三段脚本：准备（备份 + 暂存 + 试导入）、切换、换回。
cat > "$WORK/svc-prepare.sh" <<'REMOTE'
set -euo pipefail
LIVE=$1 STAGE=$2 BACKUP=$3 DB=$4; shift 4
umask 077
if [ -e "$STAGE" ] || [ -e "$BACKUP" ]; then echo "暂存或备份目录已存在：$STAGE / $BACKUP" >&2; exit 1; fi
mkdir -p "$BACKUP/code"
# 数据库用 SQLite 在线备份，不停服务；备份后立即做完整性检查。
python3 - "$DB" "$BACKUP/records.sqlite3" <<'PY'
import sqlite3, sys
source = sqlite3.connect(f'file:{sys.argv[1]}?mode=ro', uri=True)
target = sqlite3.connect(sys.argv[2])
source.backup(target)
result = target.execute('pragma integrity_check').fetchone()[0]
print('数据库在线备份完成，完整性检查：' + result)
sys.exit(0 if result == 'ok' else 1)
PY
chmod 600 "$BACKUP/records.sqlite3"
: > "$BACKUP/new-files"
for f in "$@"; do
  if [ -f "$LIVE/$f" ]; then mkdir -p "$BACKUP/code/$(dirname "$f")"; cp -a "$LIVE/$f" "$BACKUP/code/$f"
  else echo "$f" >> "$BACKUP/new-files"; fi
done
# 暂存目录 = 线上目录的完整副本 + 新文件，在里面试导入，导入不了就不切换。
umask 022
echo "线上同步服务目录大小：$(du -sh "$LIVE" | cut -f1)"
cp -a "$LIVE" "$STAGE"
REMOTE
cat > "$WORK/svc-check.sh" <<'REMOTE'
set -euo pipefail
STAGE=$1; shift
cd "$STAGE"
for f in "$@"; do chmod 644 "$f"; done
sha256sum "$@"
PYTHONDONTWRITEBYTECODE=1 python3 -c "import json, sync_server, assistant_service, study_client, schedule_math; json.load(open('assistant-tools.json', encoding='utf-8'))" >&2
REMOTE
cat > "$WORK/svc-switch.sh" <<'REMOTE'
set -euo pipefail
LIVE=$1 STAGE=$2 RESTART=$3 STAMP=$4; shift 4
# 逐个文件先写临时名再改名，任何时刻线上文件要么是旧的完整版，要么是新的完整版。
for f in "$@"; do
  mkdir -p "$LIVE/$(dirname "$f")"
  cp -p "$STAGE/$f" "$LIVE/$f.tmp-$STAMP"
  mv -f "$LIVE/$f.tmp-$STAMP" "$LIVE/$f"
done
cd "$LIVE" && sha256sum "$@"
eval "$RESTART"
REMOTE
cat > "$WORK/svc-rollback.sh" <<'REMOTE'
set -uo pipefail
LIVE=$1 BACKUP=$2 RESTART=$3; shift 3
for f in "$@"; do
  if [ -f "$BACKUP/code/$f" ]; then cp -p "$BACKUP/code/$f" "$LIVE/$f.back"; mv -f "$LIVE/$f.back" "$LIVE/$f"
  elif grep -qxF "$f" "$BACKUP/new-files" 2>/dev/null; then rm -f "$LIVE/$f"; fi
done
eval "$RESTART"
REMOTE

step "5/9 上传网页到暂存目录并逐个文件校验"
remote "mkdir -p '$STAGE'"
# COPYFILE_DISABLE：不把 Mac 的 ._ 隐藏属性文件打进包里；--no-same-owner：文件归服务器的 root 所有。
COPYFILE_DISABLE=1 tar -C "$BUILD" -cf - . | remote "tar -C '$STAGE' --no-same-owner -xf -"
remote "cd '$STAGE' && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum" > "$WORK/stage.sha256"
if ! diff -q "$WORK/local.sha256" "$WORK/stage.sha256" >/dev/null; then
  remote "rm -rf '$STAGE'" || true
  fail "上传后的文件校验不一致，已删除暂存目录，线上没有改动。"
fi
echo "暂存目录 $STAGE 与本地构建逐个文件一致。"

step "6/9 备份旧网页并切换"
SWITCHED=1
remote "set -e; mkdir -p '$BACKUPS'; mv '$LIVE' '$BACKUP'; mv '$STAGE' '$LIVE'"
echo "已切换。旧版本备份在 $BACKUP"

step "7/9 验收网页"
problems=0
code=$(curl -s -o "$WORK/index.html" -w '%{http_code}' "$SITE/" || echo 000)
if [ "$code" = "200" ] && grep -q 'name="shixian-storage" content="server"' "$WORK/index.html"; then
  echo "✓ 事线入口 $SITE/ 返回 200，是同步版页面"
else
  echo "✗ 事线入口返回 $code"; problems=$((problems + 1))
fi
code=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/login/" || echo 000)
[ "$code" = "200" ] && echo "✓ 登录页 200" || { echo "✗ 登录页返回 $code"; problems=$((problems + 1)); }
code=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/local-records/" || echo 000)
[ "$code" = "200" ] && echo "✓ 旧记录导出入口 200" || { echo "✗ 旧记录导出入口返回 $code"; problems=$((problems + 1)); }
# 公网实际拿到的文件必须和本地构建一模一样（顺带确认没有被缓存成旧版本）。
public_files=(index.html src/main.js src/components/quick-jump.js src/components/todo-list.js src/pages/home.js src/styles/overview.css src/styles/components.css)
if [ -f "$BUILD/src/main.css" ]; then public_files+=(src/main.css); fi
for file in "${public_files[@]}"; do
  want=$(shasum -a 256 "$BUILD/$file" | awk '{print $1}')
  got=$( (curl -s -H 'Cache-Control: no-cache' "$SITE/$file" || true) | shasum -a 256 | awk '{print $1}')
  if [ "$want" = "$got" ]; then echo "✓ $file 与本地构建一致"; else echo "✗ $file 公网内容与本地构建不一致"; problems=$((problems + 1)); fi
done
[ "$problems" -eq 0 ] || fail "验收有 $problems 项没通过。"
VERIFIED=1
# 其他网站只看入口是否还在（这次没有动它们）。
if [ -z "${SHIXIAN_SKIP_OTHERS:-}" ]; then
  for url in https://39.96.206.228/ https://39.96.206.228/dining/ https://39.96.206.228/portfolio/; do
    printf '  其他入口 %s → %s\n' "$url" "$(curl -s -o /dev/null -w '%{http_code}' "$url" || echo 000)"
  done
fi

if [ ${#SVC_CHANGED[@]} -gt 0 ]; then
  step "8/9 更新同步服务"
  remote_script "$WORK/svc-prepare.sh" "$SVC_LIVE" "$SVC_STAGE" "$SVC_BACKUP" "$DB" "${SVC_CHANGED[@]}" \
    || { remote "rm -rf '$SVC_STAGE'" || true; fail "备份或准备暂存目录没有成功，同步服务没有改动。"; }
  echo "数据库和旧程序已备份到 $SVC_BACKUP"
  COPYFILE_DISABLE=1 tar -C server -cf - "${SVC_CHANGED[@]}" | remote "tar -C '$SVC_STAGE' --no-same-owner -xf -"
  ( cd server && shasum -a 256 "${SVC_CHANGED[@]}" ) > "$WORK/svc-want.sha256"
  remote_script "$WORK/svc-check.sh" "$SVC_STAGE" "${SVC_CHANGED[@]}" > "$WORK/svc-stage.sha256" \
    || { remote "rm -rf '$SVC_STAGE'" || true; fail "新程序在服务器上试导入失败，同步服务没有改动。"; }
  diff -q "$WORK/svc-want.sha256" "$WORK/svc-stage.sha256" >/dev/null \
    || { remote "rm -rf '$SVC_STAGE'" || true; fail "上传后的服务文件校验不一致，同步服务没有改动。"; }
  echo "暂存目录里的新程序校验一致，能正常导入。"
  SVC_SWITCHED=1
  remote_script "$WORK/svc-switch.sh" "$SVC_LIVE" "$SVC_STAGE" "$SVC_RESTART" "$STAMP" "${SVC_CHANGED[@]}" > "$WORK/svc-live.sha256" \
    || fail "替换或重启同步服务时出错。"
  remote "rm -rf '$SVC_STAGE'" || true
  echo "已替换 ${#SVC_CHANGED[@]} 个文件并重启 shixian-sync。"

  step "9/9 验收同步服务"
  svc_problems=0
  diff -q "$WORK/svc-want.sha256" "$WORK/svc-live.sha256" >/dev/null \
    && echo "✓ 线上程序文件与本地一致" || { echo "✗ 线上程序文件与本地不一致"; svc_problems=$((svc_problems + 1)); }
  sleep 2
  pid1=$(remote "$SVC_STATUS" || true)
  sleep 3
  pid2=$(remote "$SVC_STATUS" || true)
  if [ -n "$pid1" ] && [ "$pid1" = "$pid2" ] && [ "$pid1" != 0 ]; then echo "✓ shixian-sync 在运行，5 秒内没有反复重启"
  else echo "✗ shixian-sync 没有稳定运行（主进程：${pid1:-无} → ${pid2:-无}）"; svc_problems=$((svc_problems + 1)); fi
  code=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/api/shixian/snapshot" || echo 000)
  [ "$code" = "$API_EXPECT" ] && echo "✓ 未登录访问同步接口返回 $code（服务在应答，权限照旧）" \
    || { echo "✗ 未登录访问同步接口返回 $code（应为 $API_EXPECT）"; svc_problems=$((svc_problems + 1)); }
  [ "$svc_problems" -eq 0 ] || fail "同步服务验收有 $svc_problems 项没通过。"
  SVC_VERIFIED=1
else
  step "8/9 同步服务无需更新"
fi

rm -rf "$WORK"
printf '\n✓ 发布完成：版本 %s，%s\n' "$COMMIT" "$SITE/"
printf '  旧版本备份：%s\n' "$BACKUP"
printf '  回滚：ssh 登录后执行 mv %s %s.rolled-back-%s && mv %s %s\n' "$LIVE" "$LIVE" "$STAMP" "$BACKUP" "$LIVE"
if [ ${#SVC_CHANGED[@]} -gt 0 ]; then
  printf '  同步服务：更新了 %s 个文件；数据库在线备份和旧程序在 %s\n' "${#SVC_CHANGED[@]}" "$SVC_BACKUP"
fi
printf '  日志：%s\n' "$LOG"
printf '  打开页面后若还是旧样子，刷新一次即可。\n'

# 本地演练（不连服务器、不推送）：
#   SHIXIAN_SKIP_PUSH=1 SHIXIAN_SKIP_OTHERS=1 SHIXIAN_ASSUME_YES=1 \
#   SHIXIAN_SSH="bash -c" SHIXIAN_REMOTE_ROOT=/tmp/fake-server SHIXIAN_SITE=http://127.0.0.1:端口 \
#   SHIXIAN_SVC_RESTART=true SHIXIAN_SVC_STATUS="echo 4242" SHIXIAN_API_EXPECT=404 \
#   bash tools/deploy-sync.sh
