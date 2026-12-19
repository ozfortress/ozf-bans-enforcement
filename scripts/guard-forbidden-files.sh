#!/bin/sh
# Rejects forbidden files that bypass .gitignore via `git add -f`.
# Keep the allowlist in sync with .gitignore's explicit negation.
set -eu

allowlist="web/tests/fixtures/legacy-sample.sql"
failed=0

staged=$(git diff --cached --name-only --diff-filter=ACMR)
[ -n "$staged" ] || exit 0

for file in $staged; do
	reason=""
	case "$file" in
		"$allowlist") continue ;;
		web/drizzle/*.sql) continue ;;
		dump.sql|*/dump.sql|*.sql) reason="SQL dump or database file" ;;
		.omo/*|*/.omo/*) reason="planning/agent state" ;;
		*.env|*/.*.env|.env|*/.env|.env.*|*/.env.*)
			case "$file" in
				.env.example|*/.env.example) ;;
				*) reason="environment file" ;;
			esac
			;;
		uploads/*|*/uploads/*|data/uploads/*|*/data/uploads/*) reason="upload/runtime data" ;;
		sourcebans-pp/*) reason="legacy Sourcebans++ source" ;;
		test-results/*|*/test-results/*|playwright-report/*|*/playwright-report/*|coverage/*|*/coverage/*|.svelte-kit/*|*/.svelte-kit/*|node_modules/*|*/node_modules/*)
			reason="build or test artifact"
			;;
	esac

	if [ -n "$reason" ]; then
		printf 'ERROR: refusing to stage forbidden file: %s (%s)\n' "$file" "$reason" >&2
		failed=1
	fi
done

if [ "$failed" -ne 0 ]; then
	printf 'Remove the file from the index (git rm --cached <path>) before committing.\n' >&2
	exit 1
fi
