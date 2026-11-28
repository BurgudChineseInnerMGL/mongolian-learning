#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
# 安装正式 TLS 证书（腾讯云 / 阿里云 / Let's Encrypt 的 PEM 都行）
#
#   ./install-cert.sh <证书文件> <私钥文件>
#
# 例：
#   ./install-cert.sh ~/example.com_bundle.crt ~/example.com.key
#
# 做的事：
#   1. 校验两个文件都是合法的 PEM、证书和私钥确实是一对；
#   2. 打印域名 / 有效期，让你确认没拿错（拿到别的域名的证书是常见事故）；
#   3. 把旧的 backend/tls 备份成 tls/backup-<时间>，再写入 cert.pem / key.pem；
#   4. 私钥权限收紧到 600。
#
# 之后必须重启进程才生效（sh start.sh 或 systemctl restart …）。
# 注意：证书只对证书里写的域名有效，用 IP 访问照样报错。
# ─────────────────────────────────────────────────────────────
set -euo pipefail

CERT_SRC="${1:-}"
KEY_SRC="${2:-}"

if [ -z "$CERT_SRC" ] || [ -z "$KEY_SRC" ]; then
  echo "用法: $0 <证书文件(.crt/.pem)> <私钥文件(.key)>"
  exit 1
fi
for f in "$CERT_SRC" "$KEY_SRC"; do
  [ -f "$f" ] || { echo "[X] 找不到文件: $f"; exit 1; }
done
command -v openssl >/dev/null 2>&1 || { echo "[X] 没装 openssl，先 apt install openssl"; exit 1; }

# ── 1. 格式校验 ──
if ! openssl x509 -in "$CERT_SRC" -noout >/dev/null 2>&1; then
  echo "[X] 证书解析失败：$CERT_SRC"
  echo "    如果你下的是 IIS 的 .pfx 或 Apache 的 .crt+.ca-bundle 分开文件，需要先合成："
  echo "    cat 域名.crt 中间证书.crt > bundle.crt  （顺序：站点证书在前，中间证书在后）"
  exit 1
fi
if ! openssl pkey -in "$KEY_SRC" -noout >/dev/null 2>&1; then
  echo "[X] 私钥解析失败（可能是加密私钥，需要先去掉口令）：$KEY_SRC"
  echo "    openssl pkey -in 原.key -out 新.key"
  exit 1
fi

# ── 2. 证书和私钥是不是一对 ──
CERT_PUB=$(openssl x509 -in "$CERT_SRC" -noout -pubkey | openssl pkey -pubin -outform der 2>/dev/null | openssl sha256)
KEY_PUB=$(openssl pkey -in "$KEY_SRC" -pubout -outform der 2>/dev/null | openssl sha256)
if [ "$CERT_PUB" != "$KEY_PUB" ]; then
  echo "[X] 证书和私钥不是一对（公钥指纹不一致），多半是拿错了文件"
  echo "    证书: $CERT_PUB"
  echo "    私钥: $KEY_PUB"
  exit 1
fi

echo "── 证书信息 ──────────────────────────────────"
openssl x509 -in "$CERT_SRC" -noout -subject -issuer -dates | sed 's/^/  /'
SAN=$(openssl x509 -in "$CERT_SRC" -noout -ext subjectAltName 2>/dev/null | tail -n +2 | tr -d ' ' || true)
[ -n "$SAN" ] && echo "  SAN: $SAN"
EXP=$(openssl x509 -in "$CERT_SRC" -noout -enddate | cut -d= -f2)
echo "  有效期至: $EXP"
echo "──────────────────────────────────────────────"

# 只剩不到 15 天就提醒续签
if ! openssl x509 -in "$CERT_SRC" -noout -checkend $((15*86400)) >/dev/null 2>&1; then
  echo "  [!] 这张证书 15 天内到期，装上去记得马上续"
fi

# ── 3. 备份 + 写入 ──
HERE=$(cd "$(dirname "$0")" && pwd)
TLS_DIR=$(cd "$HERE/.." && pwd)/tls
mkdir -p "$TLS_DIR"

if [ -f "$TLS_DIR/cert.pem" ] || [ -f "$TLS_DIR/key.pem" ]; then
  BACKUP="$TLS_DIR/backup-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$BACKUP"
  cp -p "$TLS_DIR/cert.pem" "$BACKUP/" 2>/dev/null || true
  cp -p "$TLS_DIR/key.pem" "$BACKUP/" 2>/dev/null || true
  echo "  旧证书已备份: $BACKUP"
fi

cp "$CERT_SRC" "$TLS_DIR/cert.pem"
cp "$KEY_SRC"  "$TLS_DIR/key.pem"
chmod 644 "$TLS_DIR/cert.pem"
chmod 600 "$TLS_DIR/key.pem" 2>/dev/null || true

echo ""
echo "[OK] 已写入:"
echo "     $TLS_DIR/cert.pem"
echo "     $TLS_DIR/key.pem"
echo ""
echo "下一步（必须重启才生效）："
echo "     sh start.sh                 # 前台跑的话先 Ctrl+C 停掉旧的"
echo "     systemctl restart <服务名>   # systemd 部署"
echo ""
echo "验证："
echo "     openssl x509 -in $TLS_DIR/cert.pem -noout -subject -dates"
echo "     curl -I https://<你的域名>:8443"
echo "     浏览器打开 https://<你的域名>:8443 ，不应再提示不安全"
