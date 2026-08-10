# 0001. SQLite as the local store

The CLI mirrors all SIREN metadata into a local **SQLite** database (via better-sqlite3), stored as a single file in the user data directory.

Chosen over a JSON dump (no indexed search, fragile concurrent writes) and a client-server database (unjustifiable operational weight for a single-user CLI). SQLite also ships FTS5, which the search command builds on.

The cost of reversal is real — the storage layer, schema migrations, and search all assume SQLite — so this is recorded rather than left implicit.
