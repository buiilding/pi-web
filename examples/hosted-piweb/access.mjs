import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createJiti } from "jiti";

const { hostedAccessPolicyIds } = await createJiti(import.meta.url).import("../../lib/hosted-access.ts");
const [command, account, policy, ...extra] = process.argv.slice(2);
if (extra.length || (!(command === "list" && !account && !policy) && !(command === "set" && /^[a-f0-9]{64}$/.test(account ?? "") && hostedAccessPolicyIds.includes(policy)))) {
  console.error(`Usage: node examples/hosted-piweb/access.mjs list | set <account-id> <${hostedAccessPolicyIds.join("|")}>`);
  process.exit(1);
}

const db = new DatabaseSync(join(homedir(), ".pi-web", "hosted-accounts.sqlite"), { readOnly: command === "list" });
try {
  if (command === "list") {
    const rows = db.prepare("SELECT p.account, p.display_name, COALESCE(a.policy, 'standard') AS policy FROM account_profiles p LEFT JOIN account_access a ON a.account = p.account ORDER BY p.display_name, p.account").all();
    for (const row of rows) console.log(`${row.account}  ${row.policy}  ${JSON.stringify(row.display_name || "Unknown name")}`);
    console.log(`${rows.length} account(s)`);
  } else {
    const profile = db.prepare("SELECT display_name FROM account_profiles WHERE account = ?").get(account);
    if (!profile) throw new Error("Account not found; use list to get its full account ID");
    db.prepare("INSERT INTO account_access (account, policy) VALUES (?, ?) ON CONFLICT(account) DO UPDATE SET policy = excluded.policy").run(account, policy);
    console.log(`Set ${JSON.stringify(profile.display_name || "Unknown name")} (${account}) to ${policy}`);
  }
} finally {
  db.close();
}
