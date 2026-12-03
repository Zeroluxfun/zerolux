// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title  QuantumGuard: an owner for an agent wallet that survives its ordinary key being broken
/// @notice An agent wallet is owned by one address. Usually that is an ordinary key, and whoever
///         holds the key can take everything at once. A computer that can break such keys (a large
///         quantum computer is the known way) would make every one of those wallets takeable.
///
///         This contract is put in between. It owns the wallet, and it answers to two keys:
///
///         - the CONTROLLER, an ordinary key. It can do anything the owner can, but never at
///           once: it queues a call, waits out `delay`, then runs it.
///         - the RECOVERY KEY, a hash-based one-time signature key (Lamport, over keccak256).
///           Nothing known breaks it short of breaking the hash. It can cancel everything the
///           controller has queued, name a new controller, and act without waiting.
///
///         So a stolen or broken controller key gets a thief a queue and a wait, in public, and
///         the recovery key ends it. Losing the controller key loses nothing: the recovery key
///         names a new one. Losing the recovery key loses nothing either: the controller can
///         still do everything after the delay, including moving the wallet to a new guard.
///         Only losing both loses the wallet, as losing the one key does today.
///
///         What it does not do: it does not make payments post-quantum (the chain and the coin
///         check ordinary signatures), and it protects nothing unless someone watches the queue
///         and holds the recovery key somewhere the controller key is not.
///
/// @dev    Recovery signatures. The public key is 256 pairs of hashes; the contract keeps only
///         the hash of all 512 (`recoveryKey`). To sign a 256-bit digest the holder reveals, for
///         each bit, the secret behind the hash chosen by that bit, and supplies the other hash
///         of the pair. A key signs ONE message, ever: every recovery call carries the next key
///         inside the signed message and the contract moves to it, so a revealed key is dead the
///         moment it is used. Each signed message names this chain, this contract, the key's
///         number and the exact action, so it cannot be replayed anywhere else or reordered.
///         `recoverExecute` uses the key up even when the call it carries fails, so a failed call
///         never leaves the holder needing to sign again with the same key. A recovery
///         transaction that reverts as a whole (too little gas, a refused argument) leaves the
///         key current with its signature public: that same message can be sent again, and the
///         holder must never sign a DIFFERENT message with that key (the tool keeps a journal
///         and refuses). Two signatures from one key begin to give the key away.
///
///         One seed, one guard. Every guard has its own public `salt`, and the tool derives a
///         guard's keys from the seed AND the salt, so two guards made from one seed share no
///         secrets. (Without that, each guard's first signature would reveal a different half of
///         the same key, and a few guards would be enough to forge one.)
///
///         This contract signs nothing. It does not implement ERC-1271, on purpose: a contract
///         signature would let the controller key approve token spending for the guard at once
///         (`permit`), past the wait. A site that wants the owner's signature reads `controller`
///         and checks an ordinary signature from it; such a signature is only as strong as that key.
contract QuantumGuard {
    uint32 public constant MIN_DELAY = 6 hours;
    uint32 public constant MAX_DELAY = 30 days;
    uint256 public constant GRACE = 14 days; // a queued call that is ready lapses if not run within this

    bytes32 public immutable salt; // public, random, one per guard: mixed into every recovery key of this guard
    address public controller;
    bytes32 public recoveryKey; // keccak256 of the 512 hashes of the current one-time key
    uint64 public keyNumber; // how many recovery keys have been used; the current key is this number
    uint32 public delay;
    uint64 public epoch; // raised by the recovery key: every call queued under an older epoch is void
    uint64 public queued; // a counter, so the same call can be queued twice

    mapping(bytes32 => uint256) public readyAt; // id of a queued call => when it may run; 0 if none

    bytes32 private constant DOMAIN = keccak256("ZeroLux.QuantumGuard.v1");
    bytes32 public constant K_CONTROLLER = keccak256("setController");
    bytes32 public constant K_CANCEL = keccak256("cancelAll");
    bytes32 public constant K_EXECUTE = keccak256("execute");
    bytes32 public constant K_DELAY = keccak256("setDelay");
    bytes32 public constant K_ROLL = keccak256("roll");

    event Queued(bytes32 indexed id, address indexed target, uint256 value, bytes data, uint256 readyAt, uint64 epoch, uint64 n);
    event Ran(bytes32 indexed id, address indexed target, uint256 value, bytes data);
    event Cancelled(bytes32 indexed id);
    event AllCancelled(uint64 newEpoch);
    event ControllerSet(address indexed controller);
    event DelaySet(uint32 delay);
    event RecoveryKeySet(uint64 indexed keyNumber, bytes32 key);
    event RecoveryRan(address indexed target, uint256 value, bytes data, bool ok);

    error NotController();
    error NotSelf();
    error BadDelay();
    error BadKey();
    error BadSignature();
    error NothingQueued();
    error NotReady();
    error Lapsed();
    error CallFailed(bytes reason);
    error ZeroAddress();
    error LowGas();

    constructor(address controller_, bytes32 recoveryKey_, uint32 delay_, bytes32 salt_) {
        if (controller_ == address(0)) revert ZeroAddress();
        if (recoveryKey_ == bytes32(0) || salt_ == bytes32(0)) revert BadKey();
        salt = salt_;
        if (delay_ < MIN_DELAY || delay_ > MAX_DELAY) revert BadDelay();
        controller = controller_;
        recoveryKey = recoveryKey_;
        delay = delay_;
        emit ControllerSet(controller_);
        emit DelaySet(delay_);
        emit RecoveryKeySet(0, recoveryKey_);
    }

    receive() external payable {}

    // ---- the controller: everything, after a wait ----

    function callId(address target, uint256 value, bytes calldata data, uint64 epoch_, uint64 n) public pure returns (bytes32) {
        return keccak256(abi.encode(target, value, keccak256(data), epoch_, n));
    }

    /// @notice Queue a call. It may run once `delay` has passed, unless it is cancelled first.
    function queue(address target, uint256 value, bytes calldata data) external returns (bytes32 id, uint64 n) {
        if (msg.sender != controller) revert NotController();
        n = ++queued;
        id = callId(target, value, data, epoch, n);
        uint256 at = block.timestamp + delay;
        readyAt[id] = at;
        emit Queued(id, target, value, data, at, epoch, n);
    }

    /// @notice Run a queued call. `n` is the number `queue` gave it.
    function run(address target, uint256 value, bytes calldata data, uint64 n) external returns (bytes memory) {
        if (msg.sender != controller) revert NotController();
        bytes32 id = callId(target, value, data, epoch, n); // a call queued under an older epoch has another id
        uint256 at = readyAt[id];
        if (at == 0) revert NothingQueued();
        if (block.timestamp < at) revert NotReady();
        if (block.timestamp > at + GRACE) revert Lapsed();
        delete readyAt[id];
        emit Ran(id, target, value, data);
        (bool ok, bytes memory out) = target.call{value: value}(data);
        if (!ok) revert CallFailed(out);
        return out;
    }

    /// @notice The controller takes back one call it queued.
    function cancel(address target, uint256 value, bytes calldata data, uint64 n) external {
        if (msg.sender != controller) revert NotController();
        bytes32 id = callId(target, value, data, epoch, n);
        if (readyAt[id] == 0) revert NothingQueued();
        delete readyAt[id];
        emit Cancelled(id);
    }

    /// @notice Change the wait. Only this contract can call it, so the controller must queue it
    ///         and wait out the old delay first; the recovery key can do it at once.
    function setDelay(uint32 delay_) external {
        if (msg.sender != address(this)) revert NotSelf();
        _setDelay(delay_);
    }

    // ---- the recovery key: at once, one key per call ----

    /// @notice Name a new controller and void everything the old one queued.
    function recoverController(address newController, bytes32 nextKey, bytes32[512] calldata sig) external {
        if (newController == address(0)) revert ZeroAddress();
        _spend(K_CONTROLLER, keccak256(abi.encode(newController)), nextKey, sig);
        controller = newController;
        emit ControllerSet(newController);
        emit AllCancelled(++epoch);
    }

    /// @notice Void everything the controller has queued.
    function recoverCancelAll(bytes32 nextKey, bytes32[512] calldata sig) external {
        _spend(K_CANCEL, bytes32(0), nextKey, sig);
        emit AllCancelled(++epoch);
    }

    /// @notice Make one call at once, with no wait. The key is used up whether or not the call
    ///         succeeds; `ok` says which. `minGas` is signed with the rest: the call is not
    ///         attempted with less, so nobody can carry this transaction with too little gas
    ///         and burn the key on a call that was starved.
    function recoverExecute(address target, uint256 value, bytes calldata data, uint256 minGas, bytes32 nextKey, bytes32[512] calldata sig)
        external
        returns (bool ok, bytes memory out)
    {
        _spend(K_EXECUTE, _executePayload(target, value, data, minGas), nextKey, sig);
        if (gasleft() < (minGas * 64) / 63 + 10_000) revert LowGas(); // (the whole transaction reverts: the key is kept)
        (ok, out) = target.call{value: value}(data);
        emit RecoveryRan(target, value, data, ok);
    }

    function _executePayload(address target, uint256 value, bytes calldata data, uint256 minGas) private pure returns (bytes32) {
        return keccak256(abi.encode(target, value, keccak256(data), minGas));
    }

    /// @notice Change the wait at once. Everything already queued is voided too, since it was
    ///         queued under the old wait.
    function recoverSetDelay(uint32 delay_, bytes32 nextKey, bytes32[512] calldata sig) external {
        if (delay_ < MIN_DELAY || delay_ > MAX_DELAY) revert BadDelay();
        _spend(K_DELAY, keccak256(abi.encode(delay_)), nextKey, sig);
        _setDelay(delay_);
        emit AllCancelled(++epoch);
    }

    /// @notice Move to the next recovery key and do nothing else (to retire a key that may have leaked).
    function recoverRoll(bytes32 nextKey, bytes32[512] calldata sig) external {
        _spend(K_ROLL, bytes32(0), nextKey, sig);
    }

    /// @notice The digest the current recovery key must sign for an action.
    function recoveryDigest(bytes32 kind, bytes32 payload, bytes32 nextKey) public view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN, block.chainid, address(this), keyNumber, kind, payload, nextKey));
    }

    /// @dev Checks a one-time signature over this action and moves to the next key. `sig` holds,
    ///      for bit i of the digest (most significant first), the revealed secret at [2i] and the
    ///      other hash of the pair at [2i+1].
    function _spend(bytes32 kind, bytes32 payload, bytes32 nextKey, bytes32[512] calldata sig) private {
        if (nextKey == bytes32(0) || nextKey == recoveryKey) revert BadKey();
        bytes32 digest = recoveryDigest(kind, payload, nextKey);
        bytes32[512] memory pub;
        for (uint256 i = 0; i < 256; i++) {
            bytes32 opened = keccak256(abi.encodePacked(sig[2 * i]));
            if ((uint256(digest) >> (255 - i)) & 1 == 0) {
                pub[2 * i] = opened;
                pub[2 * i + 1] = sig[2 * i + 1];
            } else {
                pub[2 * i] = sig[2 * i + 1];
                pub[2 * i + 1] = opened;
            }
        }
        if (keccak256(abi.encodePacked(pub)) != recoveryKey) revert BadSignature();
        recoveryKey = nextKey;
        emit RecoveryKeySet(++keyNumber, nextKey);
    }

    function _setDelay(uint32 delay_) private {
        if (delay_ < MIN_DELAY || delay_ > MAX_DELAY) revert BadDelay();
        delay = delay_;
        emit DelaySet(delay_);
    }
}
