// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Minimal view of the SPACE ID Agent ID registry on BNB Chain
///         (0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F, ERC-721, non-transferable).
///         Token IDs are uint256(keccak256(label)), e.g. "alice" for alice.ai.
interface IAgentID {
    function balanceOf(address owner) external view returns (uint256);
    function ownerOf(uint256 tokenId) external view returns (address);
}

/// @title Alibi
/// @notice Every transaction an AI agent sends needs an alibi: a short on-chain reason
///         written by the agent itself and linked to the transaction it explains.
///         Only an address holding an Agent ID can write, and only alibis for itself.
///         The agent names one "keeper" (its human owner's wallet) who reviews alibis and
///         counts the agent's transactions that have none.
///
/// OWNER PERMISSIONS: none. There is no owner, no admin, no pause, no upgrade, no fees,
/// no token, and the contract never holds or moves funds. Nothing is payable.
contract Alibi {
    uint256 public constant MAX_INTENT_BYTES = 280;

    enum Verdict { None, Approved, Questioned }

    struct Entry {
        bytes32 txHash;   // transaction this entry explains (0 = intent written before acting)
        uint64 writtenAt; // block timestamp
        Verdict verdict;  // keeper's review
        string intent;    // e.g. "paying 0.1 BNB to data.ai for SOL price history, task: weekly report"
    }

    IAgentID public immutable agentId;

    mapping(address => Entry[]) private _entries;
    /// @dev agent => txHash => entry index + 1 (0 = unexplained)
    mapping(address => mapping(bytes32 => uint256)) private _explained;
    mapping(address => address) public keeperOf;
    /// @dev agent => verified .ai label (without ".ai"), set via setName
    mapping(address => string) public nameOf;

    /// @notice Transactions each agent has sent to this contract (lets keepers separate
    ///         alibi upkeep from the agent's real activity when counting nonces).
    mapping(address => uint256) public bookTxCount;

    /// @notice A keeper's audit starting point for an agent.
    struct Watch {
        uint64 agentNonce;  // agent's transaction count when the keeper started watching
        uint64 bookTxCount; // agent's bookTxCount at that moment
        uint64 fromBlock;   // block when the keeper started watching
    }
    mapping(address => Watch) public watchOf;

    address[] public agents;
    uint256 public totalEntries;

    event Written(address indexed agent, uint256 indexed index, bytes32 indexed txHash, string intent);
    event Linked(address indexed agent, uint256 indexed index, bytes32 indexed txHash);
    event KeeperSet(address indexed agent, address indexed keeper);
    event Named(address indexed agent, string label);
    event WatchStarted(address indexed agent, address indexed keeper, uint64 agentNonce, uint64 fromBlock);
    event Reviewed(address indexed agent, uint256 indexed index, address indexed keeper, Verdict verdict);

    error NotAgentIdHolder();
    error NotYourName();
    error EmptyIntent();
    error IntentTooLong();
    error AlreadyExplained(uint256 index);
    error AlreadyLinked();
    error NoSuchEntry();
    error NotKeeper();
    error BadVerdict();

    constructor(IAgentID agentId_) {
        agentId = agentId_;
    }

    modifier onlyAgent() {
        if (agentId.balanceOf(msg.sender) == 0) revert NotAgentIdHolder();
        _;
    }

    // ───────────────────────────── agent writes ─────────────────────────────

    /// @notice Write an entry. Pass txHash = 0 to record intent BEFORE acting, then link() it.
    function write(bytes32 txHash, string calldata intent) external onlyAgent returns (uint256 index) {
        uint256 len = bytes(intent).length;
        if (len == 0) revert EmptyIntent();
        if (len > MAX_INTENT_BYTES) revert IntentTooLong();

        Entry[] storage book = _entries[msg.sender];
        if (book.length == 0) agents.push(msg.sender);
        index = book.length;
        if (txHash != bytes32(0)) _markExplained(txHash, index);

        unchecked { ++bookTxCount[msg.sender]; }
        book.push(Entry({txHash: txHash, writtenAt: uint64(block.timestamp), verdict: Verdict.None, intent: intent}));
        unchecked { ++totalEntries; }
        emit Written(msg.sender, index, txHash, intent);
    }

    /// @notice Attach the resulting transaction hash to an intent written beforehand.
    function link(uint256 index, bytes32 txHash) external onlyAgent {
        Entry[] storage book = _entries[msg.sender];
        if (index >= book.length) revert NoSuchEntry();
        if (book[index].txHash != bytes32(0) || txHash == bytes32(0)) revert AlreadyLinked();
        _markExplained(txHash, index);
        book[index].txHash = txHash;
        unchecked { ++bookTxCount[msg.sender]; }
        emit Linked(msg.sender, index, txHash);
    }

    /// @notice Name the wallet allowed to review these alibis (usually the human owner). 0 clears it.
    function setKeeper(address keeper) external onlyAgent {
        keeperOf[msg.sender] = keeper;
        delete watchOf[msg.sender];
        unchecked { ++bookTxCount[msg.sender]; }
        emit KeeperSet(msg.sender, keeper);
    }

    /// @notice Show your .ai name on your alibis. Verified on-chain against the Agent ID registry.
    /// @param label the name without ".ai" (e.g. "alice" for alice.ai)
    function setName(string calldata label) external {
        if (agentId.ownerOf(uint256(keccak256(bytes(label)))) != msg.sender) revert NotYourName();
        nameOf[msg.sender] = label;
        unchecked { ++bookTxCount[msg.sender]; }
        emit Named(msg.sender, label);
    }

    // ───────────────────────────── keeper review ─────────────────────────────

    /// @notice The agent's keeper marks an entry Approved or Questioned.
    function review(address agent, uint256 index, Verdict verdict) external {
        if (keeperOf[agent] != msg.sender || msg.sender == address(0)) revert NotKeeper();
        if (verdict == Verdict.None) revert BadVerdict();
        Entry[] storage book = _entries[agent];
        if (index >= book.length) revert NoSuchEntry();
        book[index].verdict = verdict;
        emit Reviewed(agent, index, msg.sender, verdict);
    }

    /// @notice The keeper records the agent's current transaction count (read from any RPC)
    ///         as the audit baseline. From then on, every agent transaction that is neither
    ///         alibi upkeep nor linked to an entry is "unexplained".
    function startWatch(address agent, uint64 agentNonce) external {
        if (keeperOf[agent] != msg.sender || msg.sender == address(0)) revert NotKeeper();
        Watch memory w = Watch({
            agentNonce: agentNonce,
            bookTxCount: uint64(bookTxCount[agent]),
            fromBlock: uint64(block.number)
        });
        watchOf[agent] = w;
        emit WatchStarted(agent, msg.sender, agentNonce, w.fromBlock);
    }

    // ───────────────────────────── views ─────────────────────────────

    function entryCount(address agent) external view returns (uint256) {
        return _entries[agent].length;
    }

    function agentCount() external view returns (uint256) {
        return agents.length;
    }

    function getEntry(address agent, uint256 index) external view returns (Entry memory) {
        if (index >= _entries[agent].length) revert NoSuchEntry();
        return _entries[agent][index];
    }

    /// @notice Entries [start, start+count), clipped to the number of alibis.
    function getEntries(address agent, uint256 start, uint256 count) external view returns (Entry[] memory out) {
        Entry[] storage book = _entries[agent];
        if (start >= book.length) return out;
        uint256 end = start + count > book.length ? book.length : start + count;
        out = new Entry[](end - start);
        for (uint256 i = start; i < end; ++i) out[i - start] = book[i];
    }

    /// @notice Does this agent have an alibi for txHash? Returns (true, index) if so.
    function explanationOf(address agent, bytes32 txHash) external view returns (bool found, uint256 index) {
        uint256 v = _explained[agent][txHash];
        if (v == 0) return (false, 0);
        return (true, v - 1);
    }

    /// @notice Agents in first-write order, [start, start+count).
    function getAgents(uint256 start, uint256 count) external view returns (address[] memory out) {
        if (start >= agents.length) return out;
        uint256 end = start + count > agents.length ? agents.length : start + count;
        out = new address[](end - start);
        for (uint256 i = start; i < end; ++i) out[i - start] = agents[i];
    }

    // ───────────────────────────── internal ─────────────────────────────

    function _markExplained(bytes32 txHash, uint256 index) private {
        uint256 prev = _explained[msg.sender][txHash];
        if (prev != 0) revert AlreadyExplained(prev - 1);
        _explained[msg.sender][txHash] = index + 1;
    }
}
