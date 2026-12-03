#!/usr/bin/env node
// Put an agent wallet behind a QuantumGuard, and use its recovery key. Every step is one command.
//
//   RPC_URL=...                         the chain to talk to (Robinhood Chain)
//   OWNER_KEY=0x...                     the ordinary key: pays gas, becomes the guard's controller
//   GUARD_SEED_FILE=./guard-seed.txt    where the recovery seed lives (made by `seed`; keep it OFFLINE afterwards).
//                                       Beside it the tool keeps <file>.journal: what each key has signed. Keep them together.
//
//   node guard-cli.js seed                                   make a recovery seed (never printed)
//   node guard-cli.js deploy [hours]                         deploy your guard; the wait defaults to 24 hours (6 to 720)
//   node guard-cli.js adopt <guard> <wallet>                 hand an agent wallet to the guard (uses one recovery key)
//   node guard-cli.js status <guard>
//   node guard-cli.js queue <guard> withdraw <wallet> <token> <to> <amount>     ordinary key: ask, then wait
//   node guard-cli.js run   <guard> withdraw <wallet> <token> <to> <amount> <n> ordinary key: after the wait
//   node guard-cli.js recover <guard> controller <newAddress>                   recovery key: new ordinary key, queue voided
//   node guard-cli.js recover <guard> cancel                                    recovery key: void the queue
//   node guard-cli.js recover <guard> withdraw <wallet> <token> <to> <amount>   recovery key: money out at once
//   node guard-cli.js recover <guard> release <wallet> <newOwner>               recovery key: hand the wallet on
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, encodeFunctionData, parseAbi, getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { decodeEventLog } from 'viem';
import { newSeed, newSalt, keyHash, recovery, recoveryDigest, verify, guardAbi } from './guard.js';
import { GUARD_BYTECODE } from './guard-bytecode.js';

const walletAbi = parseAbi(['function owner() view returns (address)', 'function pendingOwner() view returns (address)', 'function transferOwnership(address to)', 'function acceptOwnership()', 'function withdraw(address token, address to, uint256 amount)']);
const [cmd, ...a] = process.argv.slice(2), seedFile = process.env.GUARD_SEED_FILE || './guard-seed.txt';
const stop = (m) => { console.log(m); process.exit(1); };
const seed = () => { if (!existsSync(seedFile)) stop('No recovery seed at ' + seedFile + '. Run `seed` first, or set GUARD_SEED_FILE.'); return readFileSync(seedFile, 'utf8').trim(); };

if (cmd === 'seed') {
  if (existsSync(seedFile)) stop('There is already a seed at ' + seedFile + '. It was not replaced: a guard made with it would be lost.');
  writeFileSync(seedFile, newSeed() + '\n', { mode: 0o600 });
  console.log('Recovery seed written to ' + seedFile + ' (not shown).');
  console.log('After `deploy` and `adopt`, move this file offline, apart from your ordinary key. Whoever has it controls the guard at once.');
  process.exit(0);
}
if (!process.env.RPC_URL) stop('Set RPC_URL.');
const transport = http(process.env.RPC_URL), pub = createPublicClient({ transport }), chainId = await pub.getChainId();
const signer = () => { const k = (process.env.OWNER_KEY || '').trim(); if (!k) stop('Set OWNER_KEY (it pays the gas). Nothing was sent.'); return createWalletClient({ account: privateKeyToAccount(k), transport, chain: { id: chainId, name: 'chain', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [process.env.RPC_URL] } } } }); };
const read = (guard, functionName, args = []) => pub.readContract({ address: guard, abi: guardAbi, functionName, args });
const sent = async (hash) => { const r = await pub.waitForTransactionReceipt({ hash }); if (r.status !== 'success') stop('That transaction failed: ' + hash); return r; };
const call = { withdraw: ([wallet, token, to, amount]) => ({ target: getAddress(wallet), data: encodeFunctionData({ abi: walletAbi, functionName: 'withdraw', args: [getAddress(token), getAddress(to), BigInt(amount)] }) }) };
// The journal: what each key of each guard has been asked to sign. A one-time key that signs two different messages
// starts to give itself away, so a second, different message for the same key is refused here, before it is signed.
const journalFile = seedFile + '.journal';
const journal = () => (existsSync(journalFile) ? JSON.parse(readFileSync(journalFile, 'utf8')) : {});
function claim(guard, keyNumber, digest, what) {
  const j = journal(), k = chainId + ':' + guard.toLowerCase() + ':' + keyNumber, had = j[k];
  if (had && had.digest !== digest) stop('Key ' + keyNumber + ' of this guard has already signed something else (' + had.what + ', ' + had.at + ') that the chain has not taken.\nSigning a second message with it would start to give the key away. Send that one again with the same command, or wait for it. Nothing was signed.');
  if (!had) { j[k] = { digest, what, at: new Date().toISOString() }; writeFileSync(journalFile, JSON.stringify(j, null, 1) + '\n', { mode: 0o600 }); }
}
// One recovery call: checked against the guard and the journal, tried without a signature, then signed and sent.
async function recover(guard, kind, args, fn, fnArgs) {
  const s = seed(), [salt, keyNumber, current] = await Promise.all(['salt', 'keyNumber', 'recoveryKey'].map((f) => read(guard, f))), at = { chainId, guard, salt, keyNumber };
  if (current !== keyHash(s, salt, Number(keyNumber))) stop('This seed is not the recovery seed of that guard (key ' + keyNumber + ' does not match). Nothing was signed or sent.');
  const w = signer();
  // A call the guard would make is tried first as the guard, with no signature in it, so one that would fail is
  // caught before any secret leaves this machine.
  if (kind === 'execute') { try { await pub.call({ account: guard, to: args.target, data: args.data, value: args.value || 0n }); } catch { await new Promise((r) => setTimeout(r, 4000)); try { await pub.call({ account: guard, to: args.target, data: args.data, value: args.value || 0n }); } catch (e) { stop('The guard\'s call would fail (' + String(e.shortMessage || e.message).slice(0, 160) + '). Nothing was signed or sent.'); } } }
  claim(guard, keyNumber, recoveryDigest(s, at, kind, args).digest, process.argv.slice(2).join(' '));
  const r = recovery(s, at, kind, args);
  if (!verify(current, r.digest, r.signature)) stop('The signature did not check. Nothing was sent.');
  const receipt = await sent(await w.writeContract({ address: guard, abi: guardAbi, functionName: fn, args: [...fnArgs, r.nextKey, r.signature], gas: 3_000_000n + BigInt(args.minGas || 0) }));
  if (kind === 'execute') {
    const ran = receipt.logs.map((l) => { try { return decodeEventLog({ abi: guardAbi, data: l.data, topics: l.topics }); } catch { return null; } }).find((e) => e?.eventName === 'RecoveryRan');
    if (!ran?.args.ok) stop('The recovery key was used, but the call it carried FAILED inside the guard. Nothing was moved. Check the wallet and try again (the next key is ready).');
  }
  return receipt;
}
const MIN_GAS = 400_000n; // what a wallet call is given at least; signed with the call

if (cmd === 'deploy') {
  const hours = Number(a[0] || 24), w = signer();
  if (!(hours >= 6 && hours <= 720)) stop('The wait must be between 6 and 720 hours.');
  const salt = newSalt(); // fresh for every guard, kept by the guard in public: two guards from one seed share no secrets
  const r = await sent(await w.deployContract({ abi: guardAbi, bytecode: GUARD_BYTECODE, args: [w.account.address, keyHash(seed(), salt, 0), Math.round(hours * 3600), salt] }));
  console.log('Guard deployed at ' + r.contractAddress + '\n  controller ' + w.account.address + ', wait ' + hours + ' hours. Next: adopt ' + r.contractAddress + ' <agent wallet>');
} else if (cmd === 'adopt') {
  const guard = getAddress(a[0]), wallet = getAddress(a[1]), w = signer();
  if ((await pub.readContract({ address: wallet, abi: walletAbi, functionName: 'owner' })) === guard) stop('That wallet is already owned by this guard.');
  if ((await read(guard, 'controller')) !== w.account.address) stop('OWNER_KEY is not this guard\'s controller. Nothing was sent.');
  // The offer, unless it is already standing. Then wait until this connection can see it: a read made straight after
  // a transaction can come from a node that has not caught up, and the guard's acceptance would look as if it failed.
  const offered = async () => (await pub.readContract({ address: wallet, abi: walletAbi, functionName: 'pendingOwner' }).catch(() => null)) === guard;
  if (!(await offered())) await sent(await w.writeContract({ address: wallet, abi: walletAbi, functionName: 'transferOwnership', args: [guard] }));
  for (let i = 0; i < 30 && !(await offered()); i++) await new Promise((r) => setTimeout(r, 2000));
  if (!(await offered())) stop('The offer to the guard is not visible on the chain yet. Nothing was signed. Run adopt again in a minute.');
  // The guard accepts with its recovery key, at once. That also proves the seed works before anything depends on it.
  const data = encodeFunctionData({ abi: walletAbi, functionName: 'acceptOwnership' });
  await recover(guard, 'execute', { target: wallet, value: 0n, data, minGas: MIN_GAS }, 'recoverExecute', [wallet, 0n, data, MIN_GAS]);
  const owner = await pub.readContract({ address: wallet, abi: walletAbi, functionName: 'owner' });
  console.log(owner === guard ? 'Done. ' + wallet + ' is now owned by the guard ' + guard + '. Move the seed file offline.' : 'The wallet did not change hands (its owner is ' + owner + '). The offer stands: run adopt again.');
} else if (cmd === 'status') {
  const guard = getAddress(a[0]);
  const [controller, delay, keyNumber, epoch] = await Promise.all(['controller', 'delay', 'keyNumber', 'epoch'].map((f) => read(guard, f)));
  console.log('Guard ' + guard + '\n  controller (ordinary key): ' + controller + '\n  wait: ' + Number(delay) / 3600 + ' hours\n  recovery keys used: ' + keyNumber + '\n  times the queue was voided: ' + epoch);
  if (existsSync(seedFile)) console.log('  the seed at ' + seedFile + (keyHash(seed(), await read(guard, 'salt'), Number(keyNumber)) === (await read(guard, 'recoveryKey')) ? ' IS' : ' is NOT') + ' this guard\'s recovery seed');
} else if (cmd === 'queue' || cmd === 'run') {
  const guard = getAddress(a[0]), make = call[a[1]]; if (!make) stop('Only `withdraw` is built in.');
  const c = make(a.slice(2)), w = signer();
  if (cmd === 'queue') {
    const { result } = await pub.simulateContract({ account: w.account, address: guard, abi: guardAbi, functionName: 'queue', args: [c.target, 0n, c.data] });
    await sent(await w.writeContract({ address: guard, abi: guardAbi, functionName: 'queue', args: [c.target, 0n, c.data] }));
    console.log('Queued as number ' + result[1] + '. It may run after ' + new Date((Number((await pub.getBlock()).timestamp) + Number(await read(guard, 'delay'))) * 1000).toISOString() + ':\n  run ' + a.join(' ') + ' ' + result[1]);
  } else { await sent(await w.writeContract({ address: guard, abi: guardAbi, functionName: 'run', args: [c.target, 0n, c.data, BigInt(a.at(-1))] })); console.log('Ran.'); }
} else if (cmd === 'recover') {
  const guard = getAddress(a[0]), what = a[1];
  if (what === 'controller') { await recover(guard, 'setController', { controller: a[2] }, 'recoverController', [getAddress(a[2])]); console.log('The controller is now ' + getAddress(a[2]) + '. Everything the old one queued is void.'); }
  else if (what === 'cancel') { await recover(guard, 'cancelAll', {}, 'recoverCancelAll', []); console.log('Everything queued is void.'); }
  else if (what === 'withdraw' || what === 'release') {
    const c = what === 'withdraw' ? call.withdraw(a.slice(2)) : { target: getAddress(a[2]), data: encodeFunctionData({ abi: walletAbi, functionName: 'transferOwnership', args: [getAddress(a[3])] }) };
    await recover(guard, 'execute', { target: c.target, value: 0n, data: c.data, minGas: MIN_GAS }, 'recoverExecute', [c.target, 0n, c.data, MIN_GAS]);
    console.log(what === 'withdraw' ? 'Sent.' : 'The wallet is offered to ' + getAddress(a[3]) + '; it becomes theirs when they call acceptOwnership.');
  } else stop('recover <guard> controller <address> | cancel | withdraw <wallet> <token> <to> <amount> | release <wallet> <newOwner>');
  console.log('Recovery keys used so far: ' + (await read(guard, 'keyNumber')));
} else stop('Commands: seed, deploy, adopt, status, queue, run, recover. See the top of this file.');
