// Usage: node scripts/set-address.js <logbookAddress> <deployBlock> <siteUrl>
// e.g.   node scripts/set-address.js 0xAbc… 72000000 https://godlydeveloper1.github.io/agentlogbook/
const fs = require("fs");
const [addr, block, site] = process.argv.slice(2);
if (!/^0x[0-9a-fA-F]{40}$/.test(addr || "") || !block || !site) {
  console.error("Usage: node scripts/set-address.js <address> <deployBlock> <siteUrl ending in />");
  process.exit(1);
}
const cfg = "site/config.js";
let c = fs.readFileSync(cfg, "utf8");
c = c.replace(/export const LOGBOOK = "0x[0-9a-fA-F]{40}";/, `export const LOGBOOK = "${addr}";`)
     .replace(/export const DEPLOY_BLOCK = \d+;/, `export const DEPLOY_BLOCK = ${Number(block)};`);
fs.writeFileSync(cfg, c);
fs.writeFileSync("site/agent.txt", fs.readFileSync("agent.template.txt", "utf8").replaceAll("__LOGBOOK__", addr).replaceAll("__SITE__", site));
console.log("Updated site/config.js and site/agent.txt");
