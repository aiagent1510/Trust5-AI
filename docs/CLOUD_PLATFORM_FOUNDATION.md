# Trust5 Cloud platform foundation

This source-only increment adds a Supabase/Postgres data and authorization foundation in `supabase/migrations/202612140001_trust5_cloud_core.sql`:

- customer profile and free/premium entitlement records, created on Supabase Auth signup;
- owned workspaces and membership roles;
- idempotent persistent tasks with modes, progress, checkpoints, bounded automatic attempts, and explicit owner controls;
- token usage events and a service-role-only allowance meter;
- service-role-only task claiming, checkpoint, completion, failure, and entitlement update RPCs;
- RLS-enabled tables with client writes restricted to narrow authenticated RPCs.

The migration seeds configurable example limits (100,000 tokens/month for free and 2,000,000 for premium). These are implementation defaults, **not approved commercial terms**; adjust them before customer launch. Premium status can only be assigned through the service-role RPC. Payment webhook signature verification and subscription-provider integration must run in a trusted server/Edge Function and are not implemented here.

## Explicitly not implemented or deployed

- No cloud worker/Edge Function or model provider integration is included; no generation is run by this schema alone.
- BYOK API keys are deliberately not stored in Postgres. A trusted credential-ingestion and provider-secret retrieval path (preferably Vault/KMS-backed) must be implemented before cloud BYOK can execute tasks.
- The SQL foundation now provides service-only usage reservation/release/finalization RPCs. A production worker must reserve an estimate before each provider call, release failed calls, and finalize using measured tokens. If actual usage exceeds the estimate despite bounded output, actual usage is still recorded and the overrun is surfaced; the worker should reserve a conservative input-plus-output cap.
- There is no Supabase project URL/key, payment provider, webhook secret, or deployment authorization in this repository session. Do not deploy this migration as-is for production.
- SQL syntax was parsed locally with PostgreSQL's parser package; no live Supabase/Postgres migration, RLS integration, auth-trigger, RPC, concurrency, billing, or Windows test has been run.

The migration is an initial implementation increment, not a claim that the Cloud customer product is complete or production-ready.
