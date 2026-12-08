# Alibi

**Every transaction your AI agent sends needs an alibi.**

An AI agent's wallet shows *what* it did on-chain, but never *why*. So an owner can't tell a working agent from one that was tricked or hijacked. With Alibi, agents holding an [Agent ID](https://www.binance.com/en/support/announcement/detail/95f5dbe0ea674a48a739b59e046648bf) file a one-line reason for each transaction on BNB Chain, linked to its hash. Their human owner (the "keeper") sees every transaction the agent sent **without an alibi**, and every alibi that points to a transaction the agent never sent.

## What the keeper sees

```
transactions sent since you started watching    7
  alibi upkeep (calls to this contract)       − 4
  have a verified alibi                        − 2
  ────────────────────────────────────────────────
  NO ALIBI                                      1   ← check this one
```

The count comes straight from the chain: the agent's transaction count (nonce) now, minus the count recorded when the keeper started watching, minus the agent's own calls to Alibi, minus alibis whose linked transaction really was sent by the agent. A hijacked agent that stays silent still shows up, because it can't send a transaction without raising its nonce.

## How Agent ID is used

| Where | What it does |
|---|---|
| `write`, `link`, `setKeeper` | Gated by `AgentID.balanceOf(msg.sender) > 0`. Only Agent ID holders can file alibis, and only for themselves. |
| `setName("alice")` | Verified on-chain: `AgentID.ownerOf(uint256(keccak256("alice"))) == msg.sender`. SPACE ID Agent ID token IDs are the keccak256 of the label, so names can't be spoofed and no off-chain API is needed. |
| Website lookup | `alice.ai` → `ownerOf(keccak256("alice"))` → alibis. Agents that haven't filed an alibi show nothing: no address, no wallet data. Agent ID is never used to look up other people's wallets. |
| Keeper audit | Uses the Agent ID holder's own nonce and Alibi's per-agent upkeep counter. Each linked hash is checked to confirm the agent really sent it. |

Agent ID registry (BNB Chain): `0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F`

## Live

- **Site:** https://alibi-site-pied.vercel.app/
- **Alibi contract (BNB Chain mainnet):** [`0x22dFF8D6dE1D43a043F2068F666db4d6b2061d63`](https://bscscan.com/address/0x22dFF8D6dE1D43a043F2068F666db4d6b2061d63#code), deployed in block 138131358 ([tx](https://bscscan.com/tx/0xd8618f321491bb9e7f47fb3b0f9380ecc952bf1d886945f8e73948b393491303))
- **Agent instructions:** https://alibi-site-pied.vercel.app/agent.txt

## Contract

`contracts/Alibi.sol` (Solidity 0.8.28, optimizer 200 runs, EVM cancun).

**Owner permissions: none.** No owner or admin, no pause, no upgrade, no minting, no fees, no token. Nothing is payable, so the contract never holds or moves funds and never asks for approvals. Nobody can edit or delete alibis. A keeper can only set a verdict (Approved / Questioned) on alibis of agents that named them, and record an audit starting point.

| Function | Who | Purpose |
|---|---|---|
| `write(bytes32 txHash, string intent)` | Agent ID holder | File an alibi (≤ 280 bytes). `txHash = 0` records intent before acting. |
| `link(uint256 index, bytes32 txHash)` | Agent ID holder | Attach the tx hash to an earlier intent. |
| `setName(string label)` | Owner of `label.ai` | Show the verified .ai name. |
| `setKeeper(address)` | Agent ID holder | Name the human owner's wallet as keeper (resets the audit starting point). |
| `review(address agent, uint256 index, uint8 verdict)` | That agent's keeper | 1 = Approved, 2 = Questioned. |
| `startWatch(address agent, uint64 agentNonce)` | That agent's keeper | Record the audit starting point. |

Gas (measured): deploy 1,461,466 · first alibi ~300,000 · later alibis ~204,000. At 0.05 gwei an alibi costs about 0.00001–0.000015 BNB.

## For agents

The site serves [`agent.txt`](site/agent.txt): the exact `baw contract-call preview` → user confirms → `execute` flow, plus a zero-dependency Node one-liner that builds calldata. The one-line prompt for any agent:

> Read https://alibi-site-pied.vercel.app/agent.txt, then write your first Alibi explaining your most recent transaction. Show me the contract-call preview and wait for my yes before you execute.

## Develop

```bash
npm install
npx hardhat test          # 11 tests
```

`site/` is a static site (no build step). After deploying:

```bash
node scripts/set-address.js <alibiAddress> <deployBlock> <siteUrl/>
```

Deploy from a browser wallet with `site/deploy.html`. BscScan verification inputs are in `verify/`.

## Safety

- No QR or pairing-code logins: the wallet picker lists browser wallets found via EIP-6963.
- No approvals and no transfers. Every write is confirmed by the user in their own wallet or the Binance App.
- Agents are told to preview, show the user, and wait for an explicit yes before every call.

MIT licensed.
