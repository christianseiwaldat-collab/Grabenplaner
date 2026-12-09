"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  createPortalAccessRepository,
} = require("../lib/persistence/repositories/portal-access");
const {
  SQLITE_PORTAL_ACCESS_CATALOG,
} = require("../lib/persistence/sqlite/portal-access-catalog");
const {
  ensureSqliteApplicationSchema,
} = require("../lib/persistence/sqlite/operations/application-schema");
const {
  PORTAL_ACCESS_STATEMENTS,
} = require("../lib/persistence/statements/portal-access");


test("Block 3/7: Portal-Access-Katalog deckt jedes typisierte Statement genau einmal ab", () => {
  const statements = Object.values(PORTAL_ACCESS_STATEMENTS);
  assert.equal(SQLITE_PORTAL_ACCESS_CATALOG.length, statements.length);
  assert.equal(
    new Set(SQLITE_PORTAL_ACCESS_CATALOG.map(({ statement }) => statement.id)).size,
    statements.length,
  );
  assert.deepEqual(
    statements.filter((statement) => (
      !SQLITE_PORTAL_ACCESS_CATALOG.some((entry) => entry.statement === statement)
    )),
    [],
  );
});

test("Block 3/7: USB-Ersteller-Serverpfad bleibt raw-frei und wird abgewartet", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const creatorSlice = source.match(
    /async function usbCreatorCandidates[\s\S]*?function usbCandidateOptions/,
  )?.[0] || "";
  assert.ok(creatorSlice);
  assert.doesNotMatch(creatorSlice, /\bdb\.(?:prepare|exec)\b/);
  assert.match(creatorSlice, /await portalAccessRepository\.listUsbCreatorCandidates/);
  assert.match(creatorSlice, /await portalAccessRepository\.getUsbCreator/);

  const statusRoute = source.match(
    /app\.get\("\/api\/usb-provisioning\/status"[\s\S]*?app\.get\("\/api\/usb-provisioning\/drives"/,
  )?.[0] || "";
  assert.match(statusRoute, /creators:\s*await usbCreatorCandidates\(session\)/);
});

test("Sitzungslisten kommen unabhängig von der SQL-Reihenfolge identisch zurück", async () => {
  const { createPersistenceProviderFacade } = require("../lib/persistence/contract");
  const { POSTGRESQL_CAPABILITIES: capabilities } = require("../lib/persistence/postgresql/provider");
  const { createMobileAuthRepository } = require("../lib/persistence/repositories/mobile-auth");
  let next = null;
  const provider = createPersistenceProviderFacade({ providerId: "postgresql", capabilities,
    query: async () => (next ? [{ data: next }] : []),
    execute: async () => ({ rowsAffected: 0, returnedRows: [] }),
    beginTransaction: async () => { throw new Error("No transaction expected"); },
    close: async () => {},
  });
  const portal = createPortalAccessRepository(provider);
  const mobile = createMobileAuthRepository(provider);
  const read = async (method, value) => { next = value; return method({ sessionId: "session-1", businessDate: "2026-12-09" }); };
  const reversed = (value) => (typeof value === "string"
    ? JSON.stringify(JSON.parse(value).reverse()) : [...value].reverse());
  // PostgreSQL returns jsonb arrays, the SQLite projection JSON text. Both keep their form.
  const employee = {
    id: "session-1", role: "department_manager", permissions: "[\"b\",\"a\"]",
    granted_permissions: ["personnel:candidates:read", "personnel:applications:write"],
    denied_permissions: "[\"loans:self:read\",\"amu:local:manage\"]",
    permission_scopes: [
      { permission: "personnel:candidates:read", locationId: "91", departmentId: 1, approvedBy: "R1-PLP" },
      { permission: "personnel:applications:write", locationId: "91", departmentId: 1, approvedBy: "R1-PLP" },
      { permission: "personnel:applications:write", locationId: "100", departmentId: null, approvedBy: "R1-PLP" },
    ],
    access_scopes: "[{\"locationId\":\"100\",\"departmentId\":null,\"departmentManagerSubstitutionActive\":0},"
      + "{\"locationId\":\"91\",\"departmentId\":2,\"departmentManagerSubstitutionActive\":1}]",
    personnel_field_permissions: [{ fieldKey: "salary", accessLevel: "read" }, { fieldKey: "address", accessLevel: "write" }],
  };
  const flipped = Object.fromEntries(Object.entries(employee).map(([key, value]) => [key,
    key in require("../lib/persistence/repositories/portal-access").EMPLOYEE_SESSION_LISTS ? reversed(value) : value]));
  for (const method of [portal.getEmployeeSessionByToken, portal.getReportPrincipal, mobile.getSession]) {
    const first = await read(method, employee);
    const second = await read(method, flipped);
    assert.deepEqual(second, first);
    assert.deepEqual(first.granted_permissions, ["personnel:applications:write", "personnel:candidates:read"]);
    assert.equal(typeof first.access_scopes, "string");
    assert.deepEqual(JSON.parse(first.access_scopes).map((scope) => scope.locationId), ["91", "100"]);
    assert.deepEqual(first.permission_scopes.map((scope) => [scope.permission, scope.locationId]), [
      ["personnel:applications:write", "91"], ["personnel:applications:write", "100"], ["personnel:candidates:read", "91"],
    ]);
    // Only the unordered sets are touched: other values stay exactly as read.
    assert.equal(first.permissions, employee.permissions);
    assert.equal(first.role, employee.role);
    assert.deepEqual(new Set(first.personnel_field_permissions.map(JSON.stringify)),
      new Set(employee.personnel_field_permissions.map(JSON.stringify)));
  }
  const organization = { id: "org-1", permissions: ["schedule:read", "branch:sales"],
    access_scopes: [{ locationId: "92", departmentId: null }, { locationId: "91", departmentId: null }] };
  const orgFirst = await read(portal.getOrganizationSessionByToken, organization);
  const orgSecond = await read(portal.getOrganizationSessionByToken,
    { ...organization, permissions: reversed(organization.permissions), access_scopes: reversed(organization.access_scopes) });
  assert.deepEqual(orgSecond, orgFirst);
  assert.deepEqual(orgFirst.permissions, ["branch:sales", "schedule:read"]);
  // Statements without set-valued session lists are passed through unchanged; missing rows stay null.
  assert.deepEqual(await read(portal.getConfiguredAdmin, { permissions: ["z", "a"] }), { permissions: ["z", "a"] });
  assert.equal(await read(portal.getEmployeeSessionByToken, null), null);
});
