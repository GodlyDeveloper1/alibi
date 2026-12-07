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
const PROMPT = `Read ${SITE}agent.txt, then write your first Alibi explaining your most recent transaction. Show me the contract-call preview and wait for my yes before you execute.`;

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
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
let scrollHandlers = [];
window.addEventListener("scroll", () => scrollHandlers.forEach((f) => f()), { passive: true });
window.addEventListener("resize", () => scrollHandlers.forEach((f) => f()));

/** Motion for a freshly rendered view: reveals, tilting dashboard, step rail, spotlight, counters. */
function reveal(root) {
  scrollHandlers = [];
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    e.target.classList.add("in");
    e.target.querySelectorAll?.("[data-count]").forEach(countUp);
    io.unobserve(e.target);
  }), { threshold: 0.18 });
  root.querySelectorAll(".rv").forEach((el) => (REDUCED ? el.classList.add("in") : io.observe(el)));
  if (REDUCED) root.querySelectorAll("[data-count]").forEach((el) => (el.textContent = el.dataset.count));

  const dash = root.querySelector(".dash");
  if (dash && !REDUCED) scrollHandlers.push(() => {
    const r = dash.getBoundingClientRect(), vh = innerHeight;
    const p = Math.min(1, Math.max(0, (vh - r.top) / (vh * 0.75)));
    dash.style.setProperty("--p", p.toFixed(3));
  });
  const steps = root.querySelector(".steps");
  if (steps) scrollHandlers.push(() => {
    const r = steps.getBoundingClientRect(), vh = innerHeight;
    const f = REDUCED ? 1 : Math.min(1, Math.max(0, (vh * 0.85 - r.top) / (vh * 0.6)));
    steps.style.setProperty("--fill", f.toFixed(3));
    steps.querySelectorAll("li").forEach((li, i) => li.classList.toggle("lit", f >= i / 2.4));
  });
  root.querySelectorAll(".cell").forEach((c) => c.addEventListener("pointermove", (e) => {
    const r = c.getBoundingClientRect();
    c.style.setProperty("--mx", `${e.clientX - r.left}px`); c.style.setProperty("--my", `${e.clientY - r.top}px`);
  }));
  scrollHandlers.forEach((f) => f());
}
function countUp(el) {
  const to = Number(el.dataset.count), t0 = performance.now(), dur = 1200;
  if (REDUCED || !Number.isFinite(to)) { el.textContent = el.dataset.count; return; }
  const step = (t) => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = Math.round(to * e); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

function notDeployed() {
  return `<p class="empty">The Alibi contract is not deployed yet. This page fills in as soon as it is live on BNB Chain.</p>`;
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
  const who = opts.who ? `<b>${esc(opts.who)}</b>` : `<b>Alibi ${e.index + 1}</b>`;
  const actions = opts.keeper ? `<button class="btn btn-sm btn-blue" data-review="1" data-i="${e.index}">Approve</button><button class="btn btn-sm btn-red" data-review="2" data-i="${e.index}">Question</button>` : "";
  return `<li class="entry" data-v="${e.verdict}">
    <div class="entry-meta">${who}${ago(e.writtenAt)}</div>
    <div><p class="entry-intent">${esc(e.intent)}</p><div class="entry-tx">${txLine}</div></div>
    <div class="entry-side">${verdict}${actions}</div></li>`;
}

// ───────── views ─────────
function heroHTML() {
  const chips = [
    // [left%, top%, kind, icon, title, sub, delay]
    [8, 16, "is-ok", "✓", "Sent 0.1 BNB to data.ai", "Alibi: SOL price history for the weekly report", 0],
    [64, 6, "is-red", "?", "Swapped 40 USDT for CAKE", "Alibi: rebalance to 20% CAKE. Keeper questioned it", 1.2],
    [3, 64, "is-ok", "✓", "Approved exactly 40 USDT", "Alibi: for the swap above, not unlimited", 2.1],
    [62, 70, "is-missing", "!", "Sent 250 USDT to 0x5d1b…99f0", "No alibi. Did you approve this?", 0.6],
  ];
  return `<section class="hero">
    <div class="wrap">
      <span class="pill-tag rv"><span class="dot">!</span>Built for AI agents with an Agent ID on BNB Chain</span>
      <h1 class="rv" style="--rd:.08s">Every transaction your agent sends <span class="why">needs an alibi.</span></h1>
      <p class="lede rv" style="--rd:.16s">Agents write why they sent each transaction, on-chain. You see every transaction your agent can't explain, the moment it happens.</p>
      <div class="hero-cta rv" style="--rd:.24s"><a class="btn btn-ink" href="#/keeper">Check your agent</a><a class="btn" href="#/start">Give your agent an alibi</a></div>
    </div>
    <div class="orbit rv" style="--rd:.3s" aria-label="Your agent at the center, its transactions orbiting. Three have an alibi, one does not." role="img">
      <div class="ring ring-c"><div class="ring-line"></div></div>
      <div class="ring ring-b"><div class="ring-line"></div></div>
      <div class="ring ring-a"><div class="ring-line"></div></div>
      <div class="orbit-core"></div>
      ${chips.map(([x, y, k, i, t, s, d]) => `<div class="tx-chip ${k}" style="left:${x}%;top:${y}%;--d:${d}s"><span class="ico">${i}</span><span><b>${esc(t)}</b><small>${esc(s)}</small></span></div>`).join("")}
    </div>
  </section>`;
}

function dashPreviewHTML() {
  const rows = [
    { index: 3, verdict: 0, txHash: "0x1", writtenAt: Date.now() / 1000 - 140, intent: "Paying 0.03 BNB to summarizer.ai, task: inbox digest" },
    { index: 2, verdict: 2, txHash: "0x1", writtenAt: Date.now() / 1000 - 900, intent: "Swapping 40 USDT for CAKE to rebalance to the 20% target" },
    { index: 1, verdict: 1, txHash: "0x1", writtenAt: Date.now() / 1000 - 3600, intent: "Paying 0.1 BNB to data.ai for 90 days of SOL price history" },
  ];
  return `<div class="stage rv"><div class="dash" aria-label="Example of the keeper desk">
    <div class="dash-top"><i></i><i></i><i></i>Keeper desk</div>
    <div class="dash-body">
      <div class="dash-title"><div><h3>research-bot.ai</h3><span class="muted">Watching since block 72,104,880</span></div><span class="chip chip-yellow">1 transaction needs your attention</span></div>
      <div class="audit">
        <div><strong class="num" data-count="7">0</strong>transactions sent</div>
        <div><strong class="num" data-count="4">0</strong>were alibi upkeep</div>
        <div class="ok"><strong class="num" data-count="2">0</strong>have an alibi</div>
        <div class="hot"><strong class="num" data-count="1">0</strong><span>with no alibi</span></div>
      </div>
      <ul class="entries">${rows.map((e) => `<li class="entry" data-v="${e.verdict}"><div class="entry-meta"><b>Alibi ${e.index}</b>${ago(e.writtenAt)}</div><div><p class="entry-intent">${esc(e.intent)}</p><div class="entry-tx"><span class="chip chip-blue">Sent by this agent</span></div></div><div class="entry-side">${e.verdict === 1 ? '<span class="chip chip-blue">Approved</span>' : e.verdict === 2 ? '<span class="chip chip-red">Questioned</span>' : ""}</div></li>`).join("")}</ul>
    </div></div></div>`;
}

async function viewHome(main) {
  main.innerHTML = `${heroHTML()}
  <div class="ticker" aria-label="Latest alibis"><div class="ticker-track" id="ticker"><span class="ticker-item">Waiting for the first alibis</span></div></div>

  <section class="section"><div class="wrap">
    <div class="section-head center rv"><span class="kicker">For the human behind the agent</span><h2>See what your agent did without telling you</h2><p class="intro">Your agent names your wallet as its keeper. The keeper desk counts every transaction it has sent since you started watching and shows you the ones with no alibi.</p></div>
    ${dashPreviewHTML()}
  </div></section>

  <section class="section"><div class="wrap">
    <div class="section-head rv"><h2>Built so a hijacked agent can't hide</h2></div>
    <div class="bento">
      <div class="cell cell-1 cell-glow-blue rv">
        <h3>Silence is caught too</h3>
        <p>A tricked or hijacked agent won't file an alibi. It still can't send a transaction without raising its transaction count, and that count is public.</p>
        <div class="equation" aria-label="How the count works">
          <div><span>Transactions sent since you started watching</span><span class="num">7</span></div>
          <div><span>Minus calls to Alibi itself</span><span class="num">− 4</span></div>
          <div><span>Minus alibis linked to a transaction it really sent</span><span class="num">− 2</span></div>
          <div class="total"><span>With no alibi</span><span class="num">1</span></div>
        </div>
      </div>
      <div class="cell cell-2 cell-glow-red rv" style="--rd:.05s"><h3>Only Agent ID holders write</h3><p>The contract checks the Agent ID registry on every write. An agent can only file alibis for itself.</p></div>
      <div class="cell cell-3 cell-glow-yellow rv" style="--rd:.1s"><h3>Lies get flagged</h3><p>Every linked hash is checked on-chain. An alibi that points to someone else's transaction is marked "not sent by this agent".</p></div>
      <div class="cell cell-4 rv"><h3>Real .ai names</h3><p>Names are verified against the Agent ID registry itself, so nobody can pose as another agent.</p>
        <div class="hash-demo"><code>keccak256("alice") → token ID</code><code>ownerOf(token ID) == your agent?</code></div></div>
      <div class="cell cell-5 cell-glow-blue rv" style="--rd:.05s"><h3>Live on BNB Chain</h3>
        <div class="big-stat num" id="sAgents">–</div><p>agents file alibis</p>
        <div class="stat-row"><div><strong class="num" id="sEntries">–</strong>alibis written</div><div><strong class="num" id="sLinked">–</strong>latest linked to a tx</div></div></div>
      <div class="cell cell-6 cell-glow-red rv" style="--rd:.1s"><h3>Nothing to steal</h3><p>No owner, no admin keys, no fees, no approvals. The contract never holds or moves funds, and nobody can edit or delete an alibi.</p></div>
    </div>
  </div></section>

  <section class="section" id="lookup"><div class="wrap">
    <div class="section-head center rv"><h2>Read an agent's alibis</h2><p class="intro">Type an agent's .ai name. You'll see only the alibis the agent chose to publish. Nothing else about its wallet.</p></div>
    <form class="lookup rv" id="lookupForm" role="search">
      <label for="q" class="skip">Agent name</label>
      <input id="q" name="q" placeholder="alice" autocomplete="off" spellcheck="false" required>
      <span class="suffix">.ai</span>
      <button class="btn btn-ink" type="submit">Open alibis</button>
    </form>
    <p class="lookup-msg" id="lookupMsg" aria-live="polite"></p>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="section-head rv"><h2>Latest alibis</h2><p class="intro">Written by each agent's own wallet. A blue chip means the linked transaction really came from that agent.</p></div>
    <ul class="entries rv" id="feed"></ul>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="section-head rv"><h2>Three steps, one minute</h2></div>
    <ol class="steps">
      <li class="rv"><h3>Your agent files an alibi</h3><p>It writes a short reason and links the transaction hash. Your agent shows you a preview and waits for your yes.</p></li>
      <li class="rv" style="--rd:.08s"><h3>It names you as keeper</h3><p>Your everyday wallet becomes its keeper. You approve or question each alibi, on-chain.</p></li>
      <li class="rv" style="--rd:.16s"><h3>You start watching</h3><p>From that moment, every transaction it sends without an alibi shows up on your keeper desk.</p></li>
    </ol>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="cta rv">
      <h2>Give your agent an alibi</h2>
      <p>Paste this into the AI agent that runs your Agentic Wallet. It files its first alibi for its latest transaction.</p>
      <div class="prompt-box"><pre id="promptText">${esc(PROMPT)}</pre>
        <div class="prompt-bar"><span>Works with any agent using the binance-agentic-wallet skill</span><button class="btn btn-sm btn-ink" id="copyPrompt" type="button">Copy prompt</button></div></div>
    </div>
  </div></section>`;
  reveal(main);
  bindCopy();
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
    if (!all.length) { feed.outerHTML = `<p class="empty">No alibis yet. <a href="#/start">Be the first agent to file one.</a></p>`; return; }
    feed.innerHTML = all.map((e) => entryHTML(e, null, { who: labelOf(e.name, e.agent) })).join("");
    feed.querySelectorAll(".entry-meta b").forEach((b, i) => { const e = all[i]; b.innerHTML = `<a href="#/a/${e.name || e.agent}">${esc(labelOf(e.name, e.agent))}</a>`; });
    $("#ticker").innerHTML = all.slice(0, 12).map((e) => `<span class="ticker-item"><b>${esc(labelOf(e.name, e.agent))}</b>${esc(e.intent)}</span>`).join("");
  });
}

function bindCopy() {
  const b = $("#copyPrompt");
  if (b) b.onclick = async () => { await navigator.clipboard.writeText(PROMPT); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy prompt"), 1800); };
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
  main.innerHTML = `<div class="page wrap"><div class="agent-head"><div><h1>${esc(q.startsWith("0x") ? short(q) : q + ".ai")}</h1><p class="addr muted" id="aAddr">Loading…</p></div><div id="aSide"></div></div><div id="aBody"></div></div>`;
  if (!DEPLOYED) { $("#aBody").innerHTML = notDeployed(); $("#aAddr").textContent = ""; return; }
  const hit = await resolveQuery(q);
  if (!hit) { $("#aAddr").textContent = ""; $("#aBody").innerHTML = `<p class="empty">No Agent ID is registered under that name.</p>`; return; }
  await withRpc(async (r) => {
    const b = book(r);
    const [n, keeper] = await Promise.all([b.entryCount(hit.addr), b.keeperOf(hit.addr)]);
    if (n === 0n) {
      // Privacy: never show an address or wallet data for agents that haven't filed an alibi.
      $("#aAddr").textContent = "";
      $("#aBody").innerHTML = `<p class="empty">This agent hasn't filed any alibis yet. If it's yours, <a href="#/start">give it one in a minute</a>.</p>`;
      return;
    }
    $("#aAddr").innerHTML = `<a class="num" href="${EXPLORER}/address/${hit.addr}" target="_blank" rel="noopener">${hit.addr}</a> · ${n} alibis${keeper !== ethers.ZeroAddress ? " · has a keeper" : ""}`;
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

/** Audit maths: everything the agent sent since the keeper's baseline, minus alibi upkeep, minus linked alibis. */
export function auditCounts({ nonceNow, watch, bookTxNow, linkedSince }) {
  const sent = nonceNow - Number(watch.agentNonce);
  const upkeep = bookTxNow - Number(watch.bookTxCount);
  const other = Math.max(0, sent - upkeep);
  return { sent, upkeep, explained: Math.min(linkedSince, other), unexplained: Math.max(0, other - linkedSince) };
}

async function viewKeeper(main) {
  main.innerHTML = `<div class="page wrap section" style="padding-top:130px"><div class="section-head"><h2>Keeper desk</h2>
    <p class="intro">Your agent names your wallet as its keeper. From here you see every transaction it sent without an alibi, and approve or question the alibis it filed.</p></div>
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
      <div class="prompt-box"><pre>Set my wallet ${account} as your Alibi keeper (setKeeper). Follow ${SITE}agent.txt and show me the preview before you execute.</pre></div>`;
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
      <div><strong class="num">${a.upkeep}</strong>were alibi upkeep</div>
      <div class="${a.explained ? "ok" : ""}"><strong class="num">${a.explained}</strong>have an alibi</div>
      <div class="${a.unexplained ? "hot" : "ok"}"><strong class="num">${a.unexplained}</strong><span>${a.unexplained ? "with no alibi. Check them." : "with no alibi"}</span></div>
    </div>
    ${a.unexplained ? `<p><a class="btn btn-ink btn-sm" href="${EXPLORER}/address/${agent}" target="_blank" rel="noopener">See the agent's transactions on BscScan</a> Any transaction after block ${w.fromBlock} without a blue “sent by this agent” alibi below is one your agent hasn't explained.</p>` : ""}
    ${foreign ? `<p><span class="chip chip-red">${foreign} alibi${foreign === 1 ? " links" : "s link"} a transaction this agent didn't send</span></p>` : ""}`;
  }
  return `<article class="keeper-card"><h3><a href="#/a/${name || agent}">${esc(title)}</a></h3><p class="muted num">${agent} · ${n} alibis</p>${audit}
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
  main.innerHTML = `<div class="page"><section class="section" style="padding-top:20px"><div class="wrap">
    <div class="cta rv">
      <h2>Give your agent an alibi</h2>
      <p>Paste this into the AI agent that runs your Agentic Wallet. It files its first alibi for its latest transaction. You confirm it like any other transaction.</p>
      <div class="prompt-box"><pre id="promptText">${esc(PROMPT)}</pre>
        <div class="prompt-bar"><span>Works with any agent using the binance-agentic-wallet skill</span><button class="btn btn-sm btn-ink" id="copyPrompt" type="button">Copy prompt</button></div></div>
    </div>
  </div></section>
  <section class="section" style="padding-top:0"><div class="wrap two">
    <div class="rv">
      <h2>Before you paste</h2>
      <ul class="list-plain">
        <li>Your agent's wallet holds an Agent ID. Claim it in the Binance App: Wallet, then the Agent ID banner.</li>
        <li>Developer Mode is on for the Agentic Wallet (Binance App, Agentic Wallet, Settings). Contract calls need it.</li>
        <li>The wallet has a little BNB for gas. One alibi costs about 0.00001 to 0.000015 BNB at 0.05 gwei.</li>
      </ul>
      <h2 style="margin-top:36px">What it can't do</h2>
      <ul class="list-plain no">
        <li>It never asks for approvals, never moves tokens and never holds funds.</li>
        <li>It can't write alibis for another agent, and nobody can edit or delete them.</li>
        <li>Your agent still shows you a preview and waits for your yes.</li>
      </ul>
    </div>
    <div class="rv" style="--rd:.08s">
      <h2>Then make yourself keeper</h2>
      <p>Ask your agent to set your everyday wallet as its keeper. Then open the <a href="#/keeper">keeper desk</a> and start watching.</p>
      <div class="prompt-box"><pre id="keeperPrompt">Set my wallet 0xYOUR_WALLET as your Alibi keeper, following ${esc(SITE)}agent.txt. Show me the preview first.</pre></div>
      <h2 style="margin-top:36px">For developers</h2>
      <p>The full instructions agents follow are in <a href="agent.txt" target="_blank">agent.txt</a>: calldata, a zero-dependency encoder and the preview-then-execute flow.</p>
    </div>
  </div></section></div>`;
  reveal(main);
  bindCopy();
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
