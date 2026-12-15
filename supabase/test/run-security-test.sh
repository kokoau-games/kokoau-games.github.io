#!/usr/bin/env bash
# Starts a throwaway Postgres + PostgREST (the API layer Supabase exposes) in Docker, applies the
# migrations and runs test/team/backend.security.test.ts against it. Everything is removed afterwards.
#
#   bash supabase/test/run-security-test.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

NET=kokoau-sec-net
DB=kokoau-sec-db
API=kokoau-sec-api
PORT=${KOKOAU_SECURITY_PORT:-54399}
SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")

cleanup() {
	docker rm -f "$API" "$DB" >/dev/null 2>&1 || true
	docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

docker network create "$NET" >/dev/null
docker run -d --name "$DB" --network "$NET" -e POSTGRES_PASSWORD=postgres postgres:17-alpine >/dev/null

echo "Waiting for Postgres..."
for _ in $(seq 1 60); do
	docker exec "$DB" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break
	sleep 1
done
sleep 1

docker exec -i "$DB" psql -v ON_ERROR_STOP=1 -q -U postgres < supabase/test/supabase-stub.sql
# KOKOAU_MIGRATIONS swaps in other files (for example deliberately broken copies, to prove the tests catch them)
for f in ${KOKOAU_MIGRATIONS:-supabase/migrations/*.sql}; do
	docker exec -i "$DB" psql -v ON_ERROR_STOP=1 -q -U postgres < "$f"
	echo "Applied $f"
done

docker run -d --name "$API" --network "$NET" -p "127.0.0.1:$PORT:3000" \
	-e PGRST_DB_URI="postgres://authenticator:authenticator@$DB:5432/postgres" \
	-e PGRST_DB_SCHEMAS=public,storage \
	-e PGRST_DB_ANON_ROLE=anon \
	-e PGRST_JWT_SECRET="$SECRET" \
	postgrest/postgrest:latest >/dev/null

echo "Waiting for PostgREST..."
for _ in $(seq 1 60); do
	curl -fs "http://127.0.0.1:$PORT/" >/dev/null 2>&1 && break
	sleep 1
done

KOKOAU_SECURITY_API="http://127.0.0.1:$PORT" \
KOKOAU_SECURITY_JWT_SECRET="$SECRET" \
KOKOAU_SECURITY_DB_CONTAINER="$DB" \
	npx vitest run test/team/backend.security.test.ts
