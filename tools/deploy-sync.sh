#!/usr/bin/env bash
# 发布事线同步版前端，并把同一版本推送到 GitHub。
#
# 用法（在这台 Mac 的「终端」里）：
#   cd ~/Desktop/猫和老虎/我的尝试/事线 && bash tools/deploy-sync.sh
#
# 流程按《个人服务器部署方案》第六节：本地检查 → 推送 GitHub → 本地构建 → 只读检查服务器
# → 上传到暂存目录并逐个文件校验 → 备份旧版本并切换 → 公网验收；验收不过自动换回旧版本。
# 只替换 /var/www/shixian-shared 的静态文件；不碰同步服务、SQLite 库、Nginx 配置和其他网站。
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

if [ -n "${SHIXIAN_SSH:-}" ]; then
  read -r -a SSH <<<"$SHIXIAN_SSH"
else
  SSH=(ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10 "$HOST")
fi
remote() { "${SSH[@]}" "$1"; }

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
# 切换之后、验收通过之前，不管因为什么中断（出错、按了 Ctrl-C、终端被关），都自动换回旧版本。
on_exit() {
  status=$?
  set +e
  trap '' PIPE INT TERM HUP
  if [ "$SWITCHED" = 1 ] && [ "$VERIFIED" = 0 ]; then rollback; fi
  if [ "$status" != 0 ]; then say ""; say "发布没有完成（停在出错或中断的那一步）。日志：$LOG"; fi
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

step "1/7 本地检查"
[ -z "$(git status --porcelain)" ] || fail "有未提交的改动。先提交，再发布同一版本。"
[ "$(git rev-parse --abbrev-ref HEAD)" = "main" ] || fail "当前不在 main 分支。"
COMMIT=$(git rev-parse --short HEAD)
echo "要发布的版本：$COMMIT $(git log -1 --format=%s)"
if [ -z "${SHIXIAN_SKIP_PUSH:-}" ]; then
  # 推送前核对仓库仍是私有：不登录访问 GitHub API，私有仓库应返回 404。
  code=$(curl -s -o /dev/null -w '%{http_code}' https://api.github.com/repos/Lynn07160419/shixian || true)
  [ "$code" = "404" ] || fail "GitHub 对未登录访问返回 $code（私有仓库应为 404），仓库可能已公开，停止推送。"
  echo "仓库仍是私有。"
  [ -r "$KEY" ] || [ -n "${SHIXIAN_SSH:-}" ] || fail "找不到部署密钥 $KEY。"
fi

step "2/7 推送 GitHub"
if [ -n "${SHIXIAN_SKIP_PUSH:-}" ]; then
  echo "（演练：跳过推送）"
else
  git push origin main
  git fetch -q origin main
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || fail "推送后 GitHub 上的 main 与本地不一致。"
  echo "GitHub main 已是 $COMMIT。"
fi

step "3/7 本地构建"
WORK=$(mktemp -d)
BUILD="$WORK/shixian-$STAMP"
node tools/build-sync.mjs "$BUILD"
grep -q 'name="shixian-storage" content="server"' "$BUILD/index.html" || fail "构建出的 index.html 不是同步版。"
( cd "$BUILD" && find . -type f -print0 | sort -z | xargs -0 shasum -a 256 ) > "$WORK/local.sha256"
echo "构建完成：$(wc -l < "$WORK/local.sha256" | tr -d ' ') 个文件。"

step "4/7 只读检查服务器"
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

step "5/7 上传到暂存目录并逐个文件校验"
remote "mkdir -p '$STAGE'"
# COPYFILE_DISABLE：不把 Mac 的 ._ 隐藏属性文件打进包里；--no-same-owner：文件归服务器的 root 所有。
COPYFILE_DISABLE=1 tar -C "$BUILD" -cf - . | remote "tar -C '$STAGE' --no-same-owner -xf -"
remote "cd '$STAGE' && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum" > "$WORK/stage.sha256"
if ! diff -q "$WORK/local.sha256" "$WORK/stage.sha256" >/dev/null; then
  remote "rm -rf '$STAGE'" || true
  fail "上传后的文件校验不一致，已删除暂存目录，线上没有改动。"
fi
echo "暂存目录 $STAGE 与本地构建逐个文件一致。"

step "6/7 备份旧版本并切换"
SWITCHED=1
remote "set -e; mkdir -p '$BACKUPS'; mv '$LIVE' '$BACKUP'; mv '$STAGE' '$LIVE'"
echo "已切换。旧版本备份在 $BACKUP"

step "7/7 验收"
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
for file in index.html src/main.js src/components/quick-jump.js src/components/todo-list.js src/pages/home.js src/styles/overview.css src/styles/components.css; do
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

rm -rf "$WORK"
printf '\n✓ 发布完成：版本 %s，%s\n' "$COMMIT" "$SITE/"
printf '  旧版本备份：%s\n' "$BACKUP"
printf '  回滚：ssh 登录后执行 mv %s %s.rolled-back-%s && mv %s %s\n' "$LIVE" "$LIVE" "$STAMP" "$BACKUP" "$LIVE"
printf '  日志：%s\n' "$LOG"
printf '  打开页面后若还是旧样子，刷新一次即可。\n'

# 本地演练（不连服务器、不推送）：
#   SHIXIAN_SKIP_PUSH=1 SHIXIAN_SKIP_OTHERS=1 SHIXIAN_ASSUME_YES=1 \
#   SHIXIAN_SSH="bash -c" SHIXIAN_REMOTE_ROOT=/tmp/fake-server SHIXIAN_SITE=http://127.0.0.1:端口 \
#   bash tools/deploy-sync.sh
