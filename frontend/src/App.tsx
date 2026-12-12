import { useState } from "react";
import "./App.css";

type WalletApi = {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  getUtxos(): Promise<string[] | null>;
  signTx(tx: string, partial: boolean): Promise<string>;
};
type WalletEntry = { name?: string; enable(): Promise<WalletApi> };
type Policy = {
  financeKeyHash: string | null;
  suppliers: string[];
  budgetLovelace: string;
};
type Identity = {
  address: string;
  policyId: string;
  unit: string;
  creationTxId: string;
};
type RecordRow = {
  operation: string;
  status: string;
  actor: string;
  source?: string;
  amountLovelace?: string;
  supplierAddress?: string;
  mode?: string;
  txId?: string;
  feeLovelace?: string;
  at?: string;
  testId?: string;
};
type View = {
  instanceId: string;
  role: string;
  change: string | null;
  settings: Identity | null;
  account: Identity | null;
  settingsLive: boolean;
  accountLive: boolean;
  current: Policy | null;
  next: Policy | null;
  applyAfter: number | null;
  balanceLovelace: string;
  spentLovelace: string;
  remainingLovelace: string;
  assets: Record<string, string>;
  pending: RecordRow | null;
  history: RecordRow[];
};
type Preview = {
  id: string;
  operation: string;
  txId: string;
  cbor: string;
  feeLovelace: string;
  actor: string;
  walletChange?: string;
  expectedOutputs: {
    address: string;
    label?: string;
    value: Record<string, string>;
  }[];
};
type Form = {
  operation: string;
  amount: string;
  supplier: string;
  finance: string;
  suppliers: string;
  budget: string;
  topUp: string;
  confirmClose: boolean;
};
const emptyForm: Form = {
  operation: "launch",
  amount: "100",
  supplier: "",
  finance: "",
  suppliers: "",
  budget: "30",
  topUp: "0",
  confirmClose: false,
};
const wallets = () =>
  (window as Window & { cardano?: Record<string, WalletEntry> }).cardano ?? {};
const ada = (v?: string) => {
  if (v === undefined) return "—";
  const n = BigInt(v);
  return (
    (n / 1000000n).toLocaleString("en-US") +
    (n % 1000000n
      ? "." +
        String(n % 1000000n)
          .padStart(6, "0")
          .replace(/0+$/, "")
      : "")
  );
};
const explorer = (id: string) =>
  "https://preprod.cardanoscan.io/transaction/" + id;
const names: Record<string, string> = {
  PayAsFinance: "Finance payment",
  PayAsOwner: "Owner payment",
  SettingsLaunch: "Create Settings",
  OpenAccount: "Open Account",
  Deposit: "Deposit",
  Propose: "Propose policy",
  Apply: "Apply policy",
  CloseSettings: "Close Settings",
  CloseAccount: "Recover Account",
  launch: "Create Settings",
  open: "Open Account",
  pay: "Pay supplier",
  deposit: "Deposit",
  propose: "Propose policy",
  apply: "Apply policy",
  "close-settings": "Close Settings",
  "close-account": "Recover Account",
};
async function api<T>(route: string, body: object = {}): Promise<T> {
  const response = await fetch("/api/agilefi/" + route, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data as T;
}
function PolicyCard({
  title,
  policy,
  after,
}: {
  title: string;
  policy: Policy | null;
  after?: number | null;
}) {
  return (
    <section className="panel">
      <div className="section-label">{title}</div>
      {policy ? (
        <>
          <div className="policy-value">
            {ada(policy.budgetLovelace)} <small>tADA budget</small>
          </div>
          <p className="muted">Finance key</p>
          <div className="mono wrap">
            {policy.financeKeyHash || "Revoked / no delegated signer"}
          </div>
          <p className="muted">
            Authorized suppliers · {policy.suppliers.length}
          </p>
          {policy.suppliers.map((s) => (
            <div className="mono wrap supplier" key={s}>
              {s}
            </div>
          ))}
          {after ? (
            <p>Apply eligible after {new Date(after).toUTCString()}</p>
          ) : null}
        </>
      ) : (
        <p className="muted">
          No policy {title.startsWith("Pending") ? "proposal" : "available"}.
        </p>
      )}
    </section>
  );
}
function History({
  rows,
  onVerify,
  busy,
}: {
  rows: RecordRow[];
  onVerify: (id: string) => void;
  busy: boolean;
}) {
  if (!rows.length) return <p className="muted">No records available.</p>;
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Operation</th>
            <th>Actor</th>
            <th>Status</th>
            <th>Evidence</th>
            <th>Amount (tADA)</th>
            <th>Fee (tADA)</th>
            <th>Transaction</th>
            <th>Verify</th>
          </tr>
        </thead>
        <tbody>
          {[...rows].reverse().map((r, i) => (
            <tr key={(r.txId || "local") + "-" + i}>
              <td>
                {r.testId && <small>{r.testId} · </small>}
                {names[r.operation] || r.operation}
              </td>
              <td>{r.actor}</td>
              <td>
                <span
                  className={
                    "status " + (r.status === "CONFIRMED" ? "green" : "neutral")
                  }
                >
                  {r.status === "REJECTED" ? "REJECTED LOCALLY" : r.status}
                </span>
              </td>
              <td>{r.source || "Local record"}</td>
              <td title={r.supplierAddress}>{ada(r.amountLovelace)}</td>
              <td>{r.mode === "dry-run" ? "est. " : ""}{ada(r.feeLovelace)}</td>
              <td>
                {r.mode === "dry-run" ? (
                  <span title={r.txId}>Not broadcast</span>
                ) : r.txId ? (
                  <a href={explorer(r.txId)} target="_blank" rel="noreferrer">
                    {r.txId.slice(0, 12)}… ↗
                  </a>
                ) : (
                  "Not submitted"
                )}
              </td>
              <td>
                {r.txId && r.status === "CONFIRMED" && (
                  <button
                    className="ghost mini"
                    disabled={busy}
                    onClick={() => onVerify(r.txId!)}
                  >
                    Verify
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export default function App() {
  const [wallet, setWallet] = useState<WalletApi | null>(null),
    [walletName, setWalletName] = useState("");
  const [view, setView] = useState<View | null>(null),
    [form, setForm] = useState<Form>(emptyForm);
  const [preview, setPreview] = useState<Preview | null>(null),
    [message, setMessage] = useState(
      "Connect a Preprod wallet or load read-only state.",
    );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  const [tab, setTab] = useState<"dashboard" | "history">("dashboard"),
    [historical, setHistorical] = useState(false);
  const [archive, setArchive] = useState<RecordRow[]>([]);
  const set = (k: keyof Form, v: string | boolean) => {
    setForm((f) => ({ ...f, [k]: v }));
    setPreview(null);
  };
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(false);
    try {
      await fn();
    } catch (e) {
      setError(true);
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  async function refresh(w = wallet) {
    const change = w ? await w.getChangeAddress() : null;
    const next = await api<View>("state", { change });
    setView(next);
    setPreview(null);
    return next;
  }
  function connect(name: string) {
    void run(async () => {
      const w = await wallets()[name].enable();
      if ((await w.getNetworkId()) !== 0)
        throw Error("Select Preprod in your wallet. Mainnet is not supported.");
      await refresh(w);
      setWallet(w);
      setWalletName(name);
      setMessage(
        "Wallet connected. Verify Preprod in your wallet before signing.",
      );
    });
  }
  function loadHistorical() {
    void run(async () => {
      const result = await api<{ history: RecordRow[] }>("historical");
      setArchive(result.history);
      setHistorical(true);
      setTab("history");
      setMessage(
        "AGILEFI001 is closed and read-only. These are archived test records.",
      );
    });
  }
  function build(selected: string) {
    void run(async () => {
      if (!wallet) throw Error("Connect a wallet.");
      const networkId = await wallet.getNetworkId();
      const change = await wallet.getChangeAddress();
      const utxos = await wallet.getUtxos();
      if (!utxos?.length)
        throw Error("No available UTxOs: fund your wallet on Preprod.");
      setPreview({
        ...(await api<Preview>("prepare", {
          ...form,
          operation: selected,
          networkId,
          change,
          utxos,
        })),
        walletChange: change,
      });
      setMessage(
        "Transaction evaluated. Review the fee and sign only if the operation is correct.",
      );
    });
  }
  function submit() {
    void run(async () => {
      if (!wallet || !preview) throw Error("Build a transaction first.");
      if ((await wallet.getNetworkId()) !== 0)
        throw Error("Switch back to Preprod.");
      if ((await wallet.getChangeAddress()) !== preview.walletChange)
        throw Error("Wallet changed. Refresh and rebuild.");
      const witness = await wallet.signTx(preview.cbor, true);
      const result = await api<{ status: string; txId: string }>("submit", {
        id: preview.id,
        witness,
      });
      setPreview(null);
      setMessage(
        result.status +
          " — " +
          result.txId +
          ". Check confirmation before continuing. Do not resubmit.",
      );
      await refresh();
    });
  }
  function recover() {
    void run(async () => {
      const r = await api<{ status: string; txId?: string }>("recover");
      await refresh();
      setMessage(
        r.status +
          (r.txId ? " — " + r.txId : "") +
          (r.status === "UNKNOWN"
            ? ". Wait for the indexer; do not resubmit."
            : ""),
      );
    });
  }
  const owner = view?.role === "Owner",
    finance = view?.role === "Finance",
    active = !!view?.accountLive && !!view?.settingsLive;
  const ops =
    !view || !wallet
      ? []
      : ([
          owner && !view.settings && "launch",
          owner && view.settingsLive && !view.account && "open",
          active && (owner || finance) && "pay",
          active && owner && "deposit",
          owner && view.settingsLive && "propose",
          owner && view.settingsLive && view.next && "apply",
          owner && view.settingsLive && "close-settings",
          owner && view.accountLive && "close-account",
        ].filter(Boolean) as string[]);
  const operation = ops.includes(form.operation) ? form.operation : ops[0];
  const policyOp = operation === "launch" || operation === "propose";
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="logo">A</span>
          <div>
            AgileFi<span>BUSINESS ACCOUNTS</span>
          </div>
        </div>
        <div className="nav-label">WORKSPACE</div>
        <button
          className={tab === "dashboard" ? "nav active" : "nav"}
          onClick={() => {
            setHistorical(false);
            setTab("dashboard");
          }}
        >
          ◫ &nbsp; Dashboard
        </button>
        <button
          className={tab === "history" ? "nav active" : "nav"}
          onClick={() => {
            setHistorical(false);
            setTab("history");
          }}
        >
          ≡ &nbsp; Explorer
        </button>
        <button className="nav" onClick={loadHistorical} disabled={busy}>
          ↗ &nbsp; Historical evidence
        </button>
        <div className="sidebar-footer">
          <span className="dot" /> PREPROD TESTNET
          <p>
            Non-custodial treasury
            <br />
            v0.1.0 · Frontend MVP
          </p>
        </div>
      </aside>
      <main>
        <header className="topbar">
          <div>
            <span className="eyebrow">CARDANO / PREPROD</span>
            <h1>
              {historical
                ? "Historical explorer"
                : tab === "history"
                  ? "Transaction explorer"
                  : "Business account"}
            </h1>
          </div>
          <div className="wallet">
            <select
              aria-label="Connect wallet"
              value={walletName}
              disabled={busy}
              onChange={(e) => connect(e.target.value)}
            >
              <option value="">Connect wallet</option>
              {Object.entries(wallets())
                .filter(([, w]) => typeof w?.enable === "function")
                .map(([id, w]) => (
                  <option key={id} value={id}>
                    {w.name || id}
                  </option>
                ))}
            </select>
            {wallet && (
              <button
                disabled={busy}
                className="ghost"
                onClick={() => {
                  setWallet(null);
                  setWalletName("");
                  setView(null);
                  setPreview(null);
                  setMessage("Wallet disconnected.");
                }}
              >
                Disconnect
              </button>
            )}
          </div>
        </header>
        <div className="content">
          <div className="instance">
            <div>
              <div className="eyebrow">INSTANCE</div>
              <strong>
                {historical ? "AGILEFI001" : (view?.instanceId ?? "New demo")}
              </strong>{" "}
              <span className="status neutral">
                {historical
                  ? "CLOSED · ARCHIVED"
                  : view?.accountLive
                    ? "LIVE"
                    : view?.account
                      ? view.history.some(r => r.operation === "CloseAccount" && r.status === "CONFIRMED") ? "CLOSED" : "NO LIVE UTXO"
                      : "NEW DEMO"}
              </span>
            </div>
            {!historical && (
              <button
                className="ghost"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await refresh();
                    setMessage("State refreshed from Koios.");
                  })
                }
              >
                ↻ Refresh state
              </button>
            )}
          </div>
          <div role="status" className={"notice " + (error ? "error" : "")}>
            {busy ? "Working… " : ""}
            {message}
          </div>
          {historical || tab === "history" ? (
            <section className="panel">
              <h2>
                {historical
                  ? "Definitive Preprod test records"
                  : "Browser operation history"}
              </h2>
              <p className="muted">
                {historical
                  ? "Archived evidence — no chain writes."
                  : "Operational records and indexed confirmation for this instance. Unresolved entries are local records. External operations without a record are not indexed here."}
              </p>
              <History
                rows={historical ? archive : (view?.history ?? [])}
                busy={busy}
                onVerify={(id) =>
                  void run(async () => {
                    const result = await api<{
                      status: string;
                      txId: string;
                      block: string;
                      feeLovelace: string;
                    }>("verify", { txId: id, historical });
                    setMessage(
                      result.status +
                        " on Preprod — " +
                        result.txId +
                        " · fee " +
                        ada(result.feeLovelace) +
                        " tADA.",
                    );
                  })
                }
              />
            </section>
          ) : (
            <>
              {view?.pending && (
                <section className="panel warning">
                  <h2>Unresolved submission</h2>
                  <p className="mono wrap">{view.pending.txId}</p>
                  <p>Do not retry. Verify the existing transaction first.</p>
                  <button disabled={busy} onClick={recover}>
                    Check confirmation
                  </button>
                </section>
              )}
              <div className="metrics">
                <section className="panel metric">
                  <div className="section-label">ACCOUNT BALANCE</div>
                  <div className="big">
                    {view ? ada(view.balanceLovelace) : "—"} <small>tADA</small>
                  </div>
                  <p className="muted">Treasury held by smart contract</p>
                </section>
                <section className="panel metric">
                  <div className="section-label">FINANCE SPENT</div>
                  <div className="big">
                    {view ? ada(view.spentLovelace) : "—"} <small>tADA</small>
                  </div>
                  <p className="muted">Cumulative delegated payments</p>
                </section>
                <section className="panel metric">
                  <div className="section-label">REMAINING BUDGET</div>
                  <div className="big">
                    {view ? ada(view.remainingLovelace) : "—"}{" "}
                    <small>tADA</small>
                  </div>
                  <p className="muted">Available under active policy</p>
                </section>
              </div>
              <section className="panel role">
                <div>
                  <div className="section-label">SIGNED-IN ROLE</div>
                  <h2>{view?.role || "Disconnected"}</h2>
                  <p className="mono wrap muted">
                    {view?.change ||
                      "Connect Lace or Eternl to sign transactions."}
                  </p>
                </div>
                <span className="status green">Preprod only</span>
              </section>
              <div className="columns">
                <PolicyCard
                  title="Active policy"
                  policy={view?.current ?? null}
                />
                <PolicyCard
                  title="Pending policy"
                  policy={view?.next ?? null}
                  after={view?.applyAfter}
                />
              </div>
              <section className="panel">
                <h2>Operations</h2>
                {!ops.length ? (
                  <p className="muted">
                    Connect an authorized wallet and refresh the live state to
                    enable operations.
                  </p>
                ) : (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void build(operation);
                    }}
                  >
                    <label>
                      Operation
                      <select
                        value={operation}
                        onChange={(e) => {
                          set("operation", e.target.value);
                          set("confirmClose", false);
                        }}
                      >
                        {ops.map((o) => (
                          <option key={o} value={o}>
                            {names[o]}
                          </option>
                        ))}
                      </select>
                    </label>
                    {policyOp && (
                      <>
                        <label>
                          Finance payment address (empty to revoke)
                          <input
                            value={form.finance}
                            onChange={(e) => set("finance", e.target.value)}
                            placeholder="addr_test1…"
                          />
                        </label>
                        <label>
                          Supplier addresses (one per line)
                          <textarea
                            value={form.suppliers}
                            onChange={(e) => set("suppliers", e.target.value)}
                            placeholder="addr_test1…"
                          />
                        </label>
                        <label>
                          Finance cumulative budget (tADA)
                          <input
                            value={form.budget}
                            onChange={(e) => set("budget", e.target.value)}
                            inputMode="decimal"
                          />
                        </label>
                      </>
                    )}
                    {["open", "pay", "deposit"].includes(operation) && (
                      <label>
                        Amount (tADA)
                        <input
                          value={form.amount}
                          onChange={(e) => set("amount", e.target.value)}
                          inputMode="decimal"
                        />
                      </label>
                    )}
                    {operation === "pay" && (
                      <label>
                        Authorized supplier
                        <select
                          value={form.supplier}
                          onChange={(e) => set("supplier", e.target.value)}
                          required
                        >
                          <option value="">Select supplier</option>
                          {view?.current?.suppliers.map((s) => (
                            <option key={s}>{s}</option>
                          ))}
                        </select>
                      </label>
                    )}
                    {["close-account", "propose"].includes(operation) && (
                      <label>
                        Optional external ADA top-up
                        <input
                          value={form.topUp}
                          onChange={(e) => set("topUp", e.target.value)}
                        />
                      </label>
                    )}
                    {operation.startsWith("close-") && (
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={form.confirmClose}
                          onChange={(e) =>
                            set("confirmClose", e.target.checked)
                          }
                        />{" "}
                        I understand this permanently closes the selected
                        contract.
                      </label>
                    )}
                    <button disabled={busy || !!view?.pending} type="submit">
                      Build & evaluate
                    </button>
                  </form>
                )}
                {preview && (
                  <div className="review">
                    <h3>Review unsigned transaction</h3>
                    <p>
                      {names[preview.operation]} · {preview.actor}
                    </p>
                    <p>
                      Fee: <strong>{ada(preview.feeLovelace)} tADA</strong>
                    </p>
                    <p className="mono wrap">{preview.txId}</p>
                    <details>
                      <summary>Review transaction outputs</summary>
                      {preview.expectedOutputs.map((o, i) => (
                        <div className="identity" key={i}>
                          <strong>
                            {o.label || "Change / output"} ·{" "}
                            {ada(o.value.lovelace)} tADA
                          </strong>
                          <p className="mono wrap">{o.address}</p>
                        </div>
                      ))}
                    </details>
                    <button disabled={busy} onClick={submit}>
                      Sign & submit with wallet
                    </button>{" "}
                    <button className="ghost" onClick={() => setPreview(null)}>
                      Cancel
                    </button>
                  </div>
                )}
              </section>
              <section className="panel">
                <h2>Script identities</h2>
                {(["settings", "account"] as const).map((k) => (
                  <div key={k} className="identity">
                    <strong>{k === "settings" ? "Settings" : "Account"}</strong>
                    <p className="mono wrap">
                      {view?.[k]?.address || "Not created"}
                    </p>
                    {view?.[k] && (
                      <>
                        <p className="mono wrap">Policy {view[k]!.policyId}</p>
                        <a
                          href={explorer(view[k]!.creationTxId)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Creation transaction ↗
                        </a>
                      </>
                    )}
                  </div>
                ))}
                {view &&
                  Object.entries(view.assets)
                    .filter(([unit]) => unit !== "lovelace")
                    .map(([unit, qty]) => (
                      <p key={unit} className="mono wrap">
                        Asset {unit}: {qty}
                      </p>
                    ))}
              </section>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
