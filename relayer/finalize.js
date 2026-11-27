// Execute a matured Elysium withdrawal on HyperEVM, repaying the pool.
//
//   TX=0x<requestExit tx hash on Elysium> node relayer/finalize.js
//
// NOT YET RUN AGAINST A LIVE CHAIN. It follows the standard Arbitrum Nitro flow
// (L2ToL1Tx event -> NodeInterface.constructOutboxProof -> Outbox.executeTransaction).
// Prove it on testnet before relying on it. Anyone can run this; it needs no special key,
// only a little HYPE on HyperEVM for gas.
const { JsonRpcProvider, Wallet, Contract, Interface } = require("ethers");

const ARB_SYS = "0x0000000000000000000000000000000000000064";
const NODE_INTERFACE = "0x00000000000000000000000000000000000000C8";
const arbSys = new Interface([
  "event L2ToL1Tx(address caller, address indexed destination, uint256 indexed hash, uint256 indexed position, uint256 arbBlockNum, uint256 ethBlockNum, uint256 timestamp, uint256 callvalue, bytes data)",
]);
const OUTBOX_ABI = [
  "function executeTransaction(bytes32[] proof, uint256 index, address l2Sender, address to, uint256 l2Block, uint256 l1Block, uint256 l2Timestamp, uint256 value, bytes data)",
  "function isSpent(uint256 index) view returns (bool)",
];
const NODE_ABI = ["function constructOutboxProof(uint64 size, uint64 leaf) view returns (bytes32 send, bytes32 root, bytes32[] proof)"];
// Confirmation events: classic rollup and BoLD rollup.
const rollup = new Interface([
  "event NodeConfirmed(uint64 indexed nodeNum, bytes32 blockHash, bytes32 sendRoot)",
  "event AssertionConfirmed(bytes32 indexed assertionHash, bytes32 blockHash, bytes32 sendRoot)",
]);

function need(name) {
  if (!process.env[name]) throw new Error(`Missing env var ${name}`);
  return process.env[name];
}

async function main() {
  const elysium = new JsonRpcProvider(need("ELYSIUM_RPC"));
  const hyperevm = new JsonRpcProvider(need("HYPEREVM_RPC"));
  const signer = new Wallet(need("FINALIZER_KEY"), hyperevm);
  const outbox = new Contract(need("OUTBOX"), OUTBOX_ABI, signer);
  const rollupAddress = need("ROLLUP");
  const lookback = Number(process.env.ROLLUP_LOOKBACK_BLOCKS || 100000);

  // 1. The outgoing message created by requestExit.
  const receipt = await elysium.getTransactionReceipt(need("TX"));
  if (!receipt) throw new Error("Transaction not found on Elysium");
  const msgLog = receipt.logs
    .filter((l) => l.address.toLowerCase() === ARB_SYS)
    .map((l) => arbSys.parseLog(l))
    .find((l) => l && l.name === "L2ToL1Tx");
  if (!msgLog) throw new Error("No L2ToL1Tx event in that transaction");
  const m = msgLog.args;

  if (await outbox.isSpent(m.position)) {
    console.log("Already executed.");
    return;
  }

  // 2. The latest Elysium block confirmed on HyperEVM, and how many messages it covers.
  const head = await hyperevm.getBlockNumber();
  const logs = await hyperevm.getLogs({
    address: rollupAddress,
    fromBlock: Math.max(0, head - lookback),
    toBlock: head,
    topics: [[rollup.getEvent("NodeConfirmed").topicHash, rollup.getEvent("AssertionConfirmed").topicHash]],
  });
  if (logs.length === 0) throw new Error("No confirmation found. Raise ROLLUP_LOOKBACK_BLOCKS.");
  const confirmed = rollup.parseLog(logs[logs.length - 1]).args;
  const l2Block = await elysium.send("eth_getBlockByHash", [confirmed.blockHash, false]);
  if (!l2Block || l2Block.sendCount === undefined) throw new Error("Elysium RPC did not return sendCount for the confirmed block");
  const sendCount = BigInt(l2Block.sendCount);

  if (m.position >= sendCount) {
    console.log(`Not ready: message ${m.position}, confirmed up to ${sendCount}. Try again later.`);
    return;
  }

  // 3. Prove and execute.
  const nodeInterface = new Contract(NODE_INTERFACE, NODE_ABI, elysium);
  const { proof } = await nodeInterface.constructOutboxProof(sendCount, m.position);
  const tx = await outbox.executeTransaction(
    [...proof], m.position, m.caller, m.destination, m.arbBlockNum, m.ethBlockNum, m.timestamp, m.callvalue, m.data
  );
  console.log("Submitted:", tx.hash);
  await tx.wait();
  console.log("Executed. The pool has been repaid.");
}

main().catch((e) => { console.error(e); process.exit(1); });
