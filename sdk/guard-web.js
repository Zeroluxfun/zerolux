// What the Guard page (public/guard.html) needs in the browser: the same key tool as sdk/guard.js, the compiled
// contract, and the few encoders it uses. Bundled into public/guardlib.js with:
//   npx esbuild sdk/guard-web.js --bundle --format=esm --minify --target=es2022 --outfile=public/guardlib.js
// test/guard.test.mjs checks that the bundle derives the same keys and signatures as sdk/guard.js.
export { newSeed, newSalt, keyHash, digest, sign, verify, recovery, recoveryDigest, guardAbi, KIND, MIN_DELAY, MAX_DELAY } from './guard.js';
export { GUARD_BYTECODE } from './guard-bytecode.js';
export { encodeFunctionData, encodeDeployData, decodeEventLog, parseAbi, getAddress, isAddress } from 'viem';
