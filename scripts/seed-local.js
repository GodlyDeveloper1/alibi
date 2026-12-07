// Local end-to-end fixture: mock Agent ID, logbook, two agents, a keeper, and an unexplained tx.
const { ethers } = require("hardhat");
async function main() {
  const [deployer, alice, bob, keeper, stranger] = await ethers.getSigners();
  const reg = await (await ethers.getContractFactory("MockAgentID")).deploy();
  const book = await (await ethers.getContractFactory("AgentLogbook")).deploy(await reg.getAddress());
  await reg.claim(alice.address, "alice"); await reg.claim(bob.address, "bob");
  // alice: some history before the logbook exists
  await alice.sendTransaction({ to: stranger.address, value: ethers.parseEther("0.01") });
  const pay = await alice.sendTransaction({ to: stranger.address, value: ethers.parseEther("0.1") });
  await book.connect(alice).write(pay.hash, "paying 0.1 BNB to data.ai for SOL price history, task: weekly report");
  await book.connect(alice).setName("alice");
  await book.connect(alice).setKeeper(keeper.address);
  const nonce = await ethers.provider.getTransactionCount(alice.address);
  await book.connect(keeper).startWatch(alice.address, nonce);
  // after watching: one explained, one unexplained, one intent-then-link, one lie (links bob's tx)
  const t1 = await alice.sendTransaction({ to: stranger.address, value: ethers.parseEther("0.02") });
  await book.connect(alice).write(t1.hash, "tipping research.ai 0.02 BNB for the ETH funding-rate dataset");
  await alice.sendTransaction({ to: stranger.address, value: ethers.parseEther("0.25") }); // unexplained
  await book.connect(alice).write(ethers.ZeroHash, "about to pay 0.03 BNB to summarizer.ai, task: inbox digest");
  const t3 = await alice.sendTransaction({ to: stranger.address, value: ethers.parseEther("0.03") });
  await book.connect(alice).link(2, t3.hash);
  const bt = await bob.sendTransaction({ to: stranger.address, value: ethers.parseEther("0.5") });
  await book.connect(alice).write(bt.hash, "claiming someone else's transaction");
  await book.connect(bob).write(bt.hash, "paid 0.5 BNB to gpu.ai for 2 hours of compute, task: fine-tune");
  console.log(JSON.stringify({ reg: await reg.getAddress(), book: await book.getAddress(), alice: alice.address, keeper: keeper.address }));
}
main().catch((e) => { console.error(e); process.exit(1); });
