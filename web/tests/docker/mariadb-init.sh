#!/bin/sh
set -eu

# Runs once on first MariaDB container start (official image init hook).
# MARIADB_DATABASE/MARIADB_USER already created sourcebans_legacy; add the
# clean-schema app test database and grant the test user access to both.
# Keep this heredoc free of backticks: unquoted heredocs expand shell vars.
mariadb -uroot -p"${MARIADB_ROOT_PASSWORD}" <<SQL
CREATE DATABASE IF NOT EXISTS ozf_bans_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
GRANT ALL PRIVILEGES ON ozf_bans_test.* TO '${MARIADB_USER}'@'%';
GRANT ALL PRIVILEGES ON sourcebans_legacy.* TO '${MARIADB_USER}'@'%';
FLUSH PRIVILEGES;
SQL
