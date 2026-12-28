"use strict";

// Addresses that a newly set up branch starts with. They belong to the
// installation, so they come from the server configuration:
// GRABENPLANER_BRANCH_ORDER_RECIPIENTS=lager=lager@example.com;marketing=marketing@example.com
// Without them a new branch starts without recipients. Existing branches keep
// the recipients stored for them.
const KEYS = Object.freeze(["lager", "marketing"]);

function defaultBranchOrderRecipients(value = process.env.GRABENPLANER_BRANCH_ORDER_RECIPIENTS) {
  const found = new Map();
  for (const entry of String(value || "").split(";")) {
    const match = /^\s*([a-z]+)\s*=\s*([^\s@;=<>"]+@[^\s@;=<>"]+\.[^\s@;=<>"]+)\s*$/i.exec(entry);
    const key = match?.[1].toLowerCase();
    if (KEYS.includes(key) && !found.has(key)) found.set(key, match[2].toLowerCase());
  }
  return KEYS.filter(key => found.has(key)).map(key => Object.freeze({ key, email: found.get(key) }));
}

module.exports = { defaultBranchOrderRecipients };
