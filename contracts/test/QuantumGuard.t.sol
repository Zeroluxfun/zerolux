// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import "forge-std/Test.sol";
import {QuantumGuard} from "../src/QuantumGuard.sol";
import {AgentWalletV4} from "../src/AgentWalletV4.sol";
import {V4Base} from "./V4.t.sol";

contract Vault {
    address public owner;
    address public pendingOwner;
    uint256 public taken;
    constructor(address o) { owner = o; }
    function withdraw(uint256 amount) external { require(msg.sender == owner, "not owner"); taken += amount; }
    function transferOwnership(address to) external { require(msg.sender == owner, "not owner"); pendingOwner = to; }
    function acceptOwnership() external { require(msg.sender == pendingOwner, "not pending"); owner = msg.sender; pendingOwner = address(0); }
    function boom() external pure { revert("boom"); }
}

/// The keys the way the owner's tool derives them (sdk/guard.js), so the two can be compared.
abstract contract Keys is Test {
    bytes32 constant DOMAIN = keccak256("ZeroLux.QuantumGuard.v1");
    bytes32 constant SALT = keccak256("this guard's public salt");
    function secretOf(bytes32 seed, uint64 n, uint16 i) internal pure returns (bytes32) { return secretAt(seed, SALT, n, i); }
    function secretAt(bytes32 seed, bytes32 salt, uint64 n, uint16 i) internal pure returns (bytes32) { return keccak256(abi.encode(DOMAIN, seed, salt, n, i)); }
    function keyHash(bytes32 seed, uint64 n) internal pure returns (bytes32) {
        bytes32[512] memory pub;
        for (uint16 i = 0; i < 512; i++) pub[i] = keccak256(abi.encodePacked(secretOf(seed, n, i)));
        return keccak256(abi.encodePacked(pub));
    }
    function signWith(bytes32 seed, uint64 n, bytes32 digest) internal pure returns (bytes32[512] memory sig) {
        for (uint16 i = 0; i < 256; i++) {
            uint16 bit = uint16((uint256(digest) >> (255 - i)) & 1);
            sig[2 * i] = secretOf(seed, n, 2 * i + bit);
            sig[2 * i + 1] = keccak256(abi.encodePacked(secretOf(seed, n, 2 * i + (1 - bit))));
        }
    }
}

contract QuantumGuardTest is Keys {
    QuantumGuard g;
    Vault v;
    bytes32 seed = keccak256("an owner's offline seed");
    uint256 ctrlKey = 0xA11CE;
    address ctrl;
    address thief = address(0xBAD);
    uint32 constant DELAY = 2 days;

    function setUp() public {
        ctrl = vm.addr(ctrlKey);
        g = new QuantumGuard(ctrl, keyHash(seed, 0), DELAY, SALT);
        v = new Vault(address(g));
    }

    function _sig(bytes32 kind, bytes32 payload) internal view returns (bytes32 next, bytes32[512] memory sig) {
        uint64 n = g.keyNumber();
        next = keyHash(seed, n + 1);
        sig = signWith(seed, n, g.recoveryDigest(kind, payload, next));
    }

    function test_constructorBounds() public {
        vm.expectRevert(QuantumGuard.BadDelay.selector); new QuantumGuard(ctrl, bytes32(uint256(1)), 6 hours - 1, SALT);
        vm.expectRevert(QuantumGuard.BadDelay.selector); new QuantumGuard(ctrl, bytes32(uint256(1)), 31 days, SALT);
        vm.expectRevert(QuantumGuard.BadKey.selector); new QuantumGuard(ctrl, bytes32(0), DELAY, SALT);
        vm.expectRevert(QuantumGuard.BadKey.selector); new QuantumGuard(ctrl, bytes32(uint256(1)), DELAY, bytes32(0));
        vm.expectRevert(QuantumGuard.ZeroAddress.selector); new QuantumGuard(address(0), bytes32(uint256(1)), DELAY, SALT);
    }

    function test_controllerMustWait() public {
        bytes memory data = abi.encodeCall(Vault.withdraw, (5));
        vm.prank(thief); vm.expectRevert(QuantumGuard.NotController.selector); g.queue(address(v), 0, data);
        vm.prank(ctrl); (, uint64 n) = g.queue(address(v), 0, data);
        vm.prank(ctrl); vm.expectRevert(QuantumGuard.NotReady.selector); g.run(address(v), 0, data, n);
        vm.warp(block.timestamp + DELAY - 1);
        vm.prank(ctrl); vm.expectRevert(QuantumGuard.NotReady.selector); g.run(address(v), 0, data, n);
        vm.warp(block.timestamp + 1);
        vm.prank(thief); vm.expectRevert(QuantumGuard.NotController.selector); g.run(address(v), 0, data, n);
        vm.prank(ctrl); g.run(address(v), 0, data, n);
        assertEq(v.taken(), 5);
        vm.prank(ctrl); vm.expectRevert(QuantumGuard.NothingQueued.selector); g.run(address(v), 0, data, n); // once only
    }

    function test_runNeedsTheExactCall_andLapses() public {
        bytes memory data = abi.encodeCall(Vault.withdraw, (5));
        vm.prank(ctrl); (, uint64 n) = g.queue(address(v), 0, data);
        vm.warp(block.timestamp + DELAY);
        vm.prank(ctrl); vm.expectRevert(QuantumGuard.NothingQueued.selector); g.run(address(v), 0, abi.encodeCall(Vault.withdraw, (500)), n);
        vm.prank(ctrl); vm.expectRevert(QuantumGuard.NothingQueued.selector); g.run(address(v), 0, data, n + 1);
        vm.warp(block.timestamp + 14 days + 1);
        vm.prank(ctrl); vm.expectRevert(QuantumGuard.Lapsed.selector); g.run(address(v), 0, data, n);
    }

    function test_failedCallReverts_andStaysQueued() public {
        bytes memory data = abi.encodeCall(Vault.boom, ());
        vm.prank(ctrl); (bytes32 id, uint64 n) = g.queue(address(v), 0, data);
        vm.warp(block.timestamp + DELAY);
        vm.prank(ctrl); vm.expectRevert(); g.run(address(v), 0, data, n);
        assertGt(g.readyAt(id), 0);
    }

    function test_controllerCancelsItsOwn() public {
        bytes memory data = abi.encodeCall(Vault.withdraw, (5));
        vm.prank(ctrl); (bytes32 id, uint64 n) = g.queue(address(v), 0, data);
        vm.prank(thief); vm.expectRevert(QuantumGuard.NotController.selector); g.cancel(address(v), 0, data, n);
        vm.prank(ctrl); g.cancel(address(v), 0, data, n);
        assertEq(g.readyAt(id), 0);
    }

    /// The whole point: a thief with the ordinary key queues a withdrawal; the recovery key voids it and names a new key.
    function test_recoveryBeatsAStolenController() public {
        bytes memory steal = abi.encodeCall(Vault.withdraw, (1000));
        vm.prank(ctrl); (, uint64 n) = g.queue(address(v), 0, steal); // the thief, holding the broken key
        address fresh = address(0xF4E5);
        (bytes32 next, bytes32[512] memory sig) = _sig(g.K_CONTROLLER(), keccak256(abi.encode(fresh)));
        vm.prank(address(0x1234)); g.recoverController(fresh, next, sig); // anyone may carry it
        assertEq(g.controller(), fresh); assertEq(g.keyNumber(), 1); assertEq(g.recoveryKey(), next); assertEq(g.epoch(), 1);
        vm.warp(block.timestamp + DELAY);
        vm.prank(ctrl); vm.expectRevert(QuantumGuard.NotController.selector); g.run(address(v), 0, steal, n);
        vm.prank(fresh); vm.expectRevert(QuantumGuard.NothingQueued.selector); g.run(address(v), 0, steal, n); // void for the new one too
        assertEq(v.taken(), 0);
    }

    function test_aUsedSignatureIsDead() public {
        address fresh = address(0xF4E5);
        (bytes32 next, bytes32[512] memory sig) = _sig(g.K_CONTROLLER(), keccak256(abi.encode(fresh)));
        g.recoverController(fresh, next, sig);
        // Sent again as it was, it names the key that is already current; with any other next key it no longer fits.
        vm.expectRevert(QuantumGuard.BadKey.selector); g.recoverController(fresh, next, sig);
        vm.expectRevert(QuantumGuard.BadSignature.selector); g.recoverController(fresh, keyHash(seed, 2), sig);
        vm.expectRevert(QuantumGuard.BadSignature.selector); g.recoverController(thief, keyHash(seed, 2), sig);
    }

    function test_signatureBindsEveryPart() public {
        address fresh = address(0xF4E5);
        (bytes32 next, bytes32[512] memory sig) = _sig(g.K_CONTROLLER(), keccak256(abi.encode(fresh)));
        vm.expectRevert(QuantumGuard.BadSignature.selector); g.recoverController(thief, next, sig); // another controller
        vm.expectRevert(QuantumGuard.BadSignature.selector); g.recoverController(fresh, keccak256("thief's key"), sig); // another next key
        vm.expectRevert(QuantumGuard.BadSignature.selector); g.recoverCancelAll(next, sig); // another action
        QuantumGuard other = new QuantumGuard(ctrl, keyHash(seed, 0), DELAY, SALT); // a copy of this guard, key and all (the tool never makes one)
        vm.expectRevert(QuantumGuard.BadSignature.selector); other.recoverController(fresh, next, sig);
        vm.chainId(999); // the same guard on another chain
        vm.expectRevert(QuantumGuard.BadSignature.selector); g.recoverController(fresh, next, sig);
        vm.chainId(31337);
        sig[7] = bytes32(uint256(sig[7]) ^ 1); // one bit of one word
        vm.expectRevert(QuantumGuard.BadSignature.selector); g.recoverController(fresh, next, sig);
    }

    function test_nextKeyMustBeNew() public {
        bytes32 cur = g.recoveryKey();
        bytes32[512] memory sig = signWith(seed, 0, g.recoveryDigest(g.K_ROLL(), bytes32(0), cur));
        vm.expectRevert(QuantumGuard.BadKey.selector); g.recoverRoll(cur, sig);
        vm.expectRevert(QuantumGuard.BadKey.selector); g.recoverRoll(bytes32(0), sig);
    }

    function test_recoverExecute_actsAtOnce_andUsesTheKeyEvenWhenTheCallFails() public {
        bytes memory data = abi.encodeCall(Vault.withdraw, (7));
        (bytes32 next, bytes32[512] memory sig) = _sig(g.K_EXECUTE(), keccak256(abi.encode(address(v), uint256(0), keccak256(data), uint256(50_000))));
        (bool ok,) = g.recoverExecute(address(v), 0, data, 50_000, next, sig);
        assertTrue(ok); assertEq(v.taken(), 7); assertEq(g.keyNumber(), 1);
        bytes memory bad = abi.encodeCall(Vault.boom, ());
        (next, sig) = _sig(g.K_EXECUTE(), keccak256(abi.encode(address(v), uint256(0), keccak256(bad), uint256(50_000))));
        (ok,) = g.recoverExecute(address(v), 0, bad, 50_000, next, sig);
        assertFalse(ok); assertEq(g.keyNumber(), 2); // never left needing to sign twice with one key
    }

    function test_cancelAll_roll_andDelay() public {
        bytes memory data = abi.encodeCall(Vault.withdraw, (5));
        vm.prank(ctrl); (, uint64 n) = g.queue(address(v), 0, data);
        (bytes32 next, bytes32[512] memory sig) = _sig(g.K_CANCEL(), bytes32(0));
        g.recoverCancelAll(next, sig);
        vm.warp(block.timestamp + DELAY);
        vm.prank(ctrl); vm.expectRevert(QuantumGuard.NothingQueued.selector); g.run(address(v), 0, data, n);
        assertEq(g.controller(), ctrl); // the controller keeps its place and can queue again
        (next, sig) = _sig(g.K_ROLL(), bytes32(0));
        g.recoverRoll(next, sig); assertEq(g.keyNumber(), 2);
        vm.prank(ctrl); (, uint64 n2) = g.queue(address(v), 0, data); // queued under the short wait
        (next, sig) = _sig(g.K_DELAY(), keccak256(abi.encode(uint32(7 days))));
        g.recoverSetDelay(7 days, next, sig); assertEq(g.delay(), 7 days);
        vm.warp(block.timestamp + DELAY);
        vm.prank(ctrl); vm.expectRevert(QuantumGuard.NothingQueued.selector); g.run(address(v), 0, data, n2); // a longer wait voids what was queued under the old one
        (next, sig) = _sig(g.K_DELAY(), keccak256(abi.encode(uint32(1 minutes))));
        vm.expectRevert(QuantumGuard.BadDelay.selector); g.recoverSetDelay(1 minutes, next, sig);
        assertEq(g.keyNumber(), 3); // a refused delay did not use the key
    }

    function test_controllerChangesTheDelayOnlyThroughTheQueue() public {
        vm.prank(ctrl); vm.expectRevert(QuantumGuard.NotSelf.selector); g.setDelay(6 hours);
        bytes memory data = abi.encodeCall(QuantumGuard.setDelay, (6 hours));
        vm.prank(ctrl); (, uint64 n) = g.queue(address(g), 0, data);
        vm.warp(block.timestamp + DELAY);
        vm.prank(ctrl); g.run(address(g), 0, data, n);
        assertEq(g.delay(), 6 hours);
    }

    /// Neither key lost loses the wallet: without the recovery key the controller can still move it on, after the wait.
    function test_controllerAloneCanMoveTheWalletOn() public {
        address away = address(0xA4A7);
        bytes memory data = abi.encodeCall(Vault.transferOwnership, (away));
        vm.prank(ctrl); (, uint64 n) = g.queue(address(v), 0, data);
        vm.warp(block.timestamp + DELAY);
        vm.prank(ctrl); g.run(address(v), 0, data, n);
        vm.prank(away); v.acceptOwnership();
        assertEq(v.owner(), away);
    }

    /// Nobody can carry a recovery call with too little gas and burn the key on a starved call.
    function test_recoverExecute_isNotAttemptedWithTooLittleGas() public {
        bytes memory data = abi.encodeCall(Vault.withdraw, (7));
        uint256 minGas = 400_000;
        (bytes32 next, bytes32[512] memory sig) = _sig(g.K_EXECUTE(), keccak256(abi.encode(address(v), uint256(0), keccak256(data), minGas)));
        vm.expectRevert(QuantumGuard.LowGas.selector); g.recoverExecute{gas: 1_000_000}(address(v), 0, data, minGas, next, sig);
        assertEq(g.keyNumber(), 0); // the key is kept
        vm.expectRevert(QuantumGuard.BadSignature.selector); g.recoverExecute(address(v), 0, data, 1, next, sig); // and minGas cannot be lowered by the carrier
        (bool ok,) = g.recoverExecute{gas: 3_000_000}(address(v), 0, data, minGas, next, sig); // the same message, sent properly
        assertTrue(ok); assertEq(v.taken(), 7);
    }

    /// One seed, two guards: their keys share no secret, so signing on one reveals nothing about the other.
    function test_twoGuardsFromOneSeedShareNothing() public pure {
        bytes32 seed_ = keccak256("an owner's offline seed"); bytes32 salt2 = keccak256("another guard's salt");
        for (uint16 i = 0; i < 512; i += 37) assertTrue(secretAt(seed_, SALT, 0, i) != secretAt(seed_, salt2, 0, i));
    }

    /// The guard signs nothing, so the ordinary key cannot approve spending for it past the wait.
    function test_noContractSignatures() public {
        (bool ok,) = address(g).call(abi.encodeWithSelector(0x1626ba7e, bytes32(0), ""));
        assertFalse(ok);
    }

    function test_holdsAndSendsEth() public {
        vm.deal(address(g), 1 ether);
        vm.prank(ctrl); (, uint64 n) = g.queue(address(0xBEEF), 0.4 ether, "");
        vm.warp(block.timestamp + DELAY);
        vm.prank(ctrl); g.run(address(0xBEEF), 0.4 ether, "", n);
        assertEq(address(0xBEEF).balance, 0.4 ether);
    }

    function testFuzz_onlyTheRightSeedSigns(bytes32 otherSeed, address to) public {
        vm.assume(otherSeed != seed && to != address(0));
        bytes32 next = keyHash(otherSeed, 1);
        bytes32[512] memory sig = signWith(otherSeed, 0, g.recoveryDigest(g.K_CONTROLLER(), keccak256(abi.encode(to)), next));
        vm.expectRevert(QuantumGuard.BadSignature.selector); g.recoverController(to, next, sig);
    }

    function test_gasOfARecovery() public {
        (bytes32 next, bytes32[512] memory sig) = _sig(g.K_CANCEL(), bytes32(0));
        uint256 before = gasleft(); g.recoverCancelAll(next, sig);
        emit log_named_uint("gas for one recovery call (without calldata)", before - gasleft());
    }
}

/// A real version 4 agent wallet, made by the real factory, handed to a guard.
contract QuantumGuardWalletTest is V4Base, Keys {
    QuantumGuard g;
    bytes32 seed = keccak256("alice's offline seed");
    uint32 constant DELAY = 1 days;

    function setUp() public override {
        super.setUp();
        g = new QuantumGuard(alice, keyHash(seed, 0), DELAY, SALT);
        vm.prank(alice); wallet.transferOwnership(address(g));
        bytes memory accept = abi.encodeCall(AgentWalletV4.acceptOwnership, ());
        vm.prank(alice); (, uint64 n) = g.queue(address(wallet), 0, accept);
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice); g.run(address(wallet), 0, accept, n);
        usdg.mint(address(wallet), 100e6); // money the owner could withdraw
    }

    function test_theGuardOwnsTheWallet_andTheOldKeyAloneDoesNot() public {
        assertEq(wallet.owner(), address(g));
        vm.prank(alice); vm.expectRevert(AgentWalletV4.NotOwner.selector); wallet.withdraw(address(usdg), alice, 100e6);
    }

    function test_ownerWithdrawsAfterTheWait() public {
        bytes memory data = abi.encodeCall(AgentWalletV4.withdraw, (address(usdg), alice, 100e6));
        vm.prank(alice); (, uint64 n) = g.queue(address(wallet), 0, data);
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice); g.run(address(wallet), 0, data, n);
        assertEq(usdg.balanceOf(alice), 100e6);
    }

    function _rescue(bytes memory data) internal returns (bool ok) {
        bytes32 next = keyHash(seed, 2);
        bytes32 digest = g.recoveryDigest(g.K_EXECUTE(), keccak256(abi.encode(address(wallet), uint256(0), keccak256(data), uint256(200_000))), next);
        bytes32[512] memory sig = signWith(seed, 1, digest);
        (ok,) = g.recoverExecute(address(wallet), 0, data, 200_000, next, sig);
    }

    function test_aThiefWithTheOrdinaryKeyGetsNothing() public {
        bytes memory steal = abi.encodeCall(AgentWalletV4.withdraw, (address(usdg), mallory, 100e6));
        bytes memory takeover = abi.encodeCall(AgentWalletV4.transferOwnership, (mallory));
        vm.startPrank(alice); // mallory, holding alice's broken key
        (, uint64 n1) = g.queue(address(wallet), 0, steal);
        (, uint64 n2) = g.queue(address(wallet), 0, takeover);
        vm.stopPrank();
        // Alice sees the queue and answers with the recovery key: a new ordinary key, and the money out at once.
        address fresh = makeAddr("alice's new key");
        bytes32 next = keyHash(seed, 1);
        g.recoverController(fresh, next, signWith(seed, 0, g.recoveryDigest(g.K_CONTROLLER(), keccak256(abi.encode(fresh)), next)));
        bytes memory rescue = abi.encodeCall(AgentWalletV4.withdraw, (address(usdg), fresh, 100e6));
        assertTrue(_rescue(rescue));
        vm.warp(block.timestamp + DELAY + 1);
        vm.startPrank(alice);
        vm.expectRevert(QuantumGuard.NotController.selector); g.run(address(wallet), 0, steal, n1);
        vm.expectRevert(QuantumGuard.NotController.selector); g.run(address(wallet), 0, takeover, n2);
        vm.stopPrank();
        assertEq(usdg.balanceOf(mallory), 0); assertEq(usdg.balanceOf(fresh), 100e6); assertEq(wallet.owner(), address(g));
    }
}
