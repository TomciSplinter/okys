// Okys front-end logic. No DOM in here, so the same file runs in the browser
// (as window.OkysCore) and under Node for tests.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.OkysCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const ABI = {
    hypeExit: [
      "function requestExit(address recipient, uint256 minPayout) payable returns (uint256)",
      "function quote(uint256 amount) view returns (uint256)",
      "function feeBps() view returns (uint256)",
      "function minAmount() view returns (uint256)",
      "function maxAmount() view returns (uint256)",
      "function paused() view returns (bool)",
      "event ExitRequested(uint256 indexed id, address indexed sender, address indexed recipient, uint256 amount, uint256 payout, uint256 arbMessageId)",
    ],
    hypePool: [
      "function deposit(address receiver) payable returns (uint256)",
      "function withdraw(uint256 shares, address receiver) returns (uint256)",
      "function balanceOf(address) view returns (uint256)",
      "function convertToAssets(uint256 shares) view returns (uint256)",
      "function totalAssets() view returns (uint256)",
      "function idle() view returns (uint256)",
      "function outstanding() view returns (uint256)",
      "function maxOutstanding() view returns (uint256)",
      "function paused() view returns (bool)",
      "function status(bytes32) view returns (uint8)",
      "function exitKey(uint256, address, uint256, uint256) pure returns (bytes32)",
    ],
    tokenExit: [
      "function requestExit(address token, uint256 amount, address recipient, uint256 minPayout) returns (uint256)",
      "function quote(uint256 amount) view returns (uint256)",
      "function feeBps() view returns (uint256)",
      "function paused() view returns (bool)",
      "function bridgeFactory() view returns (address)",
      "event ExitRequested(uint256 indexed id, address indexed token, address indexed recipient, address mirror, address sender, uint256 amount, uint256 payout)",
    ],
    tokenPool: [
      "function deposit(address token, uint256 amount, address receiver) returns (uint256)",
      "function withdraw(address token, uint256 shares, address receiver) returns (uint256)",
      "function sharesOf(address token, address account) view returns (uint256)",
      "function convertToAssets(address token, uint256 shares) view returns (uint256)",
      "function totalAssets(address token) view returns (uint256)",
      "function tokens(address) view returns (uint256 idle, uint256 outstanding, uint256 maxOutstanding, uint256 totalShares, uint256 protocolFees)",
      "function paused() view returns (bool)",
      "function status(bytes32) view returns (uint8)",
      "function exitKey(uint256, address, address, uint256, uint256) pure returns (bytes32)",
    ],
    bridgeFactory: [
      "function expectedL1Mirror(address token) view returns (address)",
      "function l2WalletFor(address token) view returns (address)",
    ],
    erc20: [
      "function symbol() view returns (string)",
      "function decimals() view returns (uint8)",
      "function balanceOf(address) view returns (uint256)",
      "function allowance(address owner, address spender) view returns (uint256)",
      "function approve(address spender, uint256 amount) returns (bool)",
    ],
  };

  const STATUS = ["waiting", "filled", "finalized", "written off"];
  const ZERO = "0x0000000000000000000000000000000000000000";
  const isSet = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a) && a.toLowerCase() !== ZERO;

  /**
   * @param ethers   the ethers v6 library
   * @param config   see web/config.js
   * @param readers  optional { elysium, hyperevm } read providers (tests pass these in)
   */
  function create(ethers, config, readers) {
    const elysium = (readers && readers.elysium) || new ethers.JsonRpcProvider(config.elysium.rpcUrl);
    const hyperevm = (readers && readers.hyperevm) || new ethers.JsonRpcProvider(config.hyperevm.rpcUrl);
    const c = config.contracts || {};
    const has = { hype: isSet(c.hypeExit) && isSet(c.hypePool), token: isSet(c.tokenExit) && isSet(c.tokenPool) };
    const K = (addr, abi, runner) => new ethers.Contract(addr, abi, runner);

    function parseEvent(receipt, address, abi) {
      const iface = new ethers.Interface(abi);
      for (const log of receipt.logs) {
        if (log.address.toLowerCase() !== address.toLowerCase()) continue;
        try {
          const parsed = iface.parseLog(log);
          if (parsed && parsed.name === "ExitRequested") return parsed.args;
        } catch (e) {}
      }
      throw new Error("Exit event not found in the transaction");
    }

    // ------------------------------------------------------------- HYPE

    async function hypeQuote(amount) {
      const exit = K(c.hypeExit, ABI.hypeExit, elysium);
      const pool = K(c.hypePool, ABI.hypePool, hyperevm);
      const [feeBps, min, max, exitPaused, idle, outstanding, cap, poolPaused] = await Promise.all([
        exit.feeBps(), exit.minAmount(), exit.maxAmount(), exit.paused(),
        pool.idle(), pool.outstanding(), pool.maxOutstanding(), pool.paused(),
      ]);
      const fee = (amount * feeBps) / 10000n;
      const payout = amount - fee;
      let problem = null;
      if (exitPaused) problem = "Exits are paused";
      else if (amount < min) problem = "Below the minimum of " + ethers.formatEther(min) + " HYPE";
      else if (amount > max) problem = "Above the maximum of " + ethers.formatEther(max) + " HYPE";
      // Not a blocker: the exit still completes by the slow route if it is not filled.
      const fastAvailable = !poolPaused && payout <= idle && outstanding + payout <= cap;
      return { amount, fee, payout, feeBps, problem, fastAvailable };
    }

    async function hypeExit(signer, amount, recipient, minPayout) {
      const exit = K(c.hypeExit, ABI.hypeExit, signer);
      const tx = await exit.requestExit(recipient, minPayout, { value: amount });
      const receipt = await tx.wait();
      const a = parseEvent(receipt, c.hypeExit, ABI.hypeExit);
      return { kind: "hype", txHash: receipt.hash, id: a.id.toString(), recipient: a.recipient, amount: a.amount.toString(), payout: a.payout.toString() };
    }

    async function hypePoolInfo(account) {
      const pool = K(c.hypePool, ABI.hypePool, hyperevm);
      const [total, idle, outstanding, cap, paused] = await Promise.all([
        pool.totalAssets(), pool.idle(), pool.outstanding(), pool.maxOutstanding(), pool.paused(),
      ]);
      let shares = 0n, value = 0n;
      if (account) {
        shares = await pool.balanceOf(account);
        value = shares > 0n ? await pool.convertToAssets(shares) : 0n;
      }
      return { total, idle, outstanding, cap, paused, shares, value, symbol: "HYPE", decimals: 18 };
    }

    async function hypeDeposit(signer, amount) {
      const pool = K(c.hypePool, ABI.hypePool, signer);
      return (await pool.deposit(await signer.getAddress(), { value: amount })).wait();
    }

    // Withdraw `assets` worth of the LP position (or everything if it rounds to all shares).
    async function hypeWithdraw(signer, assets) {
      const me = await signer.getAddress();
      const pool = K(c.hypePool, ABI.hypePool, signer);
      const shares = await pool.balanceOf(me);
      const value = await pool.convertToAssets(shares);
      const burn = assets >= value ? shares : (shares * assets) / value;
      return (await pool.withdraw(burn, me)).wait();
    }

    // ------------------------------------------------------------ tokens

    // Look up an Elysium token: metadata, its HyperEVM mirror, and whether it is bridgeable.
    async function tokenInfo(tokenAddress, account) {
      if (!isSet(tokenAddress)) throw new Error("Not a token address");
      const exit = K(c.tokenExit, ABI.tokenExit, elysium);
      const factory = K(await exit.bridgeFactory(), ABI.bridgeFactory, elysium);
      const token = K(tokenAddress, ABI.erc20, elysium);
      const [symbol, decimals, wallet, mirror] = await Promise.all([
        token.symbol(), token.decimals(), factory.l2WalletFor(tokenAddress), factory.expectedL1Mirror(tokenAddress),
      ]);
      const balance = account ? await token.balanceOf(account) : 0n;
      return { address: tokenAddress, symbol, decimals: Number(decimals), wallet, mirror, bridgeable: isSet(wallet) && isSet(mirror), balance };
    }

    async function tokenQuote(info, amount) {
      const exit = K(c.tokenExit, ABI.tokenExit, elysium);
      const pool = K(c.tokenPool, ABI.tokenPool, hyperevm);
      const [feeBps, exitPaused, poolPaused] = await Promise.all([exit.feeBps(), exit.paused(), pool.paused()]);
      const fee = (amount * feeBps) / 10000n;
      const payout = amount - fee;
      let problem = null;
      if (!info.bridgeable) problem = "This token has not been set up on the mirror bridge";
      else if (exitPaused) problem = "Exits are paused";
      else if (amount > info.balance) problem = "More than your balance";
      else if (payout === 0n) problem = "Amount too small";
      let fastAvailable = false;
      if (info.bridgeable) {
        const s = await pool.tokens(info.mirror);
        fastAvailable = !poolPaused && payout <= s.idle && s.outstanding + payout <= s.maxOutstanding;
      }
      return { amount, fee, payout, feeBps, problem, fastAvailable };
    }

    // Approves exactly `amount` if needed, then requests the exit. `onStep` reports progress.
    async function tokenExit(signer, info, amount, recipient, minPayout, onStep) {
      const me = await signer.getAddress();
      const token = K(info.address, ABI.erc20, signer);
      if ((await token.allowance(me, c.tokenExit)) < amount) {
        if (onStep) onStep("approve");
        await (await token.approve(c.tokenExit, amount)).wait();
      }
      if (onStep) onStep("exit");
      const exit = K(c.tokenExit, ABI.tokenExit, signer);
      const receipt = await (await exit.requestExit(info.address, amount, recipient, minPayout)).wait();
      const a = parseEvent(receipt, c.tokenExit, ABI.tokenExit);
      return {
        kind: "token", txHash: receipt.hash, id: a.id.toString(), token: a.token, mirror: a.mirror,
        recipient: a.recipient, amount: a.amount.toString(), payout: a.payout.toString(),
        symbol: info.symbol, decimals: info.decimals,
      };
    }

    // `mirror` is the token's address on HyperEVM.
    async function tokenPoolInfo(mirror, account) {
      if (!isSet(mirror)) throw new Error("Not a token address");
      const pool = K(c.tokenPool, ABI.tokenPool, hyperevm);
      const erc = K(mirror, ABI.erc20, hyperevm);
      const [s, total, paused, symbol, decimals] = await Promise.all([
        pool.tokens(mirror), pool.totalAssets(mirror), pool.paused(), erc.symbol(), erc.decimals(),
      ]);
      let shares = 0n, value = 0n, balance = 0n;
      if (account) {
        [shares, balance] = await Promise.all([pool.sharesOf(mirror, account), erc.balanceOf(account)]);
        value = shares > 0n ? await pool.convertToAssets(mirror, shares) : 0n;
      }
      return {
        mirror, total, idle: s.idle, outstanding: s.outstanding, cap: s.maxOutstanding, enabled: s.maxOutstanding > 0n,
        paused, shares, value, balance, symbol, decimals: Number(decimals),
      };
    }

    async function tokenDeposit(signer, mirror, amount, onStep) {
      const me = await signer.getAddress();
      const erc = K(mirror, ABI.erc20, signer);
      if ((await erc.allowance(me, c.tokenPool)) < amount) {
        if (onStep) onStep("approve");
        await (await erc.approve(c.tokenPool, amount)).wait();
      }
      if (onStep) onStep("deposit");
      return (await K(c.tokenPool, ABI.tokenPool, signer).deposit(mirror, amount, me)).wait();
    }

    async function tokenWithdraw(signer, mirror, assets) {
      const me = await signer.getAddress();
      const pool = K(c.tokenPool, ABI.tokenPool, signer);
      const shares = await pool.sharesOf(mirror, me);
      const value = await pool.convertToAssets(mirror, shares);
      const burn = assets >= value ? shares : (shares * assets) / value;
      return (await pool.withdraw(mirror, burn, me)).wait();
    }

    // -------------------------------------------------------------- both

    // Where an exit stands on HyperEVM: "waiting" | "filled" | "finalized" | "written off".
    async function exitStatus(x) {
      if (x.kind === "hype") {
        const pool = K(c.hypePool, ABI.hypePool, hyperevm);
        const key = await pool.exitKey(x.id, x.recipient, x.amount, x.payout);
        return STATUS[Number(await pool.status(key))];
      }
      const pool = K(c.tokenPool, ABI.tokenPool, hyperevm);
      const key = await pool.exitKey(x.id, x.mirror, x.recipient, x.amount, x.payout);
      return STATUS[Number(await pool.status(key))];
    }

    return {
      has, elysium, hyperevm,
      hypeQuote, hypeExit, hypePoolInfo, hypeDeposit, hypeWithdraw,
      tokenInfo, tokenQuote, tokenExit, tokenPoolInfo, tokenDeposit, tokenWithdraw,
      exitStatus,
    };
  }

  return { create, ABI, isSet };
});
