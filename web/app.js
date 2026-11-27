// Okys front end: wires the page to okys-core.js. All chain logic lives in the core.
(function () {
  const cfg = window.OKYS_CONFIG;
  const core = OkysCore.create(ethers, cfg);
  const $ = (id) => document.getElementById(id);

  const state = {
    account: null, browserProvider: null,
    exitAsset: "hype", exitToken: null, exitQuote: null, busy: false,
    earnAsset: "hype", earnInfo: null,
  };

  // ------------------------------------------------------------ helpers

  function fmt(wei, decimals = 18, places = 4) {
    const s = ethers.formatUnits(wei, decimals);
    const [whole, frac = ""] = s.split(".");
    const trimmed = frac.slice(0, places).replace(/0+$/, "");
    return Number(whole).toLocaleString("en-US") + (trimmed ? "." + trimmed : "");
  }
  function parse(text, decimals = 18) {
    const t = text.trim().replace(",", ".");
    if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
    try { return ethers.parseUnits(t, decimals); } catch (e) { return null; }
  }
  function note(el, text, kind) {
    el.hidden = !text;
    el.textContent = text || "";
    el.className = "note" + (kind ? " " + kind : "");
  }
  function errorText(e) {
    if (e && (e.code === "ACTION_REJECTED" || e.code === 4001)) return "You cancelled the request in your wallet.";
    return (e && (e.shortMessage || e.reason || e.message)) || "Something went wrong.";
  }
  const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  // ------------------------------------------------------------- wallet

  async function connect() {
    if (!window.ethereum) {
      note($("setup"), "No wallet found. Install a browser wallet such as MetaMask or Rabby, then reload.", "bad");
      return;
    }
    try {
      state.browserProvider = new ethers.BrowserProvider(window.ethereum, "any");
      const accounts = await state.browserProvider.send("eth_requestAccounts", []);
      setAccount(accounts[0]);
    } catch (e) { note($("setup"), errorText(e), "bad"); }
  }
  function setAccount(a) {
    state.account = a ? ethers.getAddress(a) : null;
    $("connect").textContent = state.account ? short(state.account) : "Connect wallet";
    refreshExit(); refreshEarn();
  }

  // Make sure the wallet is on the given chain, adding it if the wallet does not know it.
  async function signerOn(chain) {
    const hex = "0x" + chain.chainId.toString(16);
    const current = await state.browserProvider.send("eth_chainId", []);
    if (parseInt(current, 16) !== chain.chainId) {
      try {
        await state.browserProvider.send("wallet_switchEthereumChain", [{ chainId: hex }]);
      } catch (e) {
        if (e && (e.code === 4902 || (e.error && e.error.code === 4902))) {
          await state.browserProvider.send("wallet_addEthereumChain", [{
            chainId: hex, chainName: chain.name, rpcUrls: [chain.rpcUrl],
            nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
            blockExplorerUrls: chain.explorer ? [chain.explorer] : [],
          }]);
        } else throw e;
      }
    }
    return state.browserProvider.getSigner();
  }

  // --------------------------------------------------------------- tabs

  function showTab(which) {
    for (const t of ["exit", "earn"]) {
      $("tab-" + t).setAttribute("aria-selected", String(t === which));
      $("panel-" + t).hidden = t !== which;
    }
    if (which === "earn") refreshEarn();
  }
  function setSeg(prefix, asset) {
    $(prefix + "-hype").setAttribute("aria-pressed", String(asset === "hype"));
    $(prefix + "-token").setAttribute("aria-pressed", String(asset === "token"));
    $(prefix + "-token-box").hidden = asset !== "token";
  }
  function chips(container, input, key) {
    container.textContent = "";
    for (const t of cfg.tokens || []) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "chip"; b.textContent = t.symbol;
      b.addEventListener("click", () => { input.value = t[key]; input.dispatchEvent(new Event("input")); });
      container.appendChild(b);
    }
  }

  // --------------------------------------------------------------- exit

  const exitDecimals = () => (state.exitAsset === "hype" ? 18 : state.exitToken ? state.exitToken.decimals : 18);
  const exitSymbol = () => (state.exitAsset === "hype" ? "HYPE" : state.exitToken ? state.exitToken.symbol : "");

  async function loadExitToken() {
    state.exitToken = null;
    const addr = $("exit-token-address").value.trim();
    const hint = $("exit-token-hint");
    if (!OkysCore.isSet(addr)) { hint.textContent = addr ? "That is not a valid address." : ""; return refreshExit(); }
    hint.textContent = "Looking up token…";
    try {
      const info = await core.tokenInfo(addr, state.account);
      if ($("exit-token-address").value.trim() !== addr) return; // user typed something else meanwhile
      state.exitToken = info;
      hint.textContent = info.bridgeable
        ? info.symbol + " · mirror on HyperEVM " + short(info.mirror)
        : info.symbol + " is not set up on Elysium's mirror bridge, so it cannot leave Elysium yet.";
    } catch (e) { hint.textContent = "Could not read a token at that address."; }
    refreshExit();
  }

  async function refreshExit() {
    const go = $("exit-go");
    const ready = state.exitAsset === "hype" ? core.has.hype : core.has.token;
    $("exit-quote").hidden = true; state.exitQuote = null;
    note($("exit-note"), "");
    $("exit-balance").textContent = "";

    if (!ready) { go.disabled = true; go.textContent = "Not configured"; return; }
    if (state.exitAsset === "token" && !state.exitToken) { go.disabled = true; go.textContent = "Enter a token"; return; }

    // Balance line.
    try {
      if (state.account) {
        if (state.exitAsset === "hype") {
          state.hypeBalance = await core.elysium.getBalance(state.account);
          $("exit-balance").textContent = "Balance on Elysium: " + fmt(state.hypeBalance) + " HYPE";
        } else {
          $("exit-balance").textContent = "Balance on Elysium: " + fmt(state.exitToken.balance, state.exitToken.decimals) + " " + state.exitToken.symbol;
        }
      }
    } catch (e) {}

    const amount = parse($("exit-amount").value, exitDecimals());
    if (amount === null || amount === 0n) { go.disabled = true; go.textContent = "Enter an amount"; return; }

    let q;
    try {
      q = state.exitAsset === "hype" ? await core.hypeQuote(amount) : await core.tokenQuote(state.exitToken, amount);
    } catch (e) { note($("exit-note"), "Could not get a quote: " + errorText(e), "bad"); go.disabled = true; return; }
    if (amount !== parse($("exit-amount").value, exitDecimals())) return; // stale

    const d = exitDecimals(), sym = exitSymbol();
    $("q-payout").textContent = fmt(q.payout, d) + " " + sym;
    $("q-fee").textContent = fmt(q.fee, d, 6) + " " + sym + " (" + (Number(q.feeBps) / 100) + "%)";
    $("q-eta").textContent = q.fastAvailable ? "In seconds" : "After " + cfg.slowRoute;
    $("exit-quote").hidden = false;
    state.exitQuote = q;

    if (q.problem) { note($("exit-note"), q.problem, "bad"); go.disabled = true; go.textContent = "Exit"; return; }
    if (state.exitAsset === "hype" && state.account && state.hypeBalance !== undefined && amount >= state.hypeBalance) {
      note($("exit-note"), "Leave a little HYPE for gas.", "bad"); go.disabled = true; go.textContent = "Exit"; return;
    }
    if (!q.fastAvailable) {
      note($("exit-note"), "The pool cannot cover this amount right now. If you continue, it will arrive by the normal bridge route in full, with no fee. Try a smaller amount for a fast exit.", "warn");
    }
    go.disabled = state.busy;
    go.textContent = state.account ? "Exit to HyperEVM" : "Connect wallet to exit";
  }

  function step(id, cls) { const el = $(id); el.hidden = false; el.className = cls; }

  async function doExit() {
    if (!state.account) return connect();
    const q = state.exitQuote;
    if (!q || q.problem || state.busy) return;
    state.busy = true; $("exit-go").disabled = true;
    $("exit-progress").hidden = false;
    $("s-approve").hidden = true; step("s-sent", "active"); step("s-paid", "");
    $("s-paid-text").textContent = "Paid on HyperEVM";
    note($("exit-note"), "");
    try {
      const signer = await signerOn(cfg.elysium);
      let x;
      if (state.exitAsset === "hype") {
        x = await core.hypeExit(signer, q.amount, state.account, q.payout);
      } else {
        x = await core.tokenExit(signer, state.exitToken, q.amount, state.account, q.payout, (s) => {
          if (s === "approve") { step("s-approve", "active"); step("s-sent", ""); }
          if (s === "exit") { if (!$("s-approve").hidden) step("s-approve", "done"); step("s-sent", "active"); }
        });
      }
      step("s-sent", "done"); step("s-paid", "active");
      $("exit-amount").value = "";
      watchExit(x, q);
    } catch (e) {
      $("exit-progress").hidden = true;
      note($("exit-note"), errorText(e), "bad");
    }
    state.busy = false;
    if (state.exitAsset === "token") loadExitToken(); else refreshExit();
  }

  // Poll HyperEVM until the exit is paid.
  function watchExit(x, q) {
    const d = x.kind === "hype" ? 18 : x.decimals, sym = x.kind === "hype" ? "HYPE" : x.symbol;
    const started = Date.now();
    const timer = setInterval(async () => {
      let status;
      try { status = await core.exitStatus(x); } catch (e) { return; }
      if (status === "filled") {
        clearInterval(timer); step("s-paid", "done");
        $("s-paid-text").textContent = "Paid on HyperEVM: " + fmt(BigInt(x.payout), d) + " " + sym + " in " + Math.max(1, Math.round((Date.now() - started) / 1000)) + "s";
      } else if (status === "finalized") {
        clearInterval(timer); step("s-paid", "done");
        $("s-paid-text").textContent = "Delivered on HyperEVM";
      } else if (Date.now() - started > 120000) {
        clearInterval(timer);
        $("s-paid-text").textContent = "Not filled yet. Your exit is safe: it will arrive by the normal bridge route in full, after " + cfg.slowRoute + ".";
      }
    }, 2000);
  }

  // --------------------------------------------------------------- earn

  async function refreshEarn() {
    const ready = state.earnAsset === "hype" ? core.has.hype : core.has.token;
    $("earn-stats").hidden = true; state.earnInfo = null;
    $("earn-balance").textContent = "";
    note($("earn-note"), "");
    $("earn-deposit").disabled = $("earn-withdraw").disabled = true;
    if (!ready) return;

    let info;
    try {
      if (state.earnAsset === "hype") {
        info = await core.hypePoolInfo(state.account);
        if (state.account) info.balance = await core.hyperevm.getBalance(state.account);
      } else {
        const addr = $("earn-token-address").value.trim();
        if (!OkysCore.isSet(addr)) { if (addr) note($("earn-note"), "That is not a valid address.", "bad"); return; }
        info = await core.tokenPoolInfo(addr, state.account);
        if (!info.enabled) note($("earn-note"), info.symbol + " is not enabled in the pool yet.", "warn");
      }
    } catch (e) { note($("earn-note"), "Could not read the pool: " + errorText(e), "bad"); return; }

    state.earnInfo = info;
    const d = info.decimals, sym = " " + info.symbol;
    $("p-total").textContent = fmt(info.total, d) + sym;
    $("p-idle").textContent = fmt(info.idle, d) + sym;
    $("p-out").textContent = fmt(info.outstanding, d) + sym;
    $("p-mine").textContent = state.account ? fmt(info.value, d) + sym : "Connect wallet";
    $("earn-stats").hidden = false;
    if (state.account && info.balance !== undefined) $("earn-balance").textContent = "Balance on HyperEVM: " + fmt(info.balance, d) + sym;
    const usable = state.earnAsset === "hype" || info.enabled;
    $("earn-deposit").disabled = state.busy || !usable;
    $("earn-withdraw").disabled = state.busy || !(info.value > 0n);
  }

  async function doEarn(action) {
    if (!state.account) return connect();
    const info = state.earnInfo;
    if (!info || state.busy) return;
    const amount = parse($("earn-amount").value, info.decimals);
    if (amount === null || amount === 0n) return note($("earn-note"), "Enter an amount.", "bad");
    if (action === "withdraw" && amount > info.idle) return note($("earn-note"), "Only " + fmt(info.idle, info.decimals) + " " + info.symbol + " is available right now. The rest is lent to exits and returns when the bridge repays.", "warn");
    if (action === "deposit" && info.balance !== undefined && amount > info.balance) return note($("earn-note"), "More than your balance.", "bad");

    state.busy = true; $("earn-deposit").disabled = $("earn-withdraw").disabled = true;
    note($("earn-note"), "Confirm in your wallet…");
    try {
      const signer = await signerOn(cfg.hyperevm);
      const onStep = (s) => note($("earn-note"), s === "approve" ? "Approve the token in your wallet…" : "Confirm the deposit in your wallet…");
      if (state.earnAsset === "hype") {
        if (action === "deposit") await core.hypeDeposit(signer, amount); else await core.hypeWithdraw(signer, amount);
      } else if (action === "deposit") await core.tokenDeposit(signer, info.mirror, amount, onStep);
      else await core.tokenWithdraw(signer, info.mirror, amount);
      $("earn-amount").value = "";
      state.busy = false;
      await refreshEarn();
      note($("earn-note"), action === "deposit" ? "Deposited." : "Withdrawn.", "ok");
    } catch (e) {
      state.busy = false;
      await refreshEarn();
      note($("earn-note"), errorText(e), "bad");
    }
  }

  // --------------------------------------------------------------- init

  if (!core.has.hype && !core.has.token) {
    note($("setup"), "Not set up yet: add your deployed contract addresses to web/config.js, or run the local demo (see README).", "bad");
  }
  chips($("exit-token-chips"), $("exit-token-address"), "elysium");
  chips($("earn-token-chips"), $("earn-token-address"), "mirror");

  async function loadStats() {
    if (!core.has.hype) return;
    try {
      const [info, q] = await Promise.all([core.hypePoolInfo(null), core.hypeQuote(ethers.parseEther("1"))]);
      $("st-pool").textContent = fmt(info.total, 18, 1) + " HYPE";
      $("st-idle").textContent = fmt(info.idle, 18, 1) + " HYPE";
      $("st-fee").textContent = Number(q.feeBps) / 100 + "%";
      $("stats").hidden = false;
    } catch (e) {}
  }
  loadStats();
  setInterval(loadStats, 15000);
  $("cta-earn").addEventListener("click", () => showTab("earn"));

  // The race under the headline: Okys fills at once, the bridge crawls for as long as
  // the page stays open. Bars are rows of bits, like the background.
  (function race() {
    const N = 24, hours = cfg.slowRouteHours || 24, total = hours * 3600, t0 = Date.now();
    const still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const bar = (el, p) => {
      const k = Math.floor(p * N);
      el.innerHTML = "<b>" + "1".repeat(k) + "</b>" + "0".repeat(N - k);
    };
    const ago = (s) => (s < 60 ? Math.floor(s) + " s" : Math.floor(s / 60) + " min " + Math.floor(s % 60) + " s");
    function tick() {
      const s = (Date.now() - t0) / 1000;
      const okys = still ? 1 : Math.min(1, s / 2);
      bar($("race-okys"), okys);
      $("race-okys-t").textContent = okys >= 1 ? "paid" : "paying…";
      const br = Math.min(1, s / total);
      bar($("race-bridge"), br);
      $("race-bridge-t").textContent = (br * 100).toFixed(br < 0.1 ? 3 : 1) + "% of about " + hours + " h";
      $("race-clock").textContent = "You opened this page " + ago(s) + " ago.";
    }
    tick();
    setInterval(tick, still ? 5000 : 250);
  })();

  $("connect").addEventListener("click", connect);
  $("tab-exit").addEventListener("click", () => showTab("exit"));
  $("tab-earn").addEventListener("click", () => showTab("earn"));
  $("exit-hype").addEventListener("click", () => { state.exitAsset = "hype"; setSeg("exit", "hype"); $("exit-amount").value = ""; refreshExit(); });
  $("exit-token").addEventListener("click", () => { state.exitAsset = "token"; setSeg("exit", "token"); $("exit-amount").value = ""; refreshExit(); });
  $("earn-hype").addEventListener("click", () => { state.earnAsset = "hype"; setSeg("earn", "hype"); refreshEarn(); });
  $("earn-token").addEventListener("click", () => { state.earnAsset = "token"; setSeg("earn", "token"); refreshEarn(); });
  $("exit-token-address").addEventListener("input", debounce(loadExitToken, 300));
  $("earn-token-address").addEventListener("input", debounce(refreshEarn, 300));
  $("exit-amount").addEventListener("input", debounce(refreshExit, 250));
  $("exit-max").addEventListener("click", () => {
    if (state.exitAsset === "token" && state.exitToken) $("exit-amount").value = ethers.formatUnits(state.exitToken.balance, state.exitToken.decimals);
    else if (state.exitAsset === "hype" && state.hypeBalance !== undefined) {
      const keep = ethers.parseEther("0.01"); // for gas
      $("exit-amount").value = state.hypeBalance > keep ? ethers.formatEther(state.hypeBalance - keep) : "0";
    }
    refreshExit();
  });
  $("exit-go").addEventListener("click", doExit);
  $("earn-deposit").addEventListener("click", () => doEarn("deposit"));
  $("earn-withdraw").addEventListener("click", () => doEarn("withdraw"));

  if (window.ethereum && window.ethereum.on) {
    window.ethereum.on("accountsChanged", (a) => setAccount(a && a[0]));
  }
  refreshExit();
})();
