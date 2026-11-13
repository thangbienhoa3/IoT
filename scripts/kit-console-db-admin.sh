#!/usr/bin/env bash
# phpMyAdmin riêng cho MariaDB của dự án, chỉ nghe trên loopback.
set -euo pipefail
umask 077
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PHP="${KIT_ADMIN_PHP:-/opt/homebrew/opt/php@8.4/bin/php}"
PMA_SOURCE="${KIT_ADMIN_SOURCE:-/opt/homebrew/share/phpmyadmin}"
ADMIN_ROOT="$ROOT/.local/kit-console/phpmyadmin"
case "${1:-start}" in
 start)
  if [ ! -x "$PHP" ] || [ ! -f "$PMA_SOURCE/index.php" ]; then
   echo 'Cần cài: brew install php@8.4 phpmyadmin' >&2; exit 1
  fi
  bash "$ROOT/scripts/kit-console-local.sh" database
  mkdir -p "$ADMIN_ROOT/tmp" "$ADMIN_ROOT/sessions"
  chmod 700 "$ADMIN_ROOT" "$ADMIN_ROOT/tmp" "$ADMIN_ROOT/sessions"
  # Bản sao riêng để cấu hình không ảnh hưởng phpMyAdmin của ứng dụng khác.
  if [ ! -d "$ADMIN_ROOT/public" ]; then
   mkdir "$ADMIN_ROOT/public"
   cp -R "$PMA_SOURCE/." "$ADMIN_ROOT/public/"
   # Homebrew có thể cài config dưới dạng symlink ra cấu hình chung.
   if [ -L "$ADMIN_ROOT/public/config.inc.php" ]; then
    unlink "$ADMIN_ROOT/public/config.inc.php"
   fi
  fi
  export KIT_ADMIN_ROOT="$ADMIN_ROOT" KIT_PROJECT_ROOT="$ROOT"
  "$PHP" "$ROOT/scripts/kit-console-db-admin-config.php"
  echo 'Quản lý database: http://127.0.0.1:8081 — tài khoản root, mật khẩu để trống (chỉ cụm local).'
  exec "$PHP" -d "session.save_path=$ADMIN_ROOT/sessions" -d upload_max_filesize=64M -d post_max_size=64M -S 127.0.0.1:8081 -t "$ADMIN_ROOT/public" "$ROOT/scripts/kit-console-db-admin-router.php"
  ;;
 *) echo 'Cách dùng: bash scripts/kit-console-db-admin.sh start' >&2; exit 1 ;;
esac
