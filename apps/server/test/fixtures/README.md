# Budget ledger fixtures

`df089a0-budget-ledger.sqlite` was emitted by running the exact `df089a0` `apps/server/src/{server,database,errors}.ts` blobs against the repository's pinned engine/contracts packages, then exercising the real HTTP permit, settlement, and cumulative-usage routes. It preserves the original writer's hashes, cached responses, flat December rates, and already-migrated cumulative baseline bytes.
