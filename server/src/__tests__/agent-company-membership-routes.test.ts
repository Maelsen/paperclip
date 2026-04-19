import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { accessRoutes } from "../routes/access.js";
import { errorHandler } from "../middleware/index.js";

const agentId = "11111111-1111-4111-8111-111111111111";
const homeCompanyId = "22222222-2222-4222-8222-222222222222";
const targetCompanyId = "33333333-3333-4333-8333-333333333333";
const membershipId = "44444444-4444-4444-8444-444444444444";

const ensureMembershipMock = vi.hoisted(() => vi.fn());
const setPrincipalGrantsMock = vi.hoisted(() => vi.fn());
const canUserMock = vi.hoisted(() => vi.fn());
const hasPermissionMock = vi.hoisted(() => vi.fn());
const isInstanceAdminMock = vi.hoisted(() => vi.fn());
const getByIdMock = vi.hoisted(() => vi.fn());
const logActivityMock = vi.hoisted(() => vi.fn());

vi.mock("../services/index.js", () => ({
  accessService: () => ({
    isInstanceAdmin: isInstanceAdminMock,
    canUser: canUserMock,
    hasPermission: hasPermissionMock,
    ensureMembership: ensureMembershipMock,
    setPrincipalGrants: setPrincipalGrantsMock,
    getMembership: vi.fn(),
    listPrincipalGrants: vi.fn(),
    setPrincipalPermission: vi.fn(),
    listMembers: vi.fn(),
    listActiveUserMemberships: vi.fn(),
    copyActiveUserMemberships: vi.fn(),
    setMemberPermissions: vi.fn(),
    updateMemberAndPermissions: vi.fn(),
    promoteInstanceAdmin: vi.fn(),
    demoteInstanceAdmin: vi.fn(),
    listUserCompanyAccess: vi.fn(),
    setUserCompanyAccess: vi.fn(),
    updateMember: vi.fn(),
    getMemberById: vi.fn(),
  }),
  agentService: () => ({
    getById: getByIdMock,
  }),
  boardAuthService: () => ({
    createChallenge: vi.fn(),
    resolveBoardAccess: vi.fn(),
    assertCurrentBoardKey: vi.fn(),
    revokeBoardApiKey: vi.fn(),
    findBoardApiKeyByToken: vi.fn(),
    touchBoardApiKey: vi.fn(),
  }),
  deduplicateAgentName: vi.fn(),
  logActivity: logActivityMock,
  notifyHireApproved: vi.fn(),
}));

type MembershipRow = {
  id: string;
  companyId: string;
  principalType: string;
  principalId: string;
  status: string;
  membershipRole: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function createDbStub(options: { existingMembership?: MembershipRow | null } = {}) {
  const selectCalls: Array<"membership-lookup" | "fallback"> = [];
  const updateCalls: MembershipRow[] = [];
  let selectResult: MembershipRow[] = [];

  const db = {
    select() {
      return {
        from() {
          return {
            where() {
              if (options.existingMembership !== undefined && selectCalls.length === 0) {
                selectCalls.push("membership-lookup");
                return Promise.resolve(
                  options.existingMembership ? [options.existingMembership] : [],
                );
              }
              selectCalls.push("fallback");
              return Promise.resolve(selectResult);
            },
          };
        },
      };
    },
    update() {
      return {
        set(patch: Partial<MembershipRow>) {
          return {
            where() {
              return {
                returning() {
                  if (options.existingMembership) {
                    const next = {
                      ...options.existingMembership,
                      ...patch,
                      updatedAt: new Date(),
                    } as MembershipRow;
                    updateCalls.push(next);
                    return Promise.resolve([next]);
                  }
                  return Promise.resolve([]);
                },
              };
            },
          };
        },
      };
    },
  };

  return { db, selectCalls, updateCalls };
}

type ActorOverride = Partial<Express.Request["actor"]> & {
  type?: "board" | "agent" | "none";
};

function createApp(db: Record<string, unknown>, actorOverride: ActorOverride = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).actor = {
      type: "board",
      source: "session",
      userId: "user-owner",
      companyIds: [targetCompanyId],
      memberships: [
        {
          companyId: targetCompanyId,
          membershipRole: "owner",
          status: "active",
        },
      ],
      isInstanceAdmin: false,
      ...actorOverride,
    };
    next();
  });
  app.use(
    "/api",
    accessRoutes(db as any, {
      deploymentMode: "authenticated",
      deploymentExposure: "private",
      bindHost: "127.0.0.1",
      allowedHostnames: [],
    }),
  );
  app.use(errorHandler);
  return app;
}

describe("POST /api/companies/:companyId/agents/:agentId/memberships", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canUserMock.mockResolvedValue(true);
    hasPermissionMock.mockResolvedValue(false);
    isInstanceAdminMock.mockResolvedValue(false);
    getByIdMock.mockResolvedValue({
      id: agentId,
      companyId: homeCompanyId,
      status: "idle",
    });
    ensureMembershipMock.mockResolvedValue({
      id: membershipId,
      companyId: targetCompanyId,
      principalType: "agent",
      principalId: agentId,
      status: "active",
      membershipRole: "member",
      createdAt: new Date("2026-04-19T00:00:00.000Z"),
      updatedAt: new Date("2026-04-19T00:00:00.000Z"),
    });
    setPrincipalGrantsMock.mockResolvedValue(undefined);
  });

  it("grants an agent cross-company membership with tasks:assign when role is member", async () => {
    const { db } = createDbStub();
    const app = createApp(db);

    const res = await request(app)
      .post(`/api/companies/${targetCompanyId}/agents/${agentId}/memberships`)
      .send({ membershipRole: "member" });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      id: membershipId,
      companyId: targetCompanyId,
      agentId,
      membershipRole: "member",
      status: "active",
    });
    expect(ensureMembershipMock).toHaveBeenCalledWith(
      targetCompanyId,
      "agent",
      agentId,
      "member",
      "active",
    );
    expect(setPrincipalGrantsMock).toHaveBeenCalledWith(
      targetCompanyId,
      "agent",
      agentId,
      [{ permissionKey: "tasks:assign", scope: null }],
      "user-owner",
    );
    expect(logActivityMock).toHaveBeenCalled();
  });

  it("grants a reader without writing tasks:assign", async () => {
    const { db } = createDbStub();
    ensureMembershipMock.mockResolvedValueOnce({
      id: membershipId,
      companyId: targetCompanyId,
      principalType: "agent",
      principalId: agentId,
      status: "active",
      membershipRole: "reader",
      createdAt: new Date("2026-04-19T00:00:00.000Z"),
      updatedAt: new Date("2026-04-19T00:00:00.000Z"),
    });
    const app = createApp(db);

    const res = await request(app)
      .post(`/api/companies/${targetCompanyId}/agents/${agentId}/memberships`)
      .send({ membershipRole: "reader" });

    expect(res.status).toBe(201);
    expect(res.body.membershipRole).toBe("reader");
    expect(ensureMembershipMock).toHaveBeenCalledWith(
      targetCompanyId,
      "agent",
      agentId,
      "reader",
      "active",
    );
    expect(setPrincipalGrantsMock).toHaveBeenCalledWith(
      targetCompanyId,
      "agent",
      agentId,
      [],
      "user-owner",
    );
  });

  it("defaults to member role when body is empty", async () => {
    const { db } = createDbStub();
    const app = createApp(db);

    const res = await request(app)
      .post(`/api/companies/${targetCompanyId}/agents/${agentId}/memberships`)
      .send({});

    expect(res.status).toBe(201);
    expect(ensureMembershipMock).toHaveBeenCalledWith(
      targetCompanyId,
      "agent",
      agentId,
      "member",
      "active",
    );
  });

  it("rejects requests from users without users:manage_permissions", async () => {
    canUserMock.mockResolvedValue(false);
    const { db } = createDbStub();
    const app = createApp(db);

    const res = await request(app)
      .post(`/api/companies/${targetCompanyId}/agents/${agentId}/memberships`)
      .send({ membershipRole: "member" });

    expect(res.status).toBe(403);
    expect(ensureMembershipMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the agent does not exist", async () => {
    getByIdMock.mockResolvedValue(null);
    const { db } = createDbStub();
    const app = createApp(db);

    const res = await request(app)
      .post(`/api/companies/${targetCompanyId}/agents/${agentId}/memberships`)
      .send({ membershipRole: "member" });

    expect(res.status).toBe(404);
    expect(ensureMembershipMock).not.toHaveBeenCalled();
  });

  it("rejects creating a membership in the agent's home company", async () => {
    getByIdMock.mockResolvedValue({
      id: agentId,
      companyId: targetCompanyId,
      status: "idle",
    });
    const { db } = createDbStub();
    const app = createApp(db);

    const res = await request(app)
      .post(`/api/companies/${targetCompanyId}/agents/${agentId}/memberships`)
      .send({ membershipRole: "member" });

    expect(res.status).toBe(409);
    expect(res.body.error).toContain("already lives");
    expect(ensureMembershipMock).not.toHaveBeenCalled();
  });

  it("rejects when agent is terminated", async () => {
    getByIdMock.mockResolvedValue({
      id: agentId,
      companyId: homeCompanyId,
      status: "terminated",
    });
    const { db } = createDbStub();
    const app = createApp(db);

    const res = await request(app)
      .post(`/api/companies/${targetCompanyId}/agents/${agentId}/memberships`)
      .send({ membershipRole: "member" });

    expect(res.status).toBe(409);
    expect(ensureMembershipMock).not.toHaveBeenCalled();
  });

  it("rejects invalid membership roles", async () => {
    const { db } = createDbStub();
    const app = createApp(db);

    const res = await request(app)
      .post(`/api/companies/${targetCompanyId}/agents/${agentId}/memberships`)
      .send({ membershipRole: "owner" });

    expect(res.status).toBe(400);
    expect(ensureMembershipMock).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/companies/:companyId/agents/:agentId/memberships", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canUserMock.mockResolvedValue(true);
    hasPermissionMock.mockResolvedValue(false);
    isInstanceAdminMock.mockResolvedValue(false);
    getByIdMock.mockResolvedValue({
      id: agentId,
      companyId: homeCompanyId,
      status: "idle",
    });
    setPrincipalGrantsMock.mockResolvedValue(undefined);
  });

  it("revokes an existing cross-company agent membership and clears grants", async () => {
    const existing: MembershipRow = {
      id: membershipId,
      companyId: targetCompanyId,
      principalType: "agent",
      principalId: agentId,
      status: "active",
      membershipRole: "member",
      createdAt: new Date("2026-04-19T00:00:00.000Z"),
      updatedAt: new Date("2026-04-19T00:00:00.000Z"),
    };
    const { db, updateCalls } = createDbStub({ existingMembership: existing });
    const app = createApp(db);

    const res = await request(app).delete(
      `/api/companies/${targetCompanyId}/agents/${agentId}/memberships`,
    );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      companyId: targetCompanyId,
      agentId,
      status: "revoked",
    });
    expect(updateCalls[0].status).toBe("revoked");
    expect(setPrincipalGrantsMock).toHaveBeenCalledWith(
      targetCompanyId,
      "agent",
      agentId,
      [],
      "user-owner",
    );
  });

  it("returns 404 when no membership exists", async () => {
    const { db } = createDbStub({ existingMembership: null });
    const app = createApp(db);

    const res = await request(app).delete(
      `/api/companies/${targetCompanyId}/agents/${agentId}/memberships`,
    );

    expect(res.status).toBe(404);
    expect(setPrincipalGrantsMock).not.toHaveBeenCalled();
  });

  it("refuses to revoke the home-company membership", async () => {
    getByIdMock.mockResolvedValue({
      id: agentId,
      companyId: targetCompanyId,
      status: "idle",
    });
    const { db } = createDbStub();
    const app = createApp(db);

    const res = await request(app).delete(
      `/api/companies/${targetCompanyId}/agents/${agentId}/memberships`,
    );

    expect(res.status).toBe(409);
    expect(res.body.error).toContain("home");
    expect(setPrincipalGrantsMock).not.toHaveBeenCalled();
  });
});
