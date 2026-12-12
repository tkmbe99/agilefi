import { Fragment, useEffect, useState } from "react";
import "./App.css";

import {
  walletSnapshot,
  type WalletApi,
  type WalletEntry,
} from "./wallet-session";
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
  rejectionReason?: string;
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
  expiresAt: number;
  validity: { until: number; invalidHereafter: number };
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
  amount: "",
  supplier: "",
  finance: "",
  suppliers: "",
  budget: "",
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
  SettingsClose: "Close Settings",
  SettingsPropose: "Propose policy",
  SettingsApply: "Apply policy",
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
  let response: Response;
  let data;
  try {
    response = await fetch("/api/agilefi/" + route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    data = await response.json();
    if (!data || typeof data !== "object" || response.status >= 500)
      throw Error("Invalid backend response");
  } catch {
    const hint =
      "AgileFi backend unavailable or invalid response. Check the server terminal. If stopped, run just frontend.";
    throw Error(
      route === "submit"
        ? "Submission status unknown. Do not resubmit. " + hint
        : hint,
    );
  }
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data as T;
}

function useClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = window.setInterval(tick, 500);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return now;
}

function duration(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

const deadline = (p: Preview) => Math.min(p.expiresAt, p.validity.until);

function Signing({
  preview,
  busy,
  submit,
}: {
  preview: Preview;
  busy: boolean;
  submit: () => void;
}) {
  const seconds = Math.ceil((deadline(preview) - useClock()) / 1000);
  const valid = seconds > 0 && Number.isFinite(seconds);
  return (
    <>
      {valid ? (
        <p role="timer">
          Preview expires in <strong>{duration(seconds)}</strong>
        </p>
      ) : (
        <p className="notice error" role="alert">
          Preview expired — review transaction again.
        </p>
      )}
      <button disabled={!valid || busy} onClick={submit}>
        Sign &amp; submit with wallet
      </button>
    </>
  );
}

function Pending({
  row,
  busy,
  check,
}: {
  row: RecordRow;
  busy: boolean;
  check: () => void;
}) {
  const elapsed = Math.max(
    0,
    Math.floor((useClock() - Date.parse(row.at ?? "")) / 1000),
  );
  const known = row.status === "SUBMITTED";
  return (
    <section className={known ? "panel" : "panel warning"}>
      <h2>
        {!known
          ? "Submission status unknown — do not resubmit"
          : elapsed >= 120
            ? "Confirmation delayed — check again"
            : "Transaction submitted — Awaiting confirmation"}
      </h2>
      <p className="mono wrap">{row.txId}</p>
      {known && (
        <p>
          Blockchain confirmation and indexing can take time. Do not resubmit.
        </p>
      )}
      {Number.isFinite(elapsed) && (
        <p role="timer">Elapsed time · {duration(elapsed)}</p>
      )}
      <button disabled={busy} onClick={check}>
        Check confirmation
      </button>
    </section>
  );
}

function SupplierAddress({ address }: { address: string }) {
  const [feedback, setFeedback] = useState("");
  return (
    <div className="supplier-address">
      <div className="mono wrap">{address}</div>
      <button
        type="button"
        className="ghost mini"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(address);
            setFeedback("Copied");
          } catch {
            setFeedback("Select the address above to copy manually.");
          }
        }}
      >
        Copy address
      </button>{" "}
      <small role="status">{feedback}</small>
    </div>
  );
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
      <h2>{title}</h2>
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
type Page =
  "dashboard" | "account" | "payments" | "policies" | "history" | "historical";
const pages: [Page, string][] = [
  ["dashboard", "Overview"],
  ["account", "Business account"],
  ["payments", "Payments"],
  ["policies", "Financial policies"],
  ["history", "Transaction history"],
  ["historical", "Historical evidence"],
];
function History({
  rows,
  verified,
  onVerify,
  busy,
  compact = false,
}: {
  rows: RecordRow[];
  verified: Record<string, string>;
  onVerify: (id: string) => void;
  busy: boolean;
  compact?: boolean;
}) {
  const [status, setStatus] = useState("All"),
    [actor, setActor] = useState("All"),
    [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const sorted = [...rows].reverse();
  const filtered = compact
    ? sorted.slice(0, 3)
    : sorted.filter(
        (r) =>
          (status === "All" || r.status === status) &&
          (actor === "All" || r.actor === actor) &&
          [
            names[r.operation] || r.operation,
            r.txId,
            r.testId,
            r.at,
            r.supplierAddress,
          ].some((v) =>
            String(v ?? "")
              .toLowerCase()
              .includes(query.toLowerCase()),
          ),
      );
  return (
    <div className="history">
      {!compact && (
        <>
          <p className="muted">
            {rows.length} records ·{" "}
            {rows.filter((r) => r.status === "CONFIRMED").length} confirmed ·{" "}
            {rows.filter((r) => r.status === "REJECTED").length} locally
            rejected
          </p>
          <div className="filters">
            <label>
              Status
              <select
                aria-label="Status"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                <option>All</option>
                {[...new Set(rows.map((r) => r.status))].map((v) => (
                  <option key={v} value={v}>
                    {v === "REJECTED" ? "Rejected locally" : v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Actor
              <select
                aria-label="Actor"
                value={actor}
                onChange={(e) => setActor(e.target.value)}
              >
                <option>All</option>
                {[...new Set(rows.map((r) => r.actor))].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label>
              Search
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Operation, date, TxID…"
              />
            </label>
          </div>
        </>
      )}
      {!filtered.length ? (
        <p className="muted">
          No records available{rows.length ? " for these filters" : ""}.
        </p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Date (UTC)</th>
                <th>Operation</th>
                <th>Actor / status</th>
                <th>Amount (tADA)</th>
                <th>Fee (tADA)</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r, i) => {
                const id = [r.txId, r.testId, r.at, r.operation, i].join(":");
                return (
                  <Fragment key={id}>
                    <tr>
                      <td data-label="Date">
                        {r.at ? (
                          <time dateTime={r.at}>
                            {r.at
                              .replace("T", " ")
                              .replace(/\.\d+Z$/, "")
                              .replace(/Z$/, "")}
                          </time>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td data-label="Operation">
                        {r.testId && <small>{r.testId} · </small>}
                        {names[r.operation] || r.operation}
                      </td>
                      <td data-label="Actor / status">
                        {r.actor}{" "}
                        <span
                          className={
                            "status " +
                            (r.status === "CONFIRMED" ? "green" : "neutral")
                          }
                        >
                          {r.status === "REJECTED"
                            ? "REJECTED LOCALLY"
                            : r.status}
                        </span>
                      </td>
                      <td data-label="Amount">{ada(r.amountLovelace)}</td>
                      <td data-label="Fee">
                        {r.mode === "dry-run" ? "est. " : ""}
                        {ada(r.feeLovelace)}
                      </td>
                      <td data-label="Details">
                        <button
                          className="ghost mini"
                          aria-expanded={expanded === id}
                          onClick={() =>
                            setExpanded(expanded === id ? null : id)
                          }
                        >
                          {expanded === id ? "Hide" : "View"}
                        </button>
                        {expanded !== id && r.txId && verified[r.txId] && (
                          <small className="verification muted wrap">
                            {verified[r.txId] === "Verified this session"
                              ? "Verified"
                              : verified[r.txId]}
                          </small>
                        )}
                      </td>
                    </tr>
                    {expanded === id && (
                      <tr className="detail-row">
                        <td colSpan={6}>
                          <div className="record-details">
                            <p>
                              <strong>Evidence:</strong>{" "}
                              {r.source || "Local record"}
                            </p>
                            {r.rejectionReason && (
                              <p className="wrap">
                                <strong>Rejection reason:</strong>{" "}
                                {r.rejectionReason}
                              </p>
                            )}
                            {r.supplierAddress && (
                              <p className="mono wrap">
                                Supplier: {r.supplierAddress}
                              </p>
                            )}
                            {r.txId && (
                              <p className="mono wrap">TxID: {r.txId}</p>
                            )}
                            {r.mode === "dry-run" ? (
                              <p>Not broadcast</p>
                            ) : r.txId ? (
                              <a
                                href={explorer(r.txId)}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Cardanoscan ↗
                              </a>
                            ) : (
                              <p>Not submitted</p>
                            )}
                            {r.txId && r.status === "CONFIRMED" && (
                              <button
                                className="ghost mini"
                                disabled={busy}
                                onClick={() => onVerify(r.txId!)}
                              >
                                {verified[r.txId] ? "Verify again" : "Verify"}
                              </button>
                            )}
                            {r.txId && verified[r.txId] && (
                              <p className="muted wrap">{verified[r.txId]}</p>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
export default function App() {
  const [wallet, setWallet] = useState<WalletApi | null>(null),
    [walletName, setWalletName] = useState("");
  const [walletBalance, setWalletBalance] = useState<string | null>(null);
  const [view, setView] = useState<View | null>(null),
    [form, setForm] = useState<Form>(emptyForm);
  const [preview, setPreview] = useState<Preview | null>(null),
    [message, setMessage] = useState(
      "Connect a Preprod wallet or load read-only state.",
    );
  const [syncing, setSyncing] = useState(false);
  const [busy, setBusy] = useState(true),
    [error, setError] = useState(false);
  const [tab, setTab] = useState<Page>(() => {
    const saved = sessionStorage.getItem("agilefi.screen");
    return pages.some(([id]) => id === saved) ? (saved as Page) : "dashboard";
  });
  const historical = tab === "historical";
  const [sessionChange, setSessionChange] = useState<string | null>(null);
  const [archive, setArchive] = useState<RecordRow[]>([]);
  const [verified, setVerified] = useState<Record<string, string>>({});
  useEffect(() => {
    sessionStorage.setItem("agilefi.screen", tab);
    document.querySelector("main")?.scrollTo({ top: 0 });
  }, [tab]);
  useEffect(() => {
    let cancelled = false;
    void Promise.allSettled([
      api<View>("state").then((state) => {
        if (!cancelled) setView(state);
      }),
      api<{ history: RecordRow[] }>("historical").then((archive) => {
        if (!cancelled) setArchive(archive.history);
      }),
    ]).then((results) => {
      if (!cancelled) {
        setBusy(false);
        const failure = results.find((r) => r.status === "rejected");
        if (failure?.status === "rejected") {
          setError(true);
          setMessage(String(failure.reason));
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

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
      setPreview(null);
      const msg = e instanceof Error ? e.message : String(e);
      if (
        /wallet identity|wallet changed|reconnect|switch your wallet|mainnet|network change|preprod wallet|verified on Preprod/i.test(
          msg,
        )
      ) {
        setWalletBalance(null);
        setWallet(null);
        setWalletName("");
        setSessionChange(null);
        setView((v) => (v ? { ...v, role: "Disconnected", change: null } : v));
        await api<View>("state")
          .then(setView)
          .catch(() => {});
      }
      setMessage(msg);
    } finally {
      setSyncing(false);
      setBusy(false);
    }
  }
  const snapshot = (
    name: string,
    expected?: string | null,
    includeBalance = false,
  ) => walletSnapshot(wallets()[name], expected, includeBalance);
  async function refresh() {
    setPreview(null);
    setWalletBalance(null);
    const next = walletName
      ? await snapshot(walletName, sessionChange, true)
      : null;
    const state = await api<View>(
      "state",
      next
        ? { networkId: next.networkId, change: next.change, utxos: next.utxos }
        : {},
    );
    setView(state);
    if (next) {
      setWallet(next.w);
      setWalletBalance(next.balanceLovelace);
    }
    return state;
  }
  function connect(name: string) {
    void run(async () => {
      setPreview(null);
      setWalletBalance(null);
      setWallet(null);
      setWalletName("");
      setSessionChange(null);
      setView((v) => (v ? { ...v, role: "Disconnected", change: null } : v));
      await api<View>("state").then(setView);
      if (!name) return;
      let next = await snapshot(name, null, true);
      // Retry only a snapshot mismatch on connect, never preflight or submission.
      for (let attempt = 0; ; attempt++) {
        try {
          const state = await api<View>("state", {
            networkId: next.networkId,
            change: next.change,
            utxos: next.utxos,
          });
          setView(state);
          setWallet(next.w);
          setWalletBalance(next.balanceLovelace);
          setWalletName(name);
          setSessionChange(next.change);
          setMessage(
            "Wallet UTxOs verified on Preprod. Signing identity is confirmed by transaction witnesses.",
          );
          break;
        } catch (e) {
          if (
            attempt >= 2 ||
            !(e instanceof Error) ||
            !e.message.includes("Wallet UTxOs could not be verified on Preprod")
          )
            throw e;
          setSyncing(true);
          await new Promise((resolve) =>
            setTimeout(resolve, 1500 * (attempt + 1)),
          );
          next = await snapshot(name, next.change, true);
        }
      }
    });
  }
  function loadHistorical() {
    void run(async () => {
      const result = await api<{ history: RecordRow[] }>("historical");
      setArchive(result.history);
      setPreview(null);
      setTab("historical");
      setMessage(
        "AGILEFI001 is closed and read-only. These are archived test records.",
      );
    });
  }
  function build(selected: string) {
    void run(async () => {
      setPreview(null);
      if (!walletName) throw Error("Connect a wallet.");
      const { networkId, change, utxos } = await snapshot(
        walletName,
        sessionChange,
      );
      if (
        ["launch", "propose"].includes(selected) &&
        form.finance &&
        !/^addr_test1[a-z0-9]+$/.test(form.finance)
      )
        throw Error("Enter one Finance payment address without separators.");
      const next = await api<Preview>("prepare", {
        ...form,
        operation: selected,
        networkId,
        change,
        utxos,
      });
      setPreview({ ...next, walletChange: change });
      setMessage(
        "Transaction evaluated. Review the fee and outputs before signing.",
      );
    });
  }
  function submit() {
    void run(async () => {
      if (!walletName || !preview) throw Error("Build a transaction first.");
      if (!(Date.now() < deadline(preview)))
        throw Error("Transaction preview expired. Build again.");
      const { w, networkId, change, utxos } = await snapshot(
        walletName,
        preview.walletChange,
      );
      await api("preflight", { id: preview.id, networkId, change, utxos });
      // Check the actual handle again after provider preflight.
      if (
        (await w.getNetworkId()) !== 0 ||
        (await w.getChangeAddress()) !== change
      )
        throw Error("Wallet identity or network changed. Reconnect.");
      if (!(Date.now() < deadline(preview)))
        throw Error("Preview expired — review transaction again.");
      const witness = await w.signTx(preview.cbor, true);
      const after = await snapshot(walletName, preview.walletChange);
      if (!(Date.now() < deadline(preview)))
        throw Error(
          "Transaction preview expired during signing. Not submitted.",
        );
      // Drop the signing session even if the response is lost.
      setPreview(null);
      setWalletBalance(null);
      setWallet(null);
      setWalletName("");
      setSessionChange(null);
      const marker = {
        txId: preview.txId,
        status: "UNKNOWN",
        at: new Date().toISOString(),
        operation: preview.operation,
        actor: preview.actor,
      };
      const remember = (status: string) =>
        setView(
          (v) =>
            v && {
              ...v,
              role: "Disconnected",
              change: null,
              pending: { ...marker, status },
            },
        );
      remember("UNKNOWN");
      let result;
      try {
        result = await api<{ status: string; txId: string }>("submit", {
          id: preview.id,
          witness,
          networkId: after.networkId,
          change: after.change,
          utxos: after.utxos,
        });
        if (result.txId !== preview.txId)
          throw Error("Missing or unexpected transaction ID.");
      } catch (e) {
        throw Error(
          "Check the existing TxID before continuing. Do not resubmit. " +
            (e instanceof Error ? e.message : String(e)),
          { cause: e },
        );
      }
      remember(result.status);
      setView(await api<View>("state"));
      setMessage(
        "Check confirmation before continuing, then reconnect your wallet.",
      );
    });
  }
  function recover() {
    void run(async () => {
      const r = await api<{ status: string; txId?: string }>("recover");
      const state = await refresh();
      if (r.status === "UNKNOWN" && state.pending?.status === "SUBMITTED")
        setMessage("Confirmation is still pending. Check again later.");
      else if (r.status === "NONE")
        setMessage(
          "No pending backend record. Check transaction history and the wallet before continuing.",
        );
      else
        setMessage(
          r.status +
            " — " +
            r.txId +
            (r.status === "UNKNOWN"
              ? ". Wait for the indexer. Do not resubmit."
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
          view.role === "Prospective Owner" && !view.settings && "launch",
          owner && view.settingsLive && !view.account && "open",
          active && (owner || finance) && "pay",
          active && owner && "deposit",
          owner && view.settingsLive && "propose",
          owner && view.settingsLive && view.next && "apply",
          owner && view.settingsLive && "close-settings",
          owner && view.accountLive && "close-account",
        ].filter(Boolean) as string[]);
  const pageOps = ops.filter((op) =>
    tab === "payments"
      ? op === "pay"
      : tab === "policies"
        ? ["propose", "apply", "close-settings"].includes(op)
        : tab === "account"
          ? ["launch", "open", "deposit", "close-account"].includes(op)
          : false,
  );
  const operation = pageOps.includes(form.operation)
    ? form.operation
    : (pageOps[0] ?? "");
  const policyOp = operation === "launch" || operation === "propose";
  const closed =
    !!view?.account &&
    !view.accountLive &&
    view.history.some(
      (r) => r.operation === "CloseAccount" && r.status === "CONFIRMED",
    );
  const newAccount = !!view && !view.account;
  const navigate = (page: Page) => {
    if (busy) return;
    setPreview(null);
    setForm((f) => ({ ...f, confirmClose: false }));
    setError(false);
    setMessage("");
    if (page === "historical") loadHistorical();
    else setTab(page);
  };
  const onVerify = (id: string) =>
    void run(async () => {
      setVerified((v) => ({ ...v, [id]: "Checking…" }));
      const result = await api<{
        status: string;
        txId: string;
        block: string;
        feeLovelace: string;
      }>("verify", { txId: id, historical }).catch((e) => {
        setVerified((v) => ({ ...v, [id]: "Verification failed" }));
        throw e;
      });
      setVerified((v) => ({ ...v, [id]: "Verified this session" }));
      setMessage(
        result.status +
          " on Preprod — " +
          result.txId +
          " · fee " +
          ada(result.feeLovelace) +
          " tADA.",
      );
    });
  const budget = view?.current ? BigInt(view.current.budgetLovelace) : 0n;
  const spent = view ? BigInt(view.spentLovelace) : 0n;
  const percent =
    budget > 0n
      ? Number((spent * 100n) / budget > 100n ? 100n : (spent * 100n) / budget)
      : spent > 0n
        ? 100
        : 0;
  const budgetCard = (
    <section className="panel">
      <div className="row">
        <h2>Finance spending budget</h2>
        <strong>
          {view?.current && view.accountLive
            ? ada(view.spentLovelace) +
              " / " +
              ada(view.current.budgetLovelace) +
              " tADA"
            : "Unavailable"}
        </strong>
      </div>
      {view?.current && view.accountLive && (
        <>
          <div
            className="progress"
            role="progressbar"
            aria-label="Finance budget used"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <span style={{ width: percent + "%" }} />
          </div>
          <div className="row">
            <span>
              {percent}% of limit used
              {spent > budget ? " · limit exceeded" : ""}
            </span>
            <strong>{ada(view.remainingLovelace)} tADA remaining</strong>
          </div>
        </>
      )}
      <p className="muted">
        Finance payments consume the cumulative budget; Owner payments do not.
        Both roles must use authorized suppliers.
      </p>
    </section>
  );
  const operationPanel = (
    <section className="panel operation-panel">
      <h2>
        {operation
          ? names[operation]
          : tab === "account"
            ? "Account operations"
            : tab === "payments"
              ? "Pay supplier"
              : "Policy operations"}
      </h2>
      {!pageOps.length ? (
        <p className="muted">
          {!wallet
            ? "Connect an authorized wallet and refresh the live state to enable operations."
            : finance && tab !== "payments"
              ? (tab === "account" ? "Account" : "Policy") +
                " operations require the Owner role. Finance can pay authorized suppliers in Payments."
              : view?.role === "Unauthorized"
                ? "This wallet is not authorized for this account."
                : "No operations are available in the current account state."}
        </p>
      ) : (
        <form
          inert={busy}
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && !view?.pending) void build(operation);
          }}
        >
          <label hidden={pageOps.length === 1}>
            Operation
            <select
              aria-label="Operation"
              value={operation}
              onChange={(e) => {
                set("operation", e.target.value);
                set("confirmClose", false);
              }}
            >
              {pageOps.map((o) => (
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
                <textarea
                  className="finance-address"
                  rows={4}
                  spellCheck={false}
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
                aria-label="Authorized supplier"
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
          {operation === "pay" &&
            form.supplier &&
            view?.current?.suppliers.includes(form.supplier) && (
              <SupplierAddress key={form.supplier} address={form.supplier} />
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
                onChange={(e) => set("confirmClose", e.target.checked)}
              />{" "}
              I understand this permanently closes the selected contract.
            </label>
          )}
          <button disabled={busy || !!view?.pending} type="submit">
            Review transaction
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
            <br />
            Ledger validity ends:{" "}
            {new Date(preview.validity.until).toISOString()} · slot{" "}
            {preview.validity.invalidHereafter}
          </p>
          <p className="mono wrap">{preview.txId}</p>
          <details>
            <summary>Review transaction outputs</summary>
            {preview.expectedOutputs.map((o, i) => (
              <div className="identity" key={i}>
                <strong>
                  {o.label || "Change / output"} · {ada(o.value.lovelace)} tADA
                </strong>
                <p className="mono wrap">{o.address}</p>
                {Object.entries(o.value)
                  .filter(([unit]) => unit !== "lovelace")
                  .map(([unit, qty]) => (
                    <p className="mono wrap" key={unit}>
                      Asset {unit}: {qty}
                    </p>
                  ))}
              </div>
            ))}
          </details>
          <Signing preview={preview} busy={busy} submit={submit} />{" "}
          <button
            className="ghost"
            disabled={busy}
            onClick={() => setPreview(null)}
          >
            Cancel
          </button>
        </div>
      )}
    </section>
  );
  const technical = (
    <details className="panel technical">
      <summary>Technical deployment details & native assets</summary>
      {(["settings", "account"] as const).map((k) => (
        <div key={k} className="identity">
          <strong>{k === "settings" ? "Settings" : "Account"}</strong>
          <p className="mono wrap">{view?.[k]?.address || "Not created"}</p>
          {view?.[k] && (
            <>
              <p className="mono wrap">Policy {view[k]!.policyId}</p>
              <p className="mono wrap">NFT unit {view[k]!.unit}</p>
              <a
                href={explorer(view[k]!.creationTxId)}
                target="_blank"
                rel="noreferrer"
              >
                View creation transaction ↗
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
    </details>
  );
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
        <nav aria-label="Workspace">
          {pages.map(([id, label]) => (
            <button
              key={id}
              className={"nav " + (tab === id ? "active" : "")}
              aria-current={tab === id ? "page" : undefined}
              disabled={busy}
              onClick={() => navigate(id)}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <span className="dot" /> PREPROD TESTNET
          <p>
            Non-custodial treasury
            <br />
            v0.1.0g · Review V-B
          </p>
        </div>
      </aside>
      <main>
        <header className="topbar">
          <div>
            <span className="eyebrow">BUSINESS FINANCE / PREPROD</span>
            <h1>{pages.find(([id]) => id === tab)?.[1]}</h1>
          </div>
          <div className="wallet">
            <div className="wallet-identity">
              <strong>
                {wallet && walletName
                  ? (wallets()[walletName]?.name || walletName) +
                    " · " +
                    (view?.role || "Disconnected")
                  : "Wallet disconnected"}
              </strong>
              <span className="muted" title={view?.change || undefined}>
                {view?.change
                  ? view.change.slice(0, 16) + "…" + view.change.slice(-8)
                  : "Connect a Preprod wallet"}
              </span>
              <div className="wallet-balance">
                <span className="muted">Wallet balance · Preprod</span>
                <strong>
                  {wallet && walletBalance !== null
                    ? ada(walletBalance) + " tADA"
                    : "—"}
                </strong>
              </div>
            </div>
            <div className="wallet-controls">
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
                  className="ghost"
                  disabled={busy}
                  onClick={() => {
                    setWalletBalance(null);
                    setWallet(null);
                    setWalletName("");
                    setSessionChange(null);
                    setView((v) =>
                      v ? { ...v, role: "Disconnected", change: null } : v,
                    );
                    void api<View>("state")
                      .then(setView)
                      .catch(() => {});
                    setPreview(null);
                    setMessage("Wallet disconnected.");
                  }}
                >
                  Disconnect
                </button>
              )}
            </div>
          </div>
        </header>
        <div className="content">
          <div className="instance">
            <div>
              <strong>
                {historical
                  ? "AGILEFI001"
                  : (view?.instanceId ?? "Loading instance…")}
              </strong>{" "}
              <span
                className={
                  "status " + (!historical && active ? "green" : "neutral")
                }
              >
                {historical
                  ? "CLOSED · ARCHIVED"
                  : !view
                    ? "LOADING"
                    : active
                      ? "ACTIVE ACCOUNT"
                      : view.accountLive
                        ? "ACCOUNT LIVE · SETTINGS UNAVAILABLE"
                        : closed
                          ? "CLOSED ACCOUNT"
                          : view.account
                            ? "NO LIVE UTXO"
                            : view.settingsLive
                              ? "SETTINGS READY · OPEN ACCOUNT"
                              : view.settings
                                ? "SETTINGS NOT LIVE"
                                : "NOT CREATED"}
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
            {busy
              ? syncing
                ? "Checking wallet synchronization on Preprod…"
                : "Working…"
              : message ||
                (historical
                  ? "Archived lifecycle evidence · read-only."
                  : wallet
                    ? "Wallet connected · role is determined by live state."
                    : "Connect a verified Preprod wallet to review transactions.")}
          </div>
          {!historical && view?.pending && (
            <Pending row={view.pending} busy={busy} check={recover} />
          )}
          {tab === "history" || historical ? (
            <section className="panel">
              <h2>
                {historical
                  ? "Definitive Preprod test records"
                  : "Transaction history"}
              </h2>
              <p className="muted">
                {historical
                  ? "Archived evidence — no chain writes."
                  : "Recorded operations and indexed confirmations. Unresolved entries are local records; external operations without a record are not indexed here."}
              </p>
              <History
                key={tab}
                rows={historical ? archive : (view?.history ?? [])}
                verified={verified}
                busy={busy}
                onVerify={onVerify}
              />
            </section>
          ) : tab === "dashboard" ? (
            <>
              {view?.accountLive ? (
                <>
                  <div className="metrics">
                    <section className="panel metric">
                      <div className="section-label">Treasury balance</div>
                      <div className="big">
                        {ada(view.balanceLovelace)} <small>tADA</small>
                      </div>
                      <p className="muted">Treasury held on-chain</p>
                    </section>
                    <section className="panel metric">
                      <div className="section-label">Budget used</div>
                      <div className="big">
                        {ada(view.spentLovelace)} <small>tADA</small>
                      </div>
                      <p className="muted">Cumulative Finance spending</p>
                    </section>
                    <section className="panel metric">
                      <div className="section-label">Available budget</div>
                      <div className="big">
                        {view.current ? ada(view.remainingLovelace) : "—"}{" "}
                        <small>tADA</small>
                      </div>
                      <p className="muted">Under active policy</p>
                    </section>
                  </div>
                  <div className="overview-grid">
                    {budgetCard}
                    <section className="panel">
                      <h2>Quick actions</h2>
                      <div className="actions">
                        <button
                          disabled={busy}
                          onClick={() => navigate("payments")}
                        >
                          Pay supplier
                        </button>
                        <button
                          className="ghost"
                          disabled={busy}
                          onClick={() => navigate("account")}
                        >
                          Deposit / recover funds
                        </button>
                        <button
                          className="ghost"
                          disabled={busy}
                          onClick={() => navigate("policies")}
                        >
                          Manage policy
                        </button>
                      </div>
                    </section>
                  </div>
                </>
              ) : (
                <section className="panel">
                  <h2>
                    {newAccount
                      ? "Create a business account"
                      : closed
                        ? "Business account closed"
                        : view
                          ? "Account not live"
                          : "Loading account"}
                  </h2>
                  <p>
                    {newAccount
                      ? "Configure the financial policy, confirm Settings, then open the Account."
                      : closed
                        ? "Review the recovery evidence in transaction history."
                        : "Refresh state or inspect deployment details before proceeding."}
                  </p>
                  <button
                    disabled={busy}
                    onClick={() =>
                      navigate(
                        newAccount ? "account" : closed ? "history" : "account",
                      )
                    }
                  >
                    {newAccount
                      ? "Open creation workflow"
                      : closed
                        ? "View history"
                        : "Business account"}
                  </button>
                </section>
              )}
              <section className="panel">
                <div className="row">
                  <h2>Recent transactions</h2>
                  <button
                    className="ghost mini"
                    disabled={busy}
                    onClick={() => navigate("history")}
                  >
                    View history
                  </button>
                </div>
                <History
                  compact
                  rows={view?.history ?? []}
                  verified={verified}
                  busy={busy}
                  onVerify={onVerify}
                />
              </section>
              {technical}
            </>
          ) : tab === "account" ? (
            <>
              {newAccount && (
                <section className="panel">
                  <h2>Create a business account</h2>
                  <div className="steps">
                    <div
                      className={
                        "step " +
                        (!view?.settingsLive && !view?.pending ? "current" : "")
                      }
                    >
                      1 · Configure and create Settings
                    </div>
                    <div className={"step " + (view?.pending ? "current" : "")}>
                      2 · Confirm Settings
                    </div>
                    <div
                      className={
                        "step " +
                        (view?.settingsLive && !view?.pending ? "current" : "")
                      }
                    >
                      3 · Open Account
                    </div>
                  </div>
                  <p className="muted">
                    Separate on-chain transactions. Verify confirmation before
                    continuing.
                  </p>
                </section>
              )}
              <div className="workspace-grid">
                <section className="panel">
                  <h2>Business account</h2>
                  {view?.accountLive ? (
                    <>
                      <div className="big">
                        {ada(view.balanceLovelace)} <small>tADA</small>
                      </div>
                      <p>
                        Deposits increase treasury funds without resetting
                        Finance spending.
                      </p>
                    </>
                  ) : (
                    <p>
                      {closed
                        ? "Account closed."
                        : newAccount
                          ? "Account not yet created."
                          : "No live account UTxO."}
                    </p>
                  )}
                  <p className="muted">
                    Owner recovery is available for a live account even after
                    Settings closure.
                  </p>
                </section>
                {operationPanel}
              </div>
              {technical}
            </>
          ) : tab === "payments" ? (
            <div className="workspace-grid">
              {operationPanel}
              <div className="stack">
                <section className="panel">
                  <h2>Payment permissions</h2>
                  <p>
                    <strong>Owner:</strong> authorized suppliers only; treasury
                    funds and minimum continuation apply. Does not consume
                    Finance budget.
                  </p>
                  <p>
                    <strong>Finance:</strong> authorized suppliers only;
                    cumulative budget applies.
                  </p>
                  <p className="muted">
                    Current wallet role: {view?.role || "Disconnected"}
                  </p>
                </section>
                {budgetCard}
              </div>
            </div>
          ) : (
            <>
              <div className="workspace-grid">
                <div className="stack">
                  <PolicyCard
                    title="Active policy"
                    policy={view?.current ?? null}
                  />
                  <PolicyCard
                    title="Pending policy"
                    policy={view?.next ?? null}
                    after={view?.applyAfter}
                  />
                  <p className="muted">
                    A proposal does not change the active policy until Apply is
                    confirmed.
                  </p>
                </div>
                {operationPanel}
              </div>
              {technical}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
