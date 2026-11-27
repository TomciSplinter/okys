// Okys app (app.html): wires the page to okys-core.js. All chain logic lives in the core.
(function () {
  const cfg = window.OKYS_CONFIG;
  const core = OkysCore.create(ethers, cfg);
  const $ = (id) => document.getElementById(id);

  const state = {
    account: null, browserProvider: null,
    exitAsset: "hype", exitToken: null, exitQuote: null, busy: false,
    earnAsset: "hype", earnInfo: null,
    exits: [],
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
    window.dispatchEvent(new CustomEvent("okys:tab", { detail: which }));   // the route view follows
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

  // The quote rows are always on the form. Until there is a quote they show dashes.
  function blank(box, ids) {
    for (const id of ids) $(id).textContent = "–";
    $(box).classList.add("idle");
  }
  const noQuote = () => blank("exit-quote", ["q-payout", "q-fee", "q-eta"]);

  async function refreshExit() {
    const go = $("exit-go");
    const ready = state.exitAsset === "hype" ? core.has.hype : core.has.token;
    state.exitQuote = null;
    $("exit-quote").classList.add("idle");               // dimmed while a new quote loads
    note($("exit-note"), "");
    $("exit-balance").textContent = "";

    if (!ready) { noQuote(); go.disabled = true; go.textContent = "Coming soon"; return; }
    if (state.exitAsset === "token" && !state.exitToken) { noQuote(); go.disabled = true; go.textContent = "Enter a token"; return; }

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
    if (amount === null || amount === 0n) { noQuote(); go.disabled = true; go.textContent = "Enter an amount"; return; }

    let q;
    try {
      q = state.exitAsset === "hype" ? await core.hypeQuote(amount) : await core.tokenQuote(state.exitToken, amount);
    } catch (e) { noQuote(); note($("exit-note"), "Could not get a quote: " + errorText(e), "bad"); go.disabled = true; return; }
    if (amount !== parse($("exit-amount").value, exitDecimals())) return; // stale

    const d = exitDecimals(), sym = exitSymbol();
    $("q-payout").textContent = fmt(q.payout, d) + " " + sym;
    $("q-fee").textContent = fmt(q.fee, d, 6) + " " + sym + " (" + (Number(q.feeBps) / 100) + "%)";
    $("q-eta").textContent = q.fastAvailable ? "In seconds" : "After " + cfg.slowRoute;
    $("exit-quote").classList.remove("idle");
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
      if (x.kind === "hype") { x.symbol = "HYPE"; x.decimals = 18; }
      recordExit(x);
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
      markExit(x, status);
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
    const noPool = () => blank("earn-stats", ["p-total", "p-idle", "p-out", "p-mine"]);
    state.earnInfo = null;
    $("earn-stats").classList.add("idle");
    $("earn-balance").textContent = "";
    note($("earn-note"), "");
    $("earn-deposit").disabled = $("earn-withdraw").disabled = true;
    if (!ready) return noPool();

    let info;
    try {
      if (state.earnAsset === "hype") {
        info = await core.hypePoolInfo(state.account);
        if (state.account) info.balance = await core.hyperevm.getBalance(state.account);
      } else {
        const addr = $("earn-token-address").value.trim();
        if (!OkysCore.isSet(addr)) { noPool(); if (addr) note($("earn-note"), "That is not a valid address.", "bad"); return; }
        info = await core.tokenPoolInfo(addr, state.account);
        if (!info.enabled) note($("earn-note"), info.symbol + " is not enabled in the pool yet.", "warn");
      }
    } catch (e) { noPool(); note($("earn-note"), "Could not read the pool: " + errorText(e), "bad"); return; }

    state.earnInfo = info;
    const d = info.decimals, sym = " " + info.symbol;
    $("p-total").textContent = fmt(info.total, d) + sym;
    $("p-idle").textContent = fmt(info.idle, d) + sym;
    $("p-out").textContent = fmt(info.outstanding, d) + sym;
    $("p-mine").textContent = state.account ? fmt(info.value, d) + sym : "Connect wallet";
    $("earn-stats").classList.remove("idle");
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

  // --------------------------------------------------------- your exits
  // A short list kept in this browser only, so a reload does not lose track of an exit that
  // is still on its way. It is a convenience: the chain, not this list, is the record.

  const HISTORY_KEY = "okys.exits." + cfg.elysium.chainId;
  const same = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
  const contractFor = (kind) => (kind === "hype" ? cfg.contracts.hypeExit : cfg.contracts.tokenExit);

  function loadExits() {
    try {
      const all = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
      // Only exits made through the contracts this page is set up for.
      return Array.isArray(all) ? all.filter((x) => x && x.id && same(x.exit, contractFor(x.kind))) : [];
    } catch (e) { return []; }
  }
  function saveExits() {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(state.exits.slice(0, 20))); } catch (e) {}
  }
  function recordExit(x) {
    state.exits.unshift(Object.assign({}, x, { exit: contractFor(x.kind), at: Date.now(), state: "waiting" }));
    saveExits(); renderExits();
  }
  // `status` is what the chain says: waiting | filled | finalized | written off.
  function markExit(x, status) {
    const e = state.exits.find((y) => y.kind === x.kind && y.id === x.id && same(y.exit, contractFor(x.kind)));
    if (!e) return;
    let next = e.state;
    if (status === "filled" || status === "written off") next = "paid";
    else if (status === "finalized" && e.state !== "paid") next = "delivered";
    if (next !== e.state) { e.state = next; saveExits(); renderExits(); }
  }
  function renderExits() {
    const list = $("history-list");
    list.textContent = "";
    $("history-empty").hidden = state.exits.length > 0;
    $("history-clear").hidden = state.exits.length === 0;
    const add = (parent, tag, cls, text) => { const n = document.createElement(tag); n.className = cls; n.textContent = text; parent.appendChild(n); return n; };
    for (const e of state.exits) {
      const li = document.createElement("li");
      const late = e.state === "waiting" && Date.now() - e.at > 120000;
      add(li, "span", "x-what", fmt(BigInt(e.amount), e.decimals) + " " + e.symbol);
      add(li, "span", "x-state" + (e.state !== "waiting" ? " done" : late ? " slow" : ""),
        e.state === "paid" ? "Paid" : e.state === "delivered" ? "Delivered" : late ? "On the bridge" : "Pending");
      const when = new Date(e.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      const more = add(li, "span", "x-more",
        (e.state === "paid" ? "Received " + fmt(BigInt(e.payout), e.decimals) + " " + e.symbol + " on HyperEVM"
          : e.state === "delivered" ? "Arrived in full by the bridge"
          : late ? "Not filled. Arrives in full after " + cfg.slowRoute
          : "Waiting for the pool") + " · " + when);
      if (cfg.elysium.explorer && e.txHash) {
        more.appendChild(document.createTextNode(" · "));
        const a = add(more, "a", "", "Transaction");
        a.href = cfg.elysium.explorer.replace(/\/$/, "") + "/tx/" + e.txHash; a.target = "_blank"; a.rel = "noopener";
      }
      list.appendChild(li);
    }
  }
  // Ask the chain about exits that are still waiting. A month-old one is left alone.
  async function checkExits() {
    if (document.hidden) return;
    for (const e of state.exits.filter((x) => x.state === "waiting" && Date.now() - x.at < 30 * 86400000)) {
      try { markExit(e, await core.exitStatus(e)); } catch (err) {}
    }
    renderExits();                                         // also moves "Pending" on to "On the bridge"
  }

  // --------------------------------------------------------------- init

  // No banner when nothing is deployed yet: the buttons say "Coming soon" instead.
  chips($("exit-token-chips"), $("exit-token-address"), "elysium");
  chips($("earn-token-chips"), $("earn-token-address"), "mirror");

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
  $("history-clear").addEventListener("click", () => { state.exits = []; saveExits(); renderExits(); });
  $("earn-deposit").addEventListener("click", () => doEarn("deposit"));
  $("earn-withdraw").addEventListener("click", () => doEarn("withdraw"));

  if (window.ethereum && window.ethereum.on) {
    window.ethereum.on("accountsChanged", (a) => setAccount(a && a[0]));
  }
  // app.html#earn opens straight on the Earn tab.
  const openFromHash = () => { if (location.hash === "#earn") showTab("earn"); else if (location.hash === "#exit") showTab("exit"); };
  window.addEventListener("hashchange", openFromHash);
  openFromHash();
  state.exits = loadExits();
  renderExits();
  checkExits();
  setInterval(checkExits, 15000);
  refreshExit();
})();
