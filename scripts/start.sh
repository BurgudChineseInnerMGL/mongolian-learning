#!/usr/bin/env sh
# 传统蒙古文学习站 —— 一键启动（Linux / macOS）
# 用法：  sh scripts/start.sh        （或 chmod +x scripts/start.sh 后 ./scripts/start.sh）
# 后台常驻： nohup sh scripts/start.sh > .local/app.log 2>&1 &
set -e

# 脚本在 scripts/ 下，先回到仓库根
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "============================================================"
echo "  传统蒙古文学习站 —— 一键启动"
echo "============================================================"

if ! command -v node >/dev/null 2>&1; then
  echo "[X] 没找到 node。请先安装 Node.js 22.5 或更高版本：https://nodejs.org"
  exit 1
fi
echo "  Node 版本 : $(node -v)"

# ── 前端没编译就先编译 ──────────────────────────────────────
if [ ! -f frontend/dist/index.html ]; then
  echo "  前端还没编译，开始编译…"
  cd frontend
  if [ ! -d node_modules ]; then
    echo "  [X] frontend/node_modules 不存在，先装依赖："
    echo "      cd frontend && pnpm install"
    exit 1
  fi
  if command -v pnpm >/dev/null 2>&1; then pnpm build; else npm run build; fi
  cd "$ROOT"
  echo "  编译完成 ✓"
else
  echo "  前端已编译，跳过编译（要重新编译就删掉 frontend/dist）"
fi

# ── 端口 / 监听地址 ────────────────────────────────────────
: "${PORT:=443}"    # 有 CA 证书就走 443，访问时不用带端口
: "${HOST:=0.0.0.0}"
export PORT HOST

# 443 是特权端口：Linux 下非 root 起不来（EACCES）。
# 这种情况自动退到 8443，免得只看到一屏堆栈；想固定端口就自己 PORT=xxxx 显式指定。
if [ "$PORT" -lt 1024 ] && [ "$(id -u 2>/dev/null || echo 0)" != "0" ]; then
  echo "  [!] 当前不是 root，无法监听 $PORT，改用 8443（访问时记得带 :8443）"
  PORT=8443
  export PORT
fi

# ── TLS 证书 ───────────────────────────────────────────────
# 证书放在仓库根的 .local/tls/（.gitignore 已排除，私钥永不进版本库）。
# 没有证书就用 openssl 现生成一个自签名的（十年有效期），只适合本机调试。
# 生产环境把正式证书放到这里，或用 TLS_CERT / TLS_KEY 指向仓库外的路径。
CERT_DIR="${TLS_DIR:-$ROOT/.local/tls}"
SCHEME="http"
mkdir -p "$CERT_DIR"
if [ -z "${TLS_CERT:-}" ] && { [ ! -f "$CERT_DIR/cert.pem" ] || [ ! -f "$CERT_DIR/key.pem" ]; }; then
  if command -v openssl >/dev/null 2>&1; then
    echo "  生成自签名证书（$CERT_DIR）…"
    openssl req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes \
      -keyout "$CERT_DIR/key.pem" -out "$CERT_DIR/cert.pem" \
      -subj "/CN=localhost" \
      -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" >/dev/null 2>&1 \
      && echo "  证书已生成 ✓（自签名，浏览器首次访问会提示不安全，点「继续访问」即可）" \
      || echo "  [!] openssl 生成证书失败，本次以 HTTP 启动"
  else
    echo "  [!] 没找到 openssl，无法生成证书，本次以 HTTP 启动"
  fi
fi
export TLS_CERT="${TLS_CERT:-$CERT_DIR/cert.pem}"
export TLS_KEY="${TLS_KEY:-$CERT_DIR/key.pem}"
if [ -f "$TLS_CERT" ] && [ -f "$TLS_KEY" ]; then
  SCHEME="https"
fi

# ── 已经在跑了？（"起不来"最常见的原因）──────────────────────
# 端口被占时 node 会直接 EADDRINUSE 退出，只剩一屏堆栈，看着就像"服务坏了"。
# 先说清楚，省得白折腾。
OWNER=""
if command -v ss >/dev/null 2>&1; then
  OWNER=$(ss -ltnp 2>/dev/null | grep -E "[:.]$PORT[[:space:]]" | head -n 1)
elif command -v lsof >/dev/null 2>&1; then
  OWNER=$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | tail -n +2 | head -n 1)
elif command -v netstat >/dev/null 2>&1; then
  OWNER=$(netstat -ltnp 2>/dev/null | grep -E "[:.]$PORT[[:space:]]" | head -n 1)
fi
if [ -n "$OWNER" ]; then
  echo  "  [!] 端口 $PORT 已经被占用 —— 服务很可能已经在跑：$SCHEME://localhost:$PORT"
  echo "      $OWNER"
  echo "      要重启：先停掉上面那个进程，再运行本脚本。"
  exit 0
fi

echo "  监听地址 : $SCHEME://$HOST:$PORT"
echo "  公网访问 : $SCHEME://<服务器IP>:$PORT"
echo "  停止服务 : Ctrl+C（或 kill 掉这个进程）"
echo "============================================================"

cd backend
exec node src/server.mjs
