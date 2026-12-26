psql -v ON_ERROR_STOP=1 -c "CREATE DATABASE t1" -c "select current_user, rolsuper from pg_roles where rolname = current_user"
psql -d t1 -v ON_ERROR_STOP=1 -c "CREATE EXTENSION btree_gist"
git rev-parse origin/master
