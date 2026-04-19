import { describe, expect, it } from "vitest";
import { assertBoardOrgAccess, assertCompanyAccess, hasBoardOrgAccess } from "../routes/authz.js";

function makeReq(input: {
  method?: string;
  actor: Express.Request["actor"];
}) {
  return {
    method: input.method ?? "GET",
    actor: input.actor,
  } as Express.Request;
}

describe("assertCompanyAccess", () => {
  it("allows viewer memberships to read", () => {
    const req = makeReq({
      method: "GET",
      actor: {
        type: "board",
        userId: "user-1",
        source: "session",
        companyIds: ["company-1"],
        memberships: [
          { companyId: "company-1", membershipRole: "viewer", status: "active" },
        ],
      },
    });

    expect(() => assertCompanyAccess(req, "company-1")).not.toThrow();
  });

  it("rejects viewer memberships for writes", () => {
    const req = makeReq({
      method: "PATCH",
      actor: {
        type: "board",
        userId: "user-1",
        source: "session",
        companyIds: ["company-1"],
        memberships: [
          { companyId: "company-1", membershipRole: "viewer", status: "active" },
        ],
      },
    });

    expect(() => assertCompanyAccess(req, "company-1")).toThrow("Viewer access is read-only");
  });

  it("rejects writes when membership details are present but omit the target company", () => {
    const req = makeReq({
      method: "POST",
      actor: {
        type: "board",
        userId: "user-1",
        source: "session",
        companyIds: ["company-1"],
        memberships: [],
      },
    });

    expect(() => assertCompanyAccess(req, "company-1")).toThrow("User does not have active company access");
  });

  it("allows legacy board actors that only provide company ids", () => {
    const req = makeReq({
      method: "POST",
      actor: {
        type: "board",
        userId: "user-1",
        source: "session",
        companyIds: ["company-1"],
      },
    });

    expect(() => assertCompanyAccess(req, "company-1")).not.toThrow();
  });

  it("rejects signed-in instance admins without explicit company access", () => {
    const req = makeReq({
      method: "GET",
      actor: {
        type: "board",
        userId: "admin-1",
        source: "session",
        isInstanceAdmin: true,
        companyIds: [],
        memberships: [],
      },
    });

    expect(() => assertCompanyAccess(req, "company-1")).toThrow("User does not have access to this company");
  });

  it("allows local trusted board access without explicit membership", () => {
    const req = makeReq({
      method: "GET",
      actor: {
        type: "board",
        userId: "local-board",
        source: "local_implicit",
        isInstanceAdmin: true,
      },
    });

    expect(() => assertCompanyAccess(req, "company-1")).not.toThrow();
  });

  it("allows agent actors to access their home company without membership rows", () => {
    const req = makeReq({
      method: "POST",
      actor: {
        type: "agent",
        agentId: "agent-1",
        companyId: "company-home",
        source: "agent_jwt",
      },
    });

    expect(() => assertCompanyAccess(req, "company-home")).not.toThrow();
  });

  it("allows agent actors with active cross-company membership to read", () => {
    const req = makeReq({
      method: "GET",
      actor: {
        type: "agent",
        agentId: "agent-1",
        companyId: "company-home",
        source: "agent_jwt",
        companyIds: ["company-home", "company-other"],
        memberships: [
          { companyId: "company-other", membershipRole: "member", status: "active" },
        ],
      },
    });

    expect(() => assertCompanyAccess(req, "company-other")).not.toThrow();
  });

  it("allows agent actors with active cross-company membership to write as member", () => {
    const req = makeReq({
      method: "POST",
      actor: {
        type: "agent",
        agentId: "agent-1",
        companyId: "company-home",
        source: "agent_jwt",
        companyIds: ["company-home", "company-other"],
        memberships: [
          { companyId: "company-other", membershipRole: "member", status: "active" },
        ],
      },
    });

    expect(() => assertCompanyAccess(req, "company-other")).not.toThrow();
  });

  it("rejects agent reader memberships for writes", () => {
    const req = makeReq({
      method: "POST",
      actor: {
        type: "agent",
        agentId: "agent-1",
        companyId: "company-home",
        source: "agent_jwt",
        companyIds: ["company-home", "company-other"],
        memberships: [
          { companyId: "company-other", membershipRole: "reader", status: "active" },
        ],
      },
    });

    expect(() => assertCompanyAccess(req, "company-other")).toThrow("Reader access is read-only");
  });

  it("allows agent reader memberships to read", () => {
    const req = makeReq({
      method: "GET",
      actor: {
        type: "agent",
        agentId: "agent-1",
        companyId: "company-home",
        source: "agent_jwt",
        companyIds: ["company-home", "company-other"],
        memberships: [
          { companyId: "company-other", membershipRole: "reader", status: "active" },
        ],
      },
    });

    expect(() => assertCompanyAccess(req, "company-other")).not.toThrow();
  });

  it("rejects agent actors without membership in the target company", () => {
    const req = makeReq({
      method: "GET",
      actor: {
        type: "agent",
        agentId: "agent-1",
        companyId: "company-home",
        source: "agent_jwt",
        companyIds: ["company-home"],
        memberships: [],
      },
    });

    expect(() => assertCompanyAccess(req, "company-other")).toThrow(
      "Agent key cannot access another company",
    );
  });

  it("rejects agent actors whose membership is revoked", () => {
    const req = makeReq({
      method: "GET",
      actor: {
        type: "agent",
        agentId: "agent-1",
        companyId: "company-home",
        source: "agent_jwt",
        companyIds: ["company-home"],
        memberships: [
          { companyId: "company-other", membershipRole: "member", status: "revoked" },
        ],
      },
    });

    expect(() => assertCompanyAccess(req, "company-other")).toThrow(
      "Agent key cannot access another company",
    );
  });

  it("rejects legacy agent actors without membership data when accessing another company", () => {
    const req = makeReq({
      method: "GET",
      actor: {
        type: "agent",
        agentId: "agent-1",
        companyId: "company-home",
        source: "agent_jwt",
      },
    });

    expect(() => assertCompanyAccess(req, "company-other")).toThrow(
      "Agent key cannot access another company",
    );
  });
});

describe("assertBoardOrgAccess", () => {
  it("allows signed-in board users with active company access", () => {
    const req = makeReq({
      actor: {
        type: "board",
        userId: "user-1",
        source: "session",
        companyIds: ["company-1"],
        memberships: [{ companyId: "company-1", membershipRole: "operator", status: "active" }],
        isInstanceAdmin: false,
      },
    });

    expect(hasBoardOrgAccess(req)).toBe(true);
    expect(() => assertBoardOrgAccess(req)).not.toThrow();
  });

  it("allows instance admins without company memberships", () => {
    const req = makeReq({
      actor: {
        type: "board",
        userId: "admin-1",
        source: "session",
        companyIds: [],
        memberships: [],
        isInstanceAdmin: true,
      },
    });

    expect(hasBoardOrgAccess(req)).toBe(true);
    expect(() => assertBoardOrgAccess(req)).not.toThrow();
  });

  it("rejects signed-in users without company access or instance admin rights", () => {
    const req = makeReq({
      actor: {
        type: "board",
        userId: "outsider-1",
        source: "session",
        companyIds: [],
        memberships: [],
        isInstanceAdmin: false,
      },
    });

    expect(hasBoardOrgAccess(req)).toBe(false);
    expect(() => assertBoardOrgAccess(req)).toThrow("Company membership or instance admin access required");
  });
});
