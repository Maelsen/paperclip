import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { companyRoutes } from "../routes/companies.js";
import { errorHandler } from "../middleware/index.js";

const newCompanyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const homeCompanyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const otherCompanyId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const activeAgentId = "11111111-1111-4111-8111-111111111111";
const terminatedAgentId = "22222222-2222-4222-8222-222222222222";
const unknownAgentId = "33333333-3333-4333-8333-333333333333";
const homeConflictAgentId = "44444444-4444-4444-8444-444444444444";

const createCompanyMock = vi.hoisted(() => vi.fn());
const ensureMembershipMock = vi.hoisted(() => vi.fn());
const setPrincipalGrantsMock = vi.hoisted(() => vi.fn());
const agentGetByIdMock = vi.hoisted(() => vi.fn());
const logActivityMock = vi.hoisted(() => vi.fn());

vi.mock("../services/index.js", () => ({
  companyService: () => ({
    list: vi.fn(),
    stats: vi.fn(),
    getById: vi.fn(),
    create: createCompanyMock,
    update: vi.fn(),
    archive: vi.fn(),
    remove: vi.fn(),
  }),
  companyPortabilityService: () => ({
    exportBundle: vi.fn(),
    previewExport: vi.fn(),
    previewImport: vi.fn(),
    importBundle: vi.fn(),
  }),
  accessService: () => ({
    canUser: vi.fn().mockResolvedValue(true),
    ensureMembership: ensureMembershipMock,
    setPrincipalGrants: setPrincipalGrantsMock,
  }),
  budgetService: () => ({
    upsertPolicy: vi.fn(),
  }),
  agentService: () => ({
    getById: agentGetByIdMock,
  }),
  feedbackService: () => ({
    listIssueVotesForUser: vi.fn(),
    listFeedbackTraces: vi.fn(),
    getFeedbackTraceById: vi.fn(),
    saveIssueVote: vi.fn(),
  }),
  logActivity: logActivityMock,
}));

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).actor = {
      type: "board",
      source: "local_implicit",
      userId: "owner-user",
      companyIds: [],
      memberships: [],
      isInstanceAdmin: true,
    };
    next();
  });
  app.use("/api/companies", companyRoutes({} as any));
  app.use(errorHandler);
  return app;
}

describe("POST /api/companies with autoGrantAgentIds", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createCompanyMock.mockResolvedValue({
      id: newCompanyId,
      name: "New Dept",
      status: "active",
      issuePrefix: "ND",
      budgetMonthlyCents: 0,
      spentMonthlyCents: 0,
    });
    agentGetByIdMock.mockImplementation(async (id: string) => {
      if (id === activeAgentId) {
        return { id: activeAgentId, companyId: homeCompanyId, status: "idle" };
      }
      if (id === terminatedAgentId) {
        return { id: terminatedAgentId, companyId: otherCompanyId, status: "terminated" };
      }
      if (id === homeConflictAgentId) {
        return { id: homeConflictAgentId, companyId: newCompanyId, status: "idle" };
      }
      return null;
    });
    ensureMembershipMock.mockImplementation(async (companyId, principalType, principalId, role) => ({
      id: "membership-id",
      companyId,
      principalType,
      principalId,
      status: "active",
      membershipRole: role,
      createdAt: new Date("2026-04-19T00:00:00.000Z"),
      updatedAt: new Date("2026-04-19T00:00:00.000Z"),
    }));
    setPrincipalGrantsMock.mockResolvedValue(undefined);
  });

  it("grants cross-company membership for each valid agent id", async () => {
    const app = createApp();
    const res = await request(app)
      .post("/api/companies")
      .send({ name: "New Dept", autoGrantAgentIds: [activeAgentId] });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      id: newCompanyId,
      autoGrant: {
        granted: [{ agentId: activeAgentId, homeCompanyId }],
        skipped: [],
      },
    });
    expect(ensureMembershipMock).toHaveBeenCalledWith(
      newCompanyId,
      "agent",
      activeAgentId,
      "member",
      "active",
    );
    expect(setPrincipalGrantsMock).toHaveBeenCalledWith(
      newCompanyId,
      "agent",
      activeAgentId,
      [{ permissionKey: "tasks:assign", scope: null }],
      "owner-user",
    );
    expect(logActivityMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "agent_membership.granted",
        entityId: activeAgentId,
        details: expect.objectContaining({
          membershipRole: "member",
          homeCompanyId,
          reason: "company_create_auto_grant",
        }),
      }),
    );
  });

  it("skips agents that do not exist, are terminated, or whose home is the new company", async () => {
    const app = createApp();
    const res = await request(app)
      .post("/api/companies")
      .send({
        name: "New Dept",
        autoGrantAgentIds: [unknownAgentId, terminatedAgentId, homeConflictAgentId, activeAgentId],
      });

    expect(res.status).toBe(201);
    expect(res.body.autoGrant.granted).toEqual([
      { agentId: activeAgentId, homeCompanyId },
    ]);
    expect(res.body.autoGrant.skipped).toEqual(
      expect.arrayContaining([
        { agentId: unknownAgentId, reason: "not_found" },
        { agentId: terminatedAgentId, reason: "terminated" },
        { agentId: homeConflictAgentId, reason: "home_company_conflict" },
      ]),
    );
    expect(ensureMembershipMock).toHaveBeenCalledTimes(2);
    // first call = owner membership for the creator, second = the valid agent grant
    expect(ensureMembershipMock.mock.calls[1]).toEqual([
      newCompanyId,
      "agent",
      activeAgentId,
      "member",
      "active",
    ]);
  });

  it("omits autoGrant from response when no ids were provided", async () => {
    const app = createApp();
    const res = await request(app).post("/api/companies").send({ name: "New Dept" });

    expect(res.status).toBe(201);
    expect(res.body.autoGrant).toBeUndefined();
  });

  it("rejects non-uuid agent ids at the validator layer", async () => {
    const app = createApp();
    const res = await request(app)
      .post("/api/companies")
      .send({ name: "New Dept", autoGrantAgentIds: ["not-a-uuid"] });

    expect(res.status).toBe(400);
    expect(createCompanyMock).not.toHaveBeenCalled();
  });
});
