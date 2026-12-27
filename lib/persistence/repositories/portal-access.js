"use strict";

const {
  PERSISTENCE_ERROR_CODES,
  PersistenceError,
  assertPersistenceAccess,
} = require("../contract");
const {
  PORTAL_ACCESS_STATEMENTS,
} = require("../statements/portal-access");

const REPOSITORIES = new WeakSet();
const { instant } = require("../../portal-session-security");

function invalidInput(operation) {
  return new PersistenceError(PERSISTENCE_ERROR_CODES.STATEMENT_INVALID, { operation });
}

function parameters(value, operation) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidInput(operation);
  if (["insertEmployeeSession", "insertOrganizationSession"].includes(operation)) {
    const [start, idle, absolute] = [value.authenticatedAt, value.expiresAt, value.absoluteExpiresAt].map(instant);
    if (![start, idle, absolute].every(Number.isFinite) || start >= absolute || idle > absolute || idle <= start) throw invalidInput(operation);
  }
  if (["changeEmployeePassword", "recordEmployeePasswordPolicy", "recordOrganizationPasswordPolicy"].includes(operation)) {
    if (typeof value.expectedPasswordHash !== "string" || !value.expectedPasswordHash
      || !Number.isSafeInteger(value.passwordPolicyVersion) || value.passwordPolicyVersion < 0
      || !Number.isFinite(instant(value.now))) throw invalidInput(operation);
  }
  if (operation === "recordEmployeePasswordPolicy") value = { ...value, mustChangePassword: value.mustChangePassword ? 1 : 0 };
  try {
    return { payload: JSON.parse(JSON.stringify(value)) };
  } catch {
    throw invalidInput(operation);
  }
}

// The session queries aggregate unordered SQL sets. PostgreSQL may return them
// in a different order whenever a new plan is chosen (for example after an
// automatic ANALYZE), while every boundary commit compares the request's
// session with a fresh read. Sort these set-valued lists so one session always
// reads identically; values and the provider's string/array form are kept.
const EMPLOYEE_SESSION_LISTS = Object.freeze({
  personnel_field_permissions: ["fieldKey", "accessLevel"],
  granted_permissions: [],
  denied_permissions: [],
  permission_scopes: ["permission", "locationId", "departmentId", "approvedBy"],
  access_scopes: ["locationId", "departmentId", "departmentManagerSubstitutionActive"],
});
const ORGANIZATION_SESSION_LISTS = Object.freeze({
  permissions: [],
  access_scopes: ["locationId", "departmentId"],
});
const SESSION_LIST_FIELDS = Object.freeze({
  getEmployeeSessionByToken: EMPLOYEE_SESSION_LISTS,
  getReportPrincipal: EMPLOYEE_SESSION_LISTS,
  getOrganizationSessionByToken: ORGANIZATION_SESSION_LISTS,
});

function compareSessionValues(left, right) {
  const [a, b] = [left, right].map((value) => (value === null || value === undefined ? "" : String(value)));
  // Numeric location/department identifiers sort by value, everything else by code point.
  if (/^[0-9]+$/.test(a) && /^[0-9]+$/.test(b) && a !== b) return Number(a) - Number(b) || (a < b ? -1 : 1);
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedSessionList(value, keys) {
  const textual = typeof value === "string";
  let list = value;
  if (textual) {
    try { list = JSON.parse(value); } catch { return value; }
  }
  if (!Array.isArray(list)) return value;
  const sortKey = (item) => (keys.length && item && typeof item === "object"
    ? keys.map((key) => item[key])
    : [item]);
  const sorted = list.map((item) => [sortKey(item), JSON.stringify(item), item]).sort((left, right) => {
    for (let index = 0; index < left[0].length; index += 1) {
      const order = compareSessionValues(left[0][index], right[0][index]);
      if (order) return order;
    }
    return compareSessionValues(left[1], right[1]);
  }).map(([, , item]) => item);
  return textual ? JSON.stringify(sorted) : sorted;
}

function canonicalSessionLists(row, fields) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return row;
  const result = { ...row };
  for (const [field, keys] of Object.entries(fields)) {
    if (Object.prototype.hasOwnProperty.call(result, field)) result[field] = sortedSessionList(result[field], keys);
  }
  return result;
}

function methodsFor(access) {
  const methods = {};
  for (const [name, statement] of Object.entries(PORTAL_ACCESS_STATEMENTS)) {
    if (statement.operation === "queryOne") {
      const lists = SESSION_LIST_FIELDS[name];
      methods[name] = async (value = {}) => {
        const data = (await access.queryOne(statement, parameters(value, name)))?.data ?? null;
        return lists ? canonicalSessionLists(data, lists) : data;
      };
    } else if (statement.operation === "queryAll") {
      methods[name] = async (value = {}) => (
        await access.queryAll(statement, parameters(value, name))
      ).map((row) => row.data);
    } else {
      methods[name] = (value = {}) => access.execute(statement, parameters(value, name));
    }
  }
  return methods;
}

const createPortalAccessRepository = Object.freeze(function createPortalAccessRepository(access) {
  assertPersistenceAccess(access);
  const repository = Object.freeze({
    ...methodsFor(access),
    ...(typeof access.transaction === "function" ? {
      transaction(work) {
        if (typeof work !== "function") throw invalidInput("transaction");
        return access.transaction((executor) => work(createPortalAccessRepository(executor)));
      },
    } : {}),
  });
  REPOSITORIES.add(repository);
  return repository;
});

function assertPortalAccessRepository(repository) {
  if (!REPOSITORIES.has(repository)) {
    throw new PersistenceError(PERSISTENCE_ERROR_CODES.CONTRACT_VIOLATION, {
      operation: "portal-access-repository",
    });
  }
  return repository;
}

module.exports = {
  EMPLOYEE_SESSION_LISTS,
  assertPortalAccessRepository,
  canonicalSessionLists,
  createPortalAccessRepository,
};
