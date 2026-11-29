#!/usr/bin/env bash
# Pull a complete backup of a Zeropunch instance over GET /api/admin/export (see README «Backup»).
# Runs anywhere with bash, curl, gzip, mktemp, date, ls, sed and grep (a NAS will do: no Node, no jq).
#
#   ZEROPUNCH_URL=https://punch.example.com \
#   ZEROPUNCH_TOKEN_FILE=/root/.zeropunch-backup-token \
#   ZEROPUNCH_BACKUP_DIR=/mnt/backup/zeropunch \
#   scripts/backup-pull.sh            [--url U] [--token-file F] [--dir D] [--keep N] [--allow-empty]
#
# The token file holds BACKUP_TOKEN on its first line, nothing else (mode 600). The token is never on
# a command line: curl reads the header from a private temp file.
#
# Result: <dir>/zeropunch-YYYY-MM-DD-HHMM.ndjson.gz (UTC, mode 600). Line 1 is a header,
#   {"zeropunch_backup":1,"url":"…","version":"…","schema":"…","time":"…Z","users":N,"records":M}
# then one line per row, {"t":"users","r":{…}} and {"t":"records","r":{…}}, users first.
# Exit code 0 only when the whole backup is written; then the oldest files beyond --keep (default 30)
# are removed, only files of exactly this name pattern. A failed pull never removes anything.
#
# The files are sensitive: no one can read them without PEPPER, but they hold the wrapped keys and
# auth hashes, so someone with a copy and PEPPER could guess passphrases offline. Keep them private.

set -eu
umask 077
export LC_ALL=C

url=${ZEROPUNCH_URL:-}
token_file=${ZEROPUNCH_TOKEN_FILE:-}
dir=${ZEROPUNCH_BACKUP_DIR:-}
keep=${ZEROPUNCH_KEEP:-30}
allow_empty=${ZEROPUNCH_ALLOW_EMPTY:-0}
page=${ZEROPUNCH_PAGE:-2000}

die() {
  printf 'backup-pull: %s\n' "$*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case $1 in
    --url) url=${2:-}; shift 2 ;;
    --token-file) token_file=${2:-}; shift 2 ;;
    --dir) dir=${2:-}; shift 2 ;;
    --keep) keep=${2:-}; shift 2 ;;
    --page) page=${2:-}; shift 2 ;;
    --allow-empty) allow_empty=1; shift ;;
    -h | --help) sed -n '2,20p' "$0"; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

[ -n "$url" ] || die 'no instance URL (ZEROPUNCH_URL or --url)'
[ -n "$token_file" ] || die 'no token file (ZEROPUNCH_TOKEN_FILE or --token-file)'
[ -n "$dir" ] || die 'no target directory (ZEROPUNCH_BACKUP_DIR or --dir)'
url=${url%/}
# Only a plain origin (it is written into the header line as it is).
printf '%s' "$url" | grep -Eq '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$|^https?://\[[0-9A-Fa-f:.]+\](:[0-9]{1,5})?$' ||
  die "the URL must be a plain origin like https://punch.example.com, not \"$url\""
printf '%s' "$keep" | grep -Eq '^[1-9][0-9]{0,4}$' || die "--keep must be a number from 1, not \"$keep\""
printf '%s' "$page" | grep -Eq '^[1-9][0-9]{0,3}$|^5000$' || die "--page must be a number from 1 to 5000, not \"$page\""
[ -d "$dir" ] || die "target directory $dir does not exist"
[ -w "$dir" ] || die "target directory $dir is not writable"
[ -r "$token_file" ] || die "cannot read the token file $token_file"
case $(ls -ln "$token_file" | sed 's/^\(..........\).*/\1/') in
  -???------) ;;
  *) printf 'backup-pull: warning: %s can be read by others (chmod 600 it)\n' "$token_file" >&2 ;;
esac

token=
IFS= read -r token <"$token_file" || [ -n "$token" ] || die "the token file $token_file is empty"
token=${token%$'\r'}
[ ${#token} -le 512 ] && printf '%s' "$token" | grep -Eq '^[!-~]+$' || die 'the token must be 1 to 512 printable characters without spaces'

work=$(mktemp -d "$dir/.zeropunch-pull.XXXXXX") || die "cannot create a temp folder in $dir"
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
# printf is a shell builtin: the token is written to the header file without appearing in any process list.
printf 'Authorization: Bearer %s\n' "$token" >"$work/auth"
unset token

version=
schema=

# The value of one response header of the last page (empty when absent).
header() { grep -i "^$1:" "$work/head" | sed 's/^[^:]*:[[:space:]]*//; s/[[:space:]]*$//' | sed -n '$p'; }

# pull <table>: every page into $work/<table>, each line wrapped as {"t":"<table>","r":<row>}.
# Sets $rows_total.
pull() {
  table=$1
  after=
  rows_total=0
  : >"$work/$table"
  while :; do
    status=$(curl -sS --proto '=https,http' --max-time 300 --retry 2 \
      -H "@$work/auth" -D "$work/head" -o "$work/body" -w '%{http_code}' \
      "$url/api/admin/export?table=$table&limit=$page&after=$after") ||
      die "request for $table failed (curl exit $?)"
    if [ "$status" != 200 ]; then
      [ "$status" = 404 ] && die "HTTP 404 for $table: export not enabled, wrong token, or too many wrong tries from here (BACKUP_TOKEN)"
      die "HTTP $status for $table: $(sed -n 1p "$work/body" 2>/dev/null | sed 's/[^ -~]//g' | sed 's/^\(.\{200\}\).*/\1/')"
    fi
    rows=$(header X-Zeropunch-Rows)
    next=$(header X-Zeropunch-Next)
    v=$(header X-Zeropunch-Version)
    s=$(header X-Zeropunch-Schema)
    printf '%s' "$rows" | grep -Eq '^[0-9]+$' || die "no row count in the answer for $table (is $url a Zeropunch instance?)"
    printf '%s' "$v$s$next" | grep -Eq '^[A-Za-z0-9._-]*$' || die "unexpected header values in the answer for $table"
    lines=$(grep -c '' "$work/body" || true)
    [ "$lines" = "$rows" ] || die "page of $table has $lines lines, the server said $rows: incomplete answer"
    if [ -z "$version" ]; then
      version=$v
      schema=$s
    elif [ "$version" != "$v" ] || [ "$schema" != "$s" ]; then
      die "the server changed during the backup (version $version → $v, schema $schema → $s): run it again"
    fi
    sed "s/^/{\"t\":\"$table\",\"r\":/; s/\$/}/" "$work/body" >>"$work/$table"
    rows_total=$((rows_total + rows))
    [ -n "$next" ] || break
    [ "$next" != "$after" ] || die "the server sent the same cursor twice for $table"
    after=$next
  done
}

pull users
users=$rows_total
pull records
records=$rows_total

# The newest earlier backup of this pattern (names sort by time).
pattern='^zeropunch-[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{4}\.ndjson\.gz$'
previous=$(ls -1r "$dir" | grep -E "$pattern" | sed -n 1p || true)
if [ "$users" = 0 ] && [ "$allow_empty" != 1 ] && [ -n "$previous" ]; then
  if gzip -dc "$dir/$previous" 2>/dev/null | sed -n 1p | grep -Eq '"users":[1-9]'; then
    die "the instance has no accounts, but $previous has some: nothing written, nothing removed (--allow-empty if this is right)"
  fi
fi

now=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
name="zeropunch-$(date -u '+%Y-%m-%d-%H%M').ndjson.gz"
{
  printf '{"zeropunch_backup":1,"url":"%s","version":"%s","schema":"%s","time":"%s","users":%s,"records":%s}\n' \
    "$url" "$version" "$schema" "$now" "$users" "$records"
  cat "$work/users" "$work/records"
} | gzip -9 >"$work/out.gz" || die 'cannot write the backup file'
gzip -t "$work/out.gz" || die 'the written backup file does not read back'
chmod 600 "$work/out.gz"
mv -f "$work/out.gz" "$dir/$name" || die "cannot move the backup to $dir/$name"
printf 'backup-pull: %s (%s accounts, %s records, server %s, schema %s)\n' "$dir/$name" "$users" "$records" "$version" "$schema"

# Only now, and only our own files: the oldest beyond --keep.
ls -1r "$dir" | grep -E "$pattern" | sed -n "$((keep + 1)),\$p" | while IFS= read -r old; do
  rm -f "$dir/$old" && printf 'backup-pull: removed %s\n' "$dir/$old"
done
exit 0
