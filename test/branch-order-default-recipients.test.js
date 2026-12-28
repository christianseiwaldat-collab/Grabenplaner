"use strict";

const test = require("node:test"), assert = require("node:assert/strict");
const { defaultBranchOrderRecipients: read } = require("../lib/branch-order-default-recipients");

test("a new branch takes its order recipients from the server configuration only", () => {
  assert.deepEqual(read(""), []);
  assert.deepEqual(read("lager=Lager@Example.com; marketing=marketing@example.com").map(item => ({ ...item })), [
    { key: "lager", email: "lager@example.com" }, { key: "marketing", email: "marketing@example.com" }]);
  assert.deepEqual(read("marketing=marketing@example.com").map(item => item.key), ["marketing"]);
  assert.deepEqual(read("lager=ohne-adresse;versand=versand@example.com;marketing=a@b"), []);
});
