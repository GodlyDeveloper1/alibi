const { expect } = require("chai");
const { ethers } = require("hardhat");

const ZERO = ethers.ZeroHash;
const h = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));

describe("AgentLogbook", () => {
  let reg, book, agent, other, keeper, stranger;

  beforeEach(async () => {
    [agent, other, keeper, stranger] = await ethers.getSigners();
    reg = await (await ethers.getContractFactory("MockAgentID")).deploy();
    book = await (await ethers.getContractFactory("AgentLogbook")).deploy(await reg.getAddress());
    await reg.claim(agent.address, "alice");
    await reg.claim(other.address, "bob");
  });

  it("only Agent ID holders can write", async () => {
    await expect(book.connect(stranger).write(ZERO, "hi")).to.be.revertedWithCustomError(book, "NotAgentIdHolder");
    await expect(book.connect(agent).write(ZERO, "hi")).to.emit(book, "Written").withArgs(agent.address, 0, ZERO, "hi");
  });

  it("writes to the sender's own logbook only and tracks agents", async () => {
    await book.connect(agent).write(h("tx1"), "paying 0.1 BNB to data.ai for SOL price history, task: weekly report");
    await book.connect(agent).write(ZERO, "second");
    await book.connect(other).write(ZERO, "bob's");
    expect(await book.entryCount(agent.address)).to.equal(2);
    expect(await book.entryCount(other.address)).to.equal(1);
    expect(await book.agentCount()).to.equal(2);
    expect(await book.totalEntries()).to.equal(3);
    expect(await book.getAgents(0, 10)).to.deep.equal([agent.address, other.address]);
    const e = await book.getEntry(agent.address, 0);
    expect(e.txHash).to.equal(h("tx1"));
    expect(e.intent).to.match(/data\.ai/);
  });

  it("validates intent length", async () => {
    await expect(book.connect(agent).write(ZERO, "")).to.be.revertedWithCustomError(book, "EmptyIntent");
    await expect(book.connect(agent).write(ZERO, "x".repeat(281))).to.be.revertedWithCustomError(book, "IntentTooLong");
    await book.connect(agent).write(ZERO, "x".repeat(280));
  });

  it("maps tx hashes to explanations and blocks double explanations", async () => {
    await book.connect(agent).write(h("tx1"), "a");
    expect(await book.explanationOf(agent.address, h("tx1"))).to.deep.equal([true, 0n]);
    expect(await book.explanationOf(agent.address, h("tx2"))).to.deep.equal([false, 0n]);
    expect(await book.explanationOf(other.address, h("tx1"))).to.deep.equal([false, 0n]);
    await expect(book.connect(agent).write(h("tx1"), "b")).to.be.revertedWithCustomError(book, "AlreadyExplained").withArgs(0);
    // another agent may reference the same hash (e.g. counterparty)
    await book.connect(other).write(h("tx1"), "received payment");
  });

  it("intent first, link the tx afterwards", async () => {
    await book.connect(agent).write(ZERO, "about to swap 5 USDT for CAKE, task: rebalance");
    await expect(book.connect(agent).link(0, h("swap"))).to.emit(book, "Linked").withArgs(agent.address, 0, h("swap"));
    expect((await book.getEntry(agent.address, 0)).txHash).to.equal(h("swap"));
    await expect(book.connect(agent).link(0, h("again"))).to.be.revertedWithCustomError(book, "AlreadyLinked");
    await expect(book.connect(agent).link(5, h("x"))).to.be.revertedWithCustomError(book, "NoSuchEntry");
    await book.connect(agent).write(ZERO, "next");
    await expect(book.connect(agent).link(1, ZERO)).to.be.revertedWithCustomError(book, "AlreadyLinked");
    await expect(book.connect(agent).link(1, h("swap"))).to.be.revertedWithCustomError(book, "AlreadyExplained");
    await expect(book.connect(other).link(0, h("y"))).to.be.revertedWithCustomError(book, "NoSuchEntry");
  });

  it("name is verified against the Agent ID registry", async () => {
    await expect(book.connect(agent).setName("bob")).to.be.revertedWithCustomError(book, "NotYourName");
    await expect(book.connect(agent).setName("nobody")).to.be.reverted;
    await expect(book.connect(agent).setName("alice")).to.emit(book, "Named").withArgs(agent.address, "alice");
    expect(await book.nameOf(agent.address)).to.equal("alice");
  });

  it("only the agent's keeper can review", async () => {
    await book.connect(agent).write(ZERO, "a");
    await expect(book.connect(keeper).review(agent.address, 0, 1)).to.be.revertedWithCustomError(book, "NotKeeper");
    await expect(book.connect(stranger).setKeeper(keeper.address)).to.be.revertedWithCustomError(book, "NotAgentIdHolder");
    await book.connect(agent).setKeeper(keeper.address);
    expect(await book.keeperOf(agent.address)).to.equal(keeper.address);
    await expect(book.connect(keeper).review(agent.address, 0, 2)).to.emit(book, "Reviewed").withArgs(agent.address, 0, keeper.address, 2);
    expect((await book.getEntry(agent.address, 0)).verdict).to.equal(2);
    await expect(book.connect(keeper).review(agent.address, 0, 0)).to.be.revertedWithCustomError(book, "BadVerdict");
    await expect(book.connect(keeper).review(agent.address, 9, 1)).to.be.revertedWithCustomError(book, "NoSuchEntry");
    await expect(book.connect(other).review(agent.address, 0, 1)).to.be.revertedWithCustomError(book, "NotKeeper");
    // unset keeper (zero) can never review
    await expect(book.connect(stranger).review(other.address, 0, 1)).to.be.revertedWithCustomError(book, "NotKeeper");
  });

  it("keeper sets an audit baseline; book tx count tracks upkeep", async () => {
    await book.connect(agent).write(ZERO, "a");           // 1
    await book.connect(agent).link(0, h("x"));            // 2
    await book.connect(agent).setName("alice");           // 3
    await expect(book.connect(keeper).startWatch(agent.address, 7)).to.be.revertedWithCustomError(book, "NotKeeper");
    await book.connect(agent).setKeeper(keeper.address);  // 4
    expect(await book.bookTxCount(agent.address)).to.equal(4);
    await expect(book.connect(keeper).startWatch(agent.address, 7)).to.emit(book, "WatchStarted");
    const w = await book.watchOf(agent.address);
    expect(w.agentNonce).to.equal(7);
    expect(w.bookTxCount).to.equal(4);
    // changing keeper resets the watch
    await book.connect(agent).setKeeper(other.address);
    expect((await book.watchOf(agent.address)).fromBlock).to.equal(0);
  });

  it("paginates entries", async () => {
    for (let i = 0; i < 5; i++) await book.connect(agent).write(ZERO, `e${i}`);
    expect((await book.getEntries(agent.address, 3, 10)).map((e) => e.intent)).to.deep.equal(["e3", "e4"]);
    expect(await book.getEntries(agent.address, 9, 2)).to.deep.equal([]);
  });

  it("has no payable or owner surface", async () => {
    const fns = book.interface.fragments.filter((f) => f.type === "function");
    expect(fns.some((f) => f.payable)).to.equal(false);
    expect(fns.some((f) => /owner|pause|withdraw/i.test(f.name) && f.name !== "ownerOf")).to.equal(false);
  });

  it("reports gas for a typical entry", async () => {
    const intent = "paying 0.1 BNB to data.ai for SOL price history, task: weekly report";
    const first = await (await book.connect(agent).write(h("t1"), intent)).wait();
    const second = await (await book.connect(agent).write(h("t2"), intent)).wait();
    const deployGas = (await ethers.provider.getTransactionReceipt(book.deploymentTransaction().hash)).gasUsed;
    console.log(`      deploy gas: ${deployGas}  first write: ${first.gasUsed}  later write: ${second.gasUsed}`);
  });
});
