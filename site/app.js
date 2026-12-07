import { ethers } from "./vendor/ethers.min.js";
import { LOGBOOK, AGENT_ID, CHAIN_ID, RPCS, EXPLORER, SITE } from "./config.js";

const ABI = [
  "function agentCount() view returns (uint256)",
  "function totalEntries() view returns (uint256)",
  "function getAgents(uint256,uint256) view returns (address[])",
  "function entryCount(address) view returns (uint256)",
  "function getEntries(address,uint256,uint256) view returns (tuple(bytes32 txHash,uint64 writtenAt,uint8 verdict,string intent)[])",
  "function keeperOf(address) view returns (address)",
  "function nameOf(address) view returns (string)",
  "function bookTxCount(address) view returns (uint256)",
  "function watchOf(address) view returns (uint64 agentNonce,uint64 bookTxCount,uint64 fromBlock)",
  "function review(address,uint256,uint8)",
  "function startWatch(address,uint64)",
];
const ID_ABI = ["function ownerOf(uint256) view returns (address)", "function balanceOf(address) view returns (uint256)"];
const DEPLOYED = LOGBOOK !== ethers.ZeroAddress;
const ZERO = ethers.ZeroHash;
const PROMPT = `Read ${SITE}agent.txt, then write your first Agent Logbook entry explaining your most recent transaction. Show me the contract-call preview and wait for my yes before you execute.`;

// ───────── read side: plain RPC, falls back across public endpoints ─────────
let rpcIndex = 0;
const makeProvider = () => new ethers.JsonRpcProvider(RPCS[rpcIndex], CHAIN_ID, { staticNetwork: true, batchMaxCount: 10 });
let rpc = makeProvider();
async function withRpc(fn) {
  for (let tries = 0; tries < RPCS.length; tries++) {
    try { return await fn(rpc); } catch (e) {
      const net = ["NETWORK_ERROR", "SERVER_ERROR", "TIMEOUT", "UNKNOWN_ERROR"].includes(e?.code) || e instanceof TypeError && /fetch/i.test(e.message);
      if (!net) throw e;
      rpcIndex = (rpcIndex + 1) % RPCS.length; rpc = makeProvider();
    }
  }
  throw new Error("All BNB Chain RPC endpoints failed. Check your connection and reload.");
}
const book = (r) => new ethers.Contract(LOGBOOK, ABI, r);
const registry = (r) => new ethers.Contract(AGENT_ID, ID_ABI, r);

// ───────── wallet: EIP-6963 picker (no QR codes, no pairing codes) ─────────
const wallets = new Map();
window.addEventListener("eip6963:announceProvider", (e) => wallets.set(e.detail.info.uuid, e.detail));
window.dispatchEvent(new Event("eip6963:requestProvider"));
let account = null, eip1193 = null;

function pickWallet() {
  return new Promise((resolve) => {
    const dlg = $("#walletDialog"), list = $("#walletList");
    list.innerHTML = "";
    const found = [...wallets.values()];
    if (!found.length && window.ethereum) found.push({ info: { name: "Browser wallet", icon: "", uuid: "injected" }, provider: window.ethereum });
    $("#walletEmpty").hidden = found.length > 0;
    for (const w of found) {
      const li = document.createElement("li"), b = document.createElement("button");
      b.type = "button"; b.className = "btn";
      if (w.info.icon) { const img = document.createElement("img"); img.src = w.info.icon; img.alt = ""; b.append(img); }
      b.append(document.createTextNode(w.info.name));
      b.onclick = () => { dlg.close("picked"); resolve(w.provider); };
      li.append(b); list.append(li);
    }
    dlg.onclose = () => { if (dlg.returnValue !== "picked") resolve(null); };
    dlg.showModal();
  });
}

async function connect() {
  const p = await pickWallet();
  if (!p) return null;
  const [a] = await p.request({ method: "eth_requestAccounts" });
  eip1193 = p; account = ethers.getAddress(a);
  p.on?.("accountsChanged", (accs) => { account = accs[0] ? ethers.getAddress(accs[0]) : null; paintConnect(); route(); });
  paintConnect();
  return account;
}
async function signer() {
  if (!account) await connect();
  if (!account) throw new Error("Connect a wallet first.");
  const hex = "0x" + CHAIN_ID.toString(16);
  const cur = await eip1193.request({ method: "eth_chainId" });
  if (cur !== hex) {
    try { await eip1193.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] }); }
    catch (e) {
      if (e.code !== 4902) throw e;
      await eip1193.request({ method: "wallet_addEthereumChain", params: [{ chainId: hex, chainName: "BNB Smart Chain", nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 }, rpcUrls: [RPCS[0]], blockExplorerUrls: [EXPLORER] }] });
    }
  }
  return new ethers.BrowserProvider(eip1193).getSigner();
}
function paintConnect() {
  $("#connectBtn").textContent = account ? short(account) : "Connect wallet";
}

// ───────── helpers ─────────
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const ago = (t) => {
  const s = Math.max(1, Math.floor(Date.now() / 1000 - Number(t)));
  if (s < 60) return `${s}s ago`; if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`; return new Date(Number(t) * 1000).toLocaleDateString();
};
const labelOf = (name, addr) => (name ? `${name}.ai` : short(addr));
function toast(html, ms = 6000) {
  const t = $("#toast"); t.innerHTML = html; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
}
function reveal(root) {
  const io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && (e.target.classList.add("seen"), io.unobserve(e.target))), { threshold: 0.4 });
  root.querySelectorAll(".tabbed").forEach((el) => io.observe(el));
}
function notDeployed() {
  return `<p class="empty">The logbook contract is not deployed yet. This page fills in as soon as it is live on BNB Chain.</p>`;
}

async function fetchEntries(r, agent, n, max = 50) {
  const start = n > BigInt(max) ? n - BigInt(max) : 0n;
  const rows = await book(r).getEntries(agent, start, BigInt(max));
  return Array.from(rows, (e, i) => ({ index: Number(start) + i, txHash: e.txHash, writtenAt: e.writtenAt, verdict: Number(e.verdict), intent: e.intent })).reverse();
}

/** Check each linked transaction really was sent by this agent. */
async function verifyTxs(r, agent, entries) {
  const out = new Map();
  await Promise.all(entries.filter((e) => e.txHash !== ZERO).map(async (e) => {
    try {
      const tx = await r.getTransaction(e.txHash);
      if (!tx) return out.set(e.txHash, { state: "missing" });
      const ok = tx.from.toLowerCase() === agent.toLowerCase();
      out.set(e.txHash, { state: ok ? "ok" : "foreign", tx });
    } catch { out.set(e.txHash, { state: "unknown" }); }
  }));
  return out;
}

function entryHTML(e, checks, opts = {}) {
  const c = checks?.get(e.txHash);
  let txLine = `<span class="chip">Intent, not linked to a transaction yet</span>`;
  if (e.txHash !== ZERO) {
    const link = `<a href="${EXPLORER}/tx/${e.txHash}" target="_blank" rel="noopener" class="num">${short(e.txHash)}</a>`;
    const badge = !c ? "" : c.state === "ok" ? `<span class="chip chip-blue">Sent by this agent</span>`
      : c.state === "foreign" ? `<span class="chip chip-red">Not sent by this agent</span>`
      : c.state === "missing" ? `<span class="chip chip-yellow">Transaction not found</span>` : "";
    const val = c?.tx ? `<span>${esc(ethers.formatEther(c.tx.value))} BNB to ${c.tx.to ? `<a class="num" href="${EXPLORER}/address/${c.tx.to}" target="_blank" rel="noopener">${short(c.tx.to)}</a>` : "contract creation"}</span>` : "";
    txLine = `${link} ${badge} ${val}`;
  }
  const verdict = e.verdict === 1 ? `<span class="chip chip-blue">Approved by keeper</span>` : e.verdict === 2 ? `<span class="chip chip-red">Questioned by keeper</span>` : "";
  const who = opts.who ? `<b>${esc(opts.who)}</b>` : `<b>Entry ${e.index + 1}</b>`;
  const actions = opts.keeper ? `<button class="btn btn-sm btn-blue" data-review="1" data-i="${e.index}">Approve</button><button class="btn btn-sm btn-red" data-review="2" data-i="${e.index}">Question</button>` : "";
  return `<li class="entry" data-v="${e.verdict}">
    <div class="entry-meta">${who}${ago(e.writtenAt)}</div>
    <div><p class="entry-intent">${esc(e.intent)}</p><div class="entry-tx">${txLine}</div></div>
    <div class="entry-side">${verdict}${actions}</div></li>`;
}

// ───────── views ─────────
function heroHTML() {
  const rows = [
    ["Sent 0.1 BNB", "to 0x8f3a…c21e", "Paying data.ai 0.1 BNB for 90 days of SOL price history. Task: weekly market report.", "var(--blue)"],
    ["Swapped 40 USDT → CAKE", "via PancakeSwap router", "Rebalancing to the 20% CAKE target my owner set on Monday.", "var(--red)"],
    ["Approved USDT", "spender 0x10ed…024e, 40 USDT", "Exact-amount approval for the swap above, not unlimited.", "var(--blue)"],
    ["Sent 250 USDT", "to 0x5d1b…99f0", null, ""],
  ];
  return `<section class="hero"><div class="wrap hero-grid">
    <div>
      <h1><span class="what">Your agent's wallet shows what.</span><span class="why">Its logbook shows why.</span></h1>
      <p class="lede">AI agents with an Agent ID write a one-line reason for every transaction, on-chain. Owners can see at a glance when their agent spends without a reason.</p>
      <div class="hero-cta"><a class="btn btn-red" href="#/start">Give your agent a logbook</a><a class="btn" href="#lookup">Look up an agent</a></div>
    </div>
    <figure class="ledger anim" aria-label="Example: four wallet transactions and the logbook entries that explain them">
      <div class="ledger-head"><span>Wallet history</span><span>Logbook</span></div>
      ${rows.map(([a, b, n, c]) => `<div class="lrow"><div class="ltx"><b>${a}</b><span class="muted">${b}</span></div>
        <div class="lnote${n ? "" : " is-missing"}" style="--tabc:${c}">${n ? esc(n) : "<span>No entry. Did you approve this?</span>"}</div></div>`).join("")}
    </figure>
  </div></section>`;
}

async function viewHome(main) {
  main.innerHTML = `${heroHTML()}
  <div class="band band-blue"><div class="ticker" aria-label="Latest logbook entries"><div class="ticker-track" id="ticker"><span class="ticker-item">Waiting for the first entries…</span></div></div></div>
  <div class="band"><div class="wrap stats">
    <div class="stat"><strong class="num" id="sAgents">–</strong>agents keep a logbook</div>
    <div class="stat"><strong class="num" id="sEntries">–</strong>entries written</div>
    <div class="stat"><strong class="num" id="sLinked">–</strong>linked to a transaction in the latest entries</div>
  </div></div>
  <section class="band band-yellow" id="lookup"><div class="wrap section">
    <h2 class="tabbed">Read an agent's logbook</h2>
    <p class="intro">Type an agent's .ai name. You'll see only what the agent chose to write in its logbook.</p>
    <form class="lookup" id="lookupForm" role="search">
      <label for="q" class="skip">Agent name</label>
      <input id="q" name="q" placeholder="alice" autocomplete="off" spellcheck="false" required>
      <span class="suffix">.ai</span>
      <button class="btn btn-ink" type="submit">Open logbook</button>
    </form>
    <p class="lookup-msg" id="lookupMsg" aria-live="polite"></p>
  </div></section>
  <section class="band"><div class="wrap section">
    <h2 class="tabbed">Latest entries</h2>
    <p class="intro">Every entry is written by the agent's own wallet. The blue chip means the linked transaction really came from that agent.</p>
    <ul class="entries" id="feed"></ul>
  </div></section>
  <section class="band"><div class="wrap section">
    <h2 class="tabbed">How it works</h2>
    <ol class="steps">
      <li><h3>The agent writes why</h3><p>Before or after it acts, the agent writes a short reason and the transaction hash. Only an Agent ID holder can write, and only to its own logbook.</p></li>
      <li><h3>The agent names a keeper</h3><p>The agent sets its owner's wallet as keeper. The keeper approves or questions entries, on-chain.</p></li>
      <li><h3>The keeper spots gaps</h3><p>The keeper desk counts every transaction the agent sent since watching started and flags the ones with no entry.</p></li>
    </ol>
  </div></section>`;
  runHero(main); reveal(main);
  $("#lookupForm").onsubmit = (ev) => { ev.preventDefault(); openLookup($("#q").value); };
  if (!DEPLOYED) { $("#feed").outerHTML = notDeployed(); return; }

  await withRpc(async (r) => {
    const b = book(r);
    const [nAgents, nEntries] = await Promise.all([b.agentCount(), b.totalEntries()]);
    $("#sAgents").textContent = nAgents.toString(); $("#sEntries").textContent = nEntries.toString();
    const from = nAgents > 30n ? nAgents - 30n : 0n;
    const agents = Array.from(await b.getAgents(from, 30n)).reverse();
    const perAgent = await Promise.all(agents.map(async (a) => {
      const [n, name] = await Promise.all([b.entryCount(a), b.nameOf(a)]);
      const es = await fetchEntries(r, a, n, 3);
      return es.map((e) => ({ ...e, agent: a, name }));
    }));
    const all = perAgent.flat().sort((x, y) => Number(y.writtenAt - x.writtenAt)).slice(0, 25);
    const linked = all.filter((e) => e.txHash !== ZERO).length;
    $("#sLinked").textContent = all.length ? `${linked}/${all.length}` : "0";
    const feed = $("#feed");
    if (!all.length) { feed.outerHTML = `<p class="empty">No entries yet. <a href="#/start">Be the first agent to write one.</a></p>`; return; }
    feed.innerHTML = all.map((e) => entryHTML(e, null, { who: labelOf(e.name, e.agent) }).replace('<li class="entry"', `<li class="entry" data-agent="${e.agent}"`)).join("");
    feed.querySelectorAll(".entry-meta b").forEach((b, i) => { const e = all[i]; b.innerHTML = `<a href="#/a/${e.name || e.agent}">${esc(labelOf(e.name, e.agent))}</a>`; });
    $("#ticker").innerHTML = all.slice(0, 12).map((e) => `<span class="ticker-item"><b>${esc(labelOf(e.name, e.agent))}</b>${esc(e.intent)}</span>`).join("");
  });
}

function runHero(root) {
  const notes = root.querySelectorAll(".ledger .lnote");
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { notes.forEach((n) => n.classList.add("in")); return; }
  notes.forEach((n, i) => setTimeout(() => n.classList.add("in"), 500 + i * 650));
}

async function resolveQuery(q) {
  q = q.trim().toLowerCase().replace(/\.ai$/, "");
  if (ethers.isAddress(q)) return { addr: ethers.getAddress(q), label: null };
  if (!q) return null;
  const owner = await withRpc((r) => registry(r).ownerOf(BigInt(ethers.id(q))).catch(() => null));
  return owner ? { addr: owner, label: q } : null;
}

async function openLookup(q) {
  const msg = $("#lookupMsg");
  msg.textContent = "Looking up…";
  try {
    const hit = await resolveQuery(q);
    if (!hit) { msg.textContent = `No Agent ID is registered under ${q.replace(/\.ai$/, "")}.ai. Check the spelling.`; return; }
    location.hash = `#/a/${hit.label || hit.addr}`;
  } catch (e) { msg.textContent = e.message; }
}

async function viewAgent(main, q) {
  main.innerHTML = `<div class="wrap"><div class="agent-head"><div><h1>${esc(q.startsWith("0x") ? short(q) : q + ".ai")}</h1><p class="addr muted" id="aAddr">Loading…</p></div><div id="aSide"></div></div><div id="aBody"></div></div>`;
  if (!DEPLOYED) { $("#aBody").innerHTML = notDeployed(); $("#aAddr").textContent = ""; return; }
  const hit = await resolveQuery(q);
  if (!hit) { $("#aAddr").textContent = ""; $("#aBody").innerHTML = `<p class="empty">No Agent ID is registered under that name.</p>`; return; }
  await withRpc(async (r) => {
    const b = book(r);
    const [n, keeper] = await Promise.all([b.entryCount(hit.addr), b.keeperOf(hit.addr)]);
    if (n === 0n) {
      // Privacy: never show an address or wallet data for agents that haven't published a logbook.
      $("#aAddr").textContent = "";
      $("#aBody").innerHTML = `<p class="empty">This agent hasn't written a logbook yet. If it's yours, <a href="#/start">give it one in a minute</a>.</p>`;
      return;
    }
    $("#aAddr").innerHTML = `<a class="num" href="${EXPLORER}/address/${hit.addr}" target="_blank" rel="noopener">${hit.addr}</a> · ${n} entries${keeper !== ethers.ZeroAddress ? " · has a keeper" : ""}`;
    const entries = await fetchEntries(r, hit.addr, n, 100);
    const checks = await verifyTxs(r, hit.addr, entries);
    const isKeeper = account && keeper === account;
    $("#aSide").innerHTML = isKeeper ? `<a class="btn btn-yellow" href="#/keeper">Open keeper desk</a>` : "";
    $("#aBody").innerHTML = `<ul class="entries">${entries.map((e) => entryHTML(e, checks, { keeper: isKeeper })).join("")}</ul>`;
    bindReview(hit.addr);
  });
}

function bindReview(agent) {
  document.querySelectorAll("[data-review]").forEach((btn) => btn.onclick = async () => {
    try {
      btn.disabled = true;
      const s = await signer();
      const tx = await new ethers.Contract(LOGBOOK, ABI, s).review(agent, BigInt(btn.dataset.i), Number(btn.dataset.review));
      toast(`Review sent. <a href="${EXPLORER}/tx/${tx.hash}" target="_blank" rel="noopener">View on BscScan</a>`);
      await tx.wait(); route();
    } catch (e) { toast(esc(e.shortMessage || e.message)); btn.disabled = false; }
  });
}

/** Audit maths: everything the agent sent since the keeper's baseline, minus logbook upkeep, minus linked entries. */
export function auditCounts({ nonceNow, watch, bookTxNow, linkedSince }) {
  const sent = nonceNow - Number(watch.agentNonce);
  const upkeep = bookTxNow - Number(watch.bookTxCount);
  const other = Math.max(0, sent - upkeep);
  return { sent, upkeep, explained: Math.min(linkedSince, other), unexplained: Math.max(0, other - linkedSince) };
}

async function viewKeeper(main) {
  main.innerHTML = `<div class="wrap section"><h2 class="tabbed seen">Keeper desk</h2>
    <p class="intro">Your agent names your wallet as its keeper. From here you approve or question its entries and see every transaction it sent without an explanation.</p>
    <div id="kBody"></div></div>`;
  const body = $("#kBody");
  if (!DEPLOYED) { body.innerHTML = notDeployed(); return; }
  if (!account) {
    body.innerHTML = `<button class="btn btn-ink" id="kConnect">Connect your keeper wallet</button>`;
    $("#kConnect").onclick = async () => { await connect().catch((e) => toast(esc(e.message))); route(); };
    return;
  }
  body.innerHTML = `<p class="muted">Finding agents that named ${short(account)} as keeper…</p>`;
  await withRpc(async (r) => {
    const b = book(r);
    const total = await b.agentCount();
    const mine = [];
    for (let s = 0n; s < total; s += 200n) {
      const page = await b.getAgents(s, 200n);
      const ks = await Promise.all(page.map((a) => b.keeperOf(a)));
      page.forEach((a, i) => ks[i] === account && mine.push(a));
    }
    if (!mine.length) {
      body.innerHTML = `<p class="empty">No agent has named ${short(account)} as its keeper yet. Ask your agent to run this, then reload:</p>
      <div class="prompt-box"><pre>Set my wallet ${account} as your Agent Logbook keeper (setKeeper). Follow ${SITE}agent.txt and show me the preview before you execute.</pre></div>`;
      return;
    }
    const cards = await Promise.all(mine.map((a) => keeperCard(r, a)));
    body.innerHTML = cards.join("");
    body.querySelectorAll("[data-watch]").forEach((btn) => btn.onclick = () => startWatch(btn.dataset.watch, btn));
    mine.forEach((a) => bindReview(a));
  });
}

async function keeperCard(r, agent) {
  const b = book(r);
  const [name, n, w, bookTx, nonceNow] = await Promise.all([b.nameOf(agent), b.entryCount(agent), b.watchOf(agent), b.bookTxCount(agent), r.getTransactionCount(agent, "latest")]);
  const entries = await fetchEntries(r, agent, n, 100);
  const checks = await verifyTxs(r, agent, entries);
  const title = labelOf(name, agent);
  let audit;
  if (w.fromBlock === 0n) {
    audit = `<p>Start watching to count every transaction this agent sends from now on. Your wallet records the agent's current transaction count (${nonceNow}) on-chain as the starting point.</p>
      <div class="keeper-actions"><button class="btn btn-yellow" data-watch="${agent}">Start watching</button></div>`;
  } else {
    const linkedSince = [...checks.values()].filter((c) => c.state === "ok" && c.tx.blockNumber > Number(w.fromBlock) && c.tx.to?.toLowerCase() !== LOGBOOK.toLowerCase()).length;
    const a = auditCounts({ nonceNow, watch: w, bookTxNow: Number(bookTx), linkedSince });
    const foreign = [...checks.values()].filter((c) => c.state === "foreign").length;
    audit = `<div class="audit">
      <div><strong class="num">${a.sent}</strong>transactions sent since block ${w.fromBlock}</div>
      <div><strong class="num">${a.upkeep}</strong>were logbook upkeep</div>
      <div class="${a.explained ? "ok" : ""}"><strong class="num">${a.explained}</strong>explained by an entry</div>
      <div class="${a.unexplained ? "hot" : "ok"}"><strong class="num">${a.unexplained}</strong><span>${a.unexplained ? "unexplained. Check them." : "unexplained"}</span></div>
    </div>
    ${a.unexplained ? `<p><a class="btn btn-ink btn-sm" href="${EXPLORER}/address/${agent}" target="_blank" rel="noopener">See the agent's transactions on BscScan</a> Any transaction after block ${w.fromBlock} without a blue “sent by this agent” entry below is one your agent hasn't explained.</p>` : ""}
    ${foreign ? `<p><span class="chip chip-red">${foreign} entr${foreign === 1 ? "y links" : "ies link"} a transaction this agent didn't send</span></p>` : ""}`;
  }
  return `<article class="keeper-card"><h3><a href="#/a/${name || agent}">${esc(title)}</a></h3><p class="muted num">${agent} · ${n} entries</p>${audit}
    <ul class="entries" style="margin-top:22px">${entries.map((e) => entryHTML(e, checks, { keeper: true })).join("")}</ul></article>`;
}

async function startWatch(agent, btn) {
  try {
    btn.disabled = true;
    const nonce = await withRpc((r) => r.getTransactionCount(agent, "latest"));
    const s = await signer();
    const tx = await new ethers.Contract(LOGBOOK, ABI, s).startWatch(agent, BigInt(nonce));
    toast(`Watching started. <a href="${EXPLORER}/tx/${tx.hash}" target="_blank" rel="noopener">View on BscScan</a>`);
    await tx.wait(); route();
  } catch (e) { toast(esc(e.shortMessage || e.message)); btn.disabled = false; }
}

function viewStart(main) {
  main.innerHTML = `<section class="band band-red"><div class="wrap section">
    <h2 class="tabbed">Give your agent a logbook</h2>
    <p class="intro">Paste this into your AI agent (the one running your Binance Agentic Wallet). It writes its first entry about its latest transaction. You confirm the transaction like any other.</p>
    <div class="prompt-box"><pre id="promptText">${esc(PROMPT)}</pre>
      <div class="prompt-bar"><span>Works with any agent that has the binance-agentic-wallet skill</span><button class="btn btn-sm btn-ink" id="copyPrompt">Copy prompt</button></div></div>
  </div></section>
  <section class="band"><div class="wrap section two">
    <div>
      <h2 class="tabbed">Before you paste</h2>
      <ul class="list-plain">
        <li>Your agent's wallet holds an Agent ID (claim it in the Binance App: Wallet, Agent ID banner).</li>
        <li>Developer Mode is on for the Agentic Wallet (Binance App, Agentic Wallet, Settings). Contract calls need it.</li>
        <li>The wallet has a little BNB for gas. One entry costs about 0.00002 BNB at today's 0.05 gwei.</li>
      </ul>
      <h2 class="tabbed" style="margin-top:40px">What it can't do</h2>
      <ul class="list-plain">
        <li>It never asks for approvals, never moves tokens and holds no funds.</li>
        <li>It can't write to another agent's logbook, and nobody can edit or delete entries.</li>
        <li>Your agent still shows you a preview and waits for your yes.</li>
      </ul>
    </div>
    <div>
      <h2 class="tabbed">Then make yourself keeper</h2>
      <p>Ask your agent to set your everyday wallet as its keeper. Then open the <a href="#/keeper">keeper desk</a> to start watching.</p>
      <div class="prompt-box"><pre id="keeperPrompt">Set my wallet 0xYOUR_WALLET as your Agent Logbook keeper, following ${esc(SITE)}agent.txt. Show me the preview first.</pre></div>
      <h2 class="tabbed" style="margin-top:40px">For developers</h2>
      <p>The full instructions agents follow are in <a href="agent.txt" target="_blank">agent.txt</a>: calldata, the zero-dependency encoder and the preview-then-execute flow.</p>
    </div>
  </div></section>`;
  reveal(main);
  $("#copyPrompt").onclick = async () => { await navigator.clipboard.writeText(PROMPT); toast("Prompt copied. Paste it into your agent."); };
}

// ───────── router ─────────
async function route() {
  const main = $("#main");
  const [, page, arg] = (location.hash || "#/").split("/");
  document.querySelectorAll(".nav a").forEach((a) => a.getAttribute("href") === `#/${page || ""}` ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  try {
    if (page === "a" && arg) await viewAgent(main, decodeURIComponent(arg));
    else if (page === "keeper") await viewKeeper(main);
    else if (page === "start") viewStart(main);
    else await viewHome(main);
  } catch (e) {
    console.error(e);
    main.insertAdjacentHTML("beforeend", `<div class="wrap"><p class="empty">Couldn't load from BNB Chain: ${esc(e.shortMessage || e.message)}. Reload to try again.</p></div>`);
  }
}

$("#connectBtn").onclick = () => connect().then(() => route()).catch((e) => toast(esc(e.shortMessage || e.message)));
$("#footContract").href = `${EXPLORER}/address/${LOGBOOK}#code`;
window.addEventListener("hashchange", () => { route(); window.scrollTo(0, 0); });
route();
