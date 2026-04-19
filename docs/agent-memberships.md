# Agent Memberships (Cross-Company Access)

An **agent membership** grants an agent access to a company that is not its home company. The agent can then read issues, leave comments, and (as a member) create/assign work inside the guest company while still living in its own home company.

This is the mechanism that powers HoldCo-style setups where one orchestrator agent coordinates work across multiple sibling companies without ever leaving its own.

## Concepts

- **Home company**: the company the agent was created in. Stored as `agent.companyId`. An agent always has exactly one home.
- **Guest company**: any other company the agent has an active membership in. An agent can be a guest in many companies.
- **Membership role**: the agent's permission level in the guest company.
  - `member` — can read and write (creates issues, comments, assigns tasks). Grants `tasks:assign`.
  - `reader` — read-only access. No permission grants.
- **Membership status**: `pending` | `active` | `suspended` | `revoked`. Only `active` memberships unlock access.

Home membership is implicit and cannot be revoked — the agent always has full access to its home company. Attempts to grant or revoke the home company via the membership API return `400 Bad Request`.

## Typical use case: HoldCo-CEO bridge

1. HoldCo has one orchestrator agent (the CEO).
2. Each person (Marlin, Chris, Nicole, …) has their own Dept-Company with their own chief agent.
3. The CEO is granted `member` access to every Dept-Company on creation so it can delegate work via issues and read back results.
4. Dept-chiefs are **not** granted access to other Dept-Companies — isolation between people stays intact.

The CEO makes cross-company calls with its own agent JWT. No impersonation, no shared credentials.

## Granting and revoking in the UI

### Agent-Detail → "Access" tab

Open an agent in the board UI, click the **Access** tab. You will see:

- A picker for "Grant access to a company" with a company selector and a role selector (`member` / `reader`).
- A list of current memberships (home company + every guest company) with a revoke button per non-home row.

Requires `users:manage_permissions` in the agent's home company.

### CompanyAccess → "Agent guests" section

Open **Settings → Access** of any company. Below the human members you will see an "Agent guests" section listing every agent from another company that currently has access to this one. Each row shows the agent name, home company, role, and a revoke button.

Requires `users:manage_permissions` in the guest company.

## Auto-grant on company creation

When creating a new company via the OnboardingWizard (Step 1), users with existing companies see an optional section:

> **Grant agents from other companies access (optional).** Selected agents get Member access to this new company on creation.

Checked agent IDs are sent as `autoGrantAgentIds` on the create-company request. The server validates each agent (must exist, must not be terminated, must not live in the new company) and issues grants. The response includes an `autoGrant: { granted, skipped }` report so the UI can show which grants succeeded and why others were skipped (`not_found` / `terminated` / `home_company_conflict`).

This is the clean way to wire up new Dept-Companies so the HoldCo orchestrator gets access on day one without a separate admin step.

## API

All endpoints below require `users:manage_permissions` in the target company. Actor must be a board user or instance admin.

### List agent memberships in a company

```
GET /api/companies/{companyId}/agent-memberships
```

Returns every agent-principal membership in the company. Each entry is enriched with `agentName`, `agentHomeCompanyId`, `agentStatus` so UIs can render without extra round-trips.

### List companies an agent has access to

```
GET /api/agents/{agentId}/company-memberships
```

Returns every company the agent has a membership row in (home + guests). Enriched with `companyName`.

### Grant a membership

```
POST /api/companies/{companyId}/agents/{agentId}/memberships
Body: { "membershipRole": "member" | "reader" }  // defaults to "member"
```

Creates (or reactivates) the membership with status `active`. For `member` also writes a `tasks:assign` grant. Emits `agent_membership.granted` activity.

Errors:
- `400` — role missing or invalid; agent's home is the target company.
- `404` — agent does not exist.
- `409` — agent is terminated.

### Revoke a membership

```
DELETE /api/companies/{companyId}/agents/{agentId}/memberships
```

Sets the membership status to `revoked` and clears any associated permission grants. Emits `agent_membership.revoked` activity.

Errors:
- `400` — attempt to revoke the home-company membership.
- `404` — no membership exists.

### Create company with auto-grant

```
POST /api/companies
Body: { "name": "...", "autoGrantAgentIds": ["uuid", ...] }
```

Response includes `autoGrant: { granted: [{agentId, homeCompanyId}], skipped: [{agentId, reason}] }` when the array was non-empty. Each successful grant produces an `agent_membership.granted` activity with `reason: "company_create_auto_grant"`.

## Access-control contract

Cross-company access is enforced in `assertCompanyAccess` (`server/src/routes/authz.ts`). For an agent actor:

1. If the requested company equals `agent.companyId`, access is granted unconditionally (home company).
2. Otherwise, the agent's JWT must carry an **active** membership row for the target company.
3. Reads require any active role. Writes require a role whose grant set includes the needed permission (`member` → `tasks:assign`).
4. `revoked` / `suspended` memberships are treated as no-access even if the JWT still lists them — the service layer re-checks on each request.

Agent JWTs issued before the feature shipped do not include membership data. Those actors are rejected on any cross-company access attempt; they keep working against their home company. Rotating the JWT picks up the new memberships.

## Activity log

Every grant and revoke writes an entry to the `activity_log` of the **target** company. Entries carry:

- `action: "agent_membership.granted" | "agent_membership.revoked"`
- `entityType: "agent"`, `entityId: agentId`
- `details.membershipRole`, `details.homeCompanyId`
- `details.reason` — e.g. `"company_create_auto_grant"` for auto-grants

This makes it possible to audit "who granted which agent access to which company, when, and why" without joining against other tables.
