const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const migration = fs.readFileSync(path.join(__dirname, "../migrations/202612140001_trust5_cloud_core.sql"), "utf8");

test("Cloud customer, workspace, task, entitlement and usage records are RLS-enabled", () => {
    for (const table of ["trust5_customer_profiles", "trust5_entitlements", "trust5_workspaces", "trust5_workspace_members", "trust5_agent_tasks", "trust5_usage_events", "trust5_usage_reservations", "trust5_plan_catalog"]) {
        assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`, "i"), table);
    }
    assert.match(migration, /create policy "read own entitlement"[\s\S]*?user_id = auth\.uid\(\)/i);
    assert.match(migration, /create policy "read own usage"[\s\S]*?user_id = auth\.uid\(\)/i);
});

test("client task creation is idempotent and task state mutation is owner-scoped", () => {
    assert.match(migration, /unique \(owner_id, idempotency_key\)/i);
    assert.match(migration, /trust5_create_task[\s\S]*?on conflict \(owner_id, idempotency_key\)/i);
    assert.match(migration, /trust5_control_task[\s\S]*?where id = p_task_id and owner_id = auth\.uid\(\)/i);
    assert.match(migration, /trust5_save_checkpoint[\s\S]*?status='running'/i);
});

test("usage, worker execution and entitlement changes are reserved for service-role RPCs", () => {
    for (const fn of ["trust5_claim_task", "trust5_finish_task", "trust5_fail_task", "trust5_set_entitlement", "trust5_save_checkpoint", "trust5_reserve_usage", "trust5_release_usage", "trust5_record_usage"]) {
        const start = migration.indexOf(`create or replace function public.${fn}(`);
        assert.notEqual(start, -1, `function definition found: ${fn}`);
        const bodyStart = migration.indexOf("as $$", start) + 5;
        const bodyEnd = migration.indexOf("$$;", bodyStart);
        assert.ok(bodyStart >= 5 && bodyEnd > bodyStart, `function body parsed: ${fn}`);
        assert.match(migration.slice(bodyStart, bodyEnd), /service_role_required/, `service role enforced: ${fn}`);
        assert.ok(migration.includes(`grant execute on function public.${fn}(`), `service role grant: ${fn}`);
        assert.ok(migration.includes(`revoke all on function public.${fn}(`), `public execution revoked: ${fn}`);
    }
});

test("usage is reserved before provider calls, finalized idempotently, and releases on failure", () => {
    assert.match(migration, /trust5_reserve_usage[\s\S]*?tokens_used\+reserved_tokens\+p_estimated_tokens<=v_limit/i);
    assert.match(migration, /trust5_release_usage[\s\S]*?status='released'/i);
    assert.match(migration, /trust5_record_usage[\s\S]*?reservation_required[\s\S]*?recorded_allowance_overrun/i);
    assert.match(migration, /unique \(user_id, idempotency_key\)[\s\S]*?trust5_usage_reservations/i);
});

test("BYOK secrets are not represented in customer/task tables or the migration", () => {
    assert.doesNotMatch(migration, /api_key\s+text|provider_secret\s+text|secret_value\s+text/i);
    assert.match(migration, /No provider secrets are stored here/i);
});
