// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title HarnessRules
/// @notice Spending money for AI agents. An owner opens a "pouch" for an agent key with a daily budget,
/// a cap per payment, a list of allowed payees and an approval line. The owner's funds never sit here:
/// the owner approves this contract for exactly the budget they want, and each payment the agent makes
/// inside the rules is pulled from the owner's wallet at that moment.
/// Payments above the approval line are queued and only go out when the owner approves them.
/// No admin, no fee, no upgrade. One token (USDG), fixed at deployment, and a hard daily cap per pouch.
contract HarnessRules {
    struct Pouch {
        address owner;
        address agent;
        uint96 daily;      // max spent per UTC day, token units
        uint96 perPay;     // max per payment
        uint96 askAbove;   // payments above this wait for the owner
        uint96 spentToday; // includes queued requests until they are approved or dropped
        uint32 day;        // UTC day number spentToday belongs to
        bool paused;
    }

    struct Request {
        uint64 pouchId;
        address to;
        uint96 amount;
        uint32 day;
        bool open;
    }

    IERC20 public immutable token;
    uint96 public immutable maxDaily; // hard cap per pouch until an external audit

    Pouch[] internal pouches;
    Request[] internal requests;
    mapping(uint256 => mapping(address => bool)) public isPayee;

    event Opened(uint256 indexed pouchId, address indexed owner, address indexed agent);
    event RulesSet(uint256 indexed pouchId, uint96 daily, uint96 perPay, uint96 askAbove);
    event PayeeSet(uint256 indexed pouchId, address indexed payee, bool allowed);
    event AgentSet(uint256 indexed pouchId, address indexed agent);
    event Paused(uint256 indexed pouchId, bool paused);
    event Paid(uint256 indexed pouchId, address indexed to, uint256 amount, uint256 requestId, bytes32 memo);
    event Requested(uint256 indexed pouchId, uint256 indexed requestId, address indexed to, uint256 amount, bytes32 memo);
    event Dropped(uint256 indexed pouchId, uint256 indexed requestId);

    error NotOwner();
    error NotAgent();
    error PouchPaused();
    error NotPayee();
    error ZeroAmount();
    error OverPerPayment();
    error OverDaily();
    error AboveApprovalLine();
    error BadRules();
    error NotOpen();
    error TransferFailed();

    constructor(IERC20 token_, uint96 maxDaily_) {
        token = token_;
        maxDaily = maxDaily_;
    }

    // ---------------- owner ----------------

    function open(address agent, uint96 daily, uint96 perPay, uint96 askAbove, address[] calldata payees) external returns (uint256 id) {
        _checkRules(daily, perPay, askAbove);
        id = pouches.length;
        pouches.push(Pouch(msg.sender, agent, daily, perPay, askAbove, 0, _today(), false));
        emit Opened(id, msg.sender, agent);
        emit RulesSet(id, daily, perPay, askAbove);
        for (uint256 i; i < payees.length; i++) {
            isPayee[id][payees[i]] = true;
            emit PayeeSet(id, payees[i], true);
        }
    }

    function setRules(uint256 id, uint96 daily, uint96 perPay, uint96 askAbove) external {
        Pouch storage p = _owned(id);
        _checkRules(daily, perPay, askAbove);
        p.daily = daily;
        p.perPay = perPay;
        p.askAbove = askAbove;
        emit RulesSet(id, daily, perPay, askAbove);
    }

    function setPayee(uint256 id, address payee, bool allowed) external {
        _owned(id);
        isPayee[id][payee] = allowed;
        emit PayeeSet(id, payee, allowed);
    }

    /// @notice Replace (or revoke, with address(0)) the agent key.
    function setAgent(uint256 id, address agent) external {
        _owned(id).agent = agent;
        emit AgentSet(id, agent);
    }

    function setPaused(uint256 id, bool paused) external {
        _owned(id).paused = paused;
        emit Paused(id, paused);
    }

    /// @notice Send a queued request. The payee must still be allowed and the pouch not paused.
    function approve(uint256 requestId) external {
        Request storage r = requests[requestId];
        if (!r.open) revert NotOpen();
        Pouch storage p = _owned(r.pouchId);
        if (p.paused) revert PouchPaused();
        if (!isPayee[r.pouchId][r.to]) revert NotPayee();
        r.open = false; // the amount was already counted against that day's budget when it was queued
        _send(p.owner, r.to, r.amount);
        emit Paid(r.pouchId, r.to, r.amount, requestId, bytes32(0));
    }

    function drop(uint256 requestId) external {
        Request storage r = requests[requestId];
        if (!r.open) revert NotOpen();
        Pouch storage p = _owned(r.pouchId);
        r.open = false;
        if (r.day == p.day && p.spentToday >= r.amount) p.spentToday -= r.amount; // give the budget back the same day
        emit Dropped(r.pouchId, requestId);
    }

    // ---------------- agent ----------------

    /// @notice Pay inside every rule. Reverts with the rule that refused it.
    function pay(uint256 id, address to, uint96 amount, bytes32 memo) external {
        Pouch storage p = _agentOf(id);
        _check(p, id, to, amount);
        if (amount > p.askAbove) revert AboveApprovalLine();
        p.spentToday += amount;
        _send(p.owner, to, amount);
        emit Paid(id, to, amount, type(uint256).max, memo);
    }

    /// @notice Ask for a payment above the approval line. It counts against today's budget until dropped.
    function request(uint256 id, address to, uint96 amount, bytes32 memo) external returns (uint256 requestId) {
        Pouch storage p = _agentOf(id);
        _check(p, id, to, amount);
        p.spentToday += amount;
        requestId = requests.length;
        requests.push(Request(uint64(id), to, amount, p.day, true));
        emit Requested(id, requestId, to, amount, memo);
    }

    // ---------------- views ----------------

    function pouch(uint256 id) external view returns (Pouch memory p, uint96 leftToday) {
        p = pouches[id];
        uint96 spent = p.day == _today() ? p.spentToday : 0;
        leftToday = p.daily > spent ? p.daily - spent : 0;
    }

    function requestOf(uint256 requestId) external view returns (Request memory) {
        return requests[requestId];
    }

    function pouchCount() external view returns (uint256) { return pouches.length; }
    function requestCount() external view returns (uint256) { return requests.length; }

    // ---------------- internal ----------------

    function _check(Pouch storage p, uint256 id, address to, uint96 amount) internal {
        if (p.paused) revert PouchPaused();
        if (!isPayee[id][to]) revert NotPayee();
        if (amount == 0) revert ZeroAmount();
        if (amount > p.perPay) revert OverPerPayment();
        uint32 today = _today();
        if (p.day != today) { p.day = today; p.spentToday = 0; }
        if (uint256(p.spentToday) + amount > p.daily) revert OverDaily();
    }

    function _checkRules(uint96 daily, uint96 perPay, uint96 askAbove) internal view {
        if (daily == 0 || daily > maxDaily || perPay == 0 || perPay > daily || askAbove > perPay) revert BadRules();
    }

    function _owned(uint256 id) internal view returns (Pouch storage p) {
        p = pouches[id];
        if (p.owner != msg.sender) revert NotOwner();
    }

    function _agentOf(uint256 id) internal view returns (Pouch storage p) {
        p = pouches[id];
        if (p.agent != msg.sender || p.agent == address(0)) revert NotAgent();
    }

    function _send(address from, address to, uint256 amount) internal {
        (bool ok, bytes memory ret) = address(token).call(abi.encodeCall(IERC20.transferFrom, (from, to, amount)));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
    }

    function _today() internal view returns (uint32) {
        return uint32(block.timestamp / 1 days);
    }
}
