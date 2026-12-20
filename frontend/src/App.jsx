import { useState, useEffect, useCallback } from 'react'

const BASE = '/api/v1'
const list = (d) => (Array.isArray(d) ? d : d?.content ?? d?.items ?? d?.entries ?? [])
const money = (n) => Number(n ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2))
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d } catch { return d } }

async function api(path, { method = 'GET', body, token, key, onAuthFail } = {}) {
  let res
  try {
    res = await fetch(BASE + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new Error('Backend se connect nahi ho paya. Docker container (port 8081) chal raha hai?')
  }
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { /* non-JSON response */ }
  if (res.status === 401 && token) onAuthFail?.()
  if (!res.ok || json?.success === false) throw new Error(json?.message || `Request fail hui (${res.status})`)
  return json?.data
}

function Auth({ onLogin, notify }) {
  const [mode, setMode] = useState('login')
  const [f, setF] = useState({ firstName: '', lastName: '', email: '', password: '' })
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    try {
      if (mode === 'register') await api('/auth/register', { method: 'POST', body: f })
      const d = await api('/auth/login', { method: 'POST', body: { email: f.email, password: f.password } })
      onLogin(d.token, d.user)
    } catch (err) { notify(err.message, false) }
    setBusy(false)
  }

  return (
    <div className="auth">
      <div className="panel">
        <h2>{mode === 'login' ? 'Sign in to Ledger' : 'Create your account'}</h2>
        <form onSubmit={submit}>
          {mode === 'register' && (<>
            <label>First name</label><input required value={f.firstName} onChange={set('firstName')} />
            <label>Last name</label><input required value={f.lastName} onChange={set('lastName')} />
          </>)}
          <label>Email</label><input required type="email" value={f.email} onChange={set('email')} />
          <label>Password</label><input required type="password" value={f.password} onChange={set('password')} />
          <button className="go" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Register and sign in'}</button>
        </form>
        <p className="empty">
          {mode === 'login' ? 'Naya user? ' : 'Pehle se account hai? '}
          <button className="link" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
            {mode === 'login' ? 'Register' : 'Sign in'}
          </button>
        </p>
      </div>
    </div>
  )
}

function Dashboard({ token, user, logout, notify }) {
  const [accounts, setAccounts] = useState([])
  const [balances, setBalances] = useState({})
  const [selected, setSelected] = useState(null)
  const [entries, setEntries] = useState([])
  const [recent, setRecent] = useState(() => read('recentTx', []))
  const [tab, setTab] = useState('transfer')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ from: '', to: '', amount: '', desc: '', name: '', type: 'ASSET', depAcc: '', depAmt: '', depDesc: 'Top up' })
  const setF = (k) => (e) => setForm((p) => ({ ...p, [k]: e.target.value }))

  const call = useCallback((path, o = {}) => api(path, { ...o, token, onAuthFail: logout }), [token, logout])

  const load = useCallback(async () => {
    try {
      const accs = list(await call('/accounts'))
      setAccounts(accs)
      const bal = {}
      await Promise.all(accs.map(async (a) => {
        try { const d = await call(`/accounts/${a.id}/balance`); bal[a.id] = d?.balance ?? d } catch { bal[a.id] = null }
      }))
      setBalances(bal)
      setSelected((s) => (accs.find((a) => a.id === s) ? s : accs[0]?.id ?? null))
      setForm((p) => ({
        ...p,
        from: accs.find((a) => a.id === p.from) ? p.from : accs[0]?.id ?? '',
        depAcc: accs.find((a) => a.id === p.depAcc) ? p.depAcc : accs[0]?.id ?? '',
      }))
    } catch (err) { notify(err.message, false) }
  }, [call, notify])

  const loadEntries = useCallback(async () => {
    if (!selected) { setEntries([]); return }
    try {
      const es = list(await call(`/accounts/${selected}/entries`))
      setEntries([...es].sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''))))
    } catch (err) { setEntries([]); notify(err.message, false) }
  }, [call, selected, notify])

  useEffect(() => { load() }, [load])
  useEffect(() => { loadEntries() }, [loadEntries])
  useEffect(() => { localStorage.setItem('recentTx', JSON.stringify(recent)) }, [recent])

  async function run(fn, okMsg) {
    setBusy(true)
    try { await fn(); notify(okMsg, true); await load(); await loadEntries() } catch (err) { notify(err.message, false) }
    setBusy(false)
  }

  const amountOf = (v) => { const n = Number(v); if (!(n > 0)) throw new Error('Amount 0 se zyada hona chahiye'); return Math.round(n * 100) / 100 }

  const transfer = (e) => { e.preventDefault(); run(async () => {
    const amount = amountOf(form.amount), to = form.to.trim()
    if (!form.from) throw new Error('Pehle ek account banao')
    if (!to) throw new Error('Receiver account ID daalo')
    if (to === form.from) throw new Error('Sender aur receiver same nahi ho sakte')
    const d = await call('/transactions', { method: 'POST', key: uid(), body: {
      description: form.desc.trim() || 'Transfer',
      entries: [{ accountId: form.from, amount, type: 'DEBIT' }, { accountId: to, amount, type: 'CREDIT' }] } })
    setRecent((r) => [{ id: d?.id, desc: form.desc.trim() || 'Transfer', amount, from: form.from, to, reversed: false }, ...r].slice(0, 15))
    setForm((p) => ({ ...p, amount: '', desc: '' }))
  }, 'Transfer posted') }

  const deposit = (e) => { e.preventDefault(); run(async () => {
    const amount = amountOf(form.depAmt)
    if (!form.depAcc) throw new Error('Pehle ek account banao')
    await call('/transactions/deposit', { method: 'POST', key: uid(), body: { accountId: form.depAcc, amount, description: form.depDesc.trim() || 'Top up' } })
    setForm((p) => ({ ...p, depAmt: '' }))
  }, 'Deposit posted') }

  const createAcc = (e) => { e.preventDefault(); run(async () => {
    if (!form.name.trim()) throw new Error('Account ka naam daalo')
    await call('/accounts', { method: 'POST', body: { name: form.name.trim(), type: form.type } })
    setForm((p) => ({ ...p, name: '' }))
  }, 'Account created') }

  const reverse = (tx) => run(async () => {
    await call(`/transactions/${tx.id}/reverse`, { method: 'POST' })
    setRecent((r) => r.map((x) => (x.id === tx.id ? { ...x, reversed: true } : x)))
  }, 'Transaction reversed')

  const copy = async (text) => { try { await navigator.clipboard.writeText(text); notify('Account ID copied', true) } catch { notify('Copy nahi hua, ID select karke copy karo', false) } }
  const name = (id) => accounts.find((a) => a.id === id)?.name ?? id?.slice(0, 8) + '…'
  const sel = accounts.find((a) => a.id === selected)

  return (<>
    <div className="top"><b>Ledger</b><span>{user?.firstName} {user?.lastName} <button className="ghost" onClick={logout}>Sign out</button></span></div>
    <div className="wrap">
      <div>
        <div className="panel">
          <h2>Your accounts</h2>
          {accounts.length === 0 && <div className="empty">Abhi koi account nahi hai. Right side se "New account" banao.</div>}
          <div className="accts">
            {accounts.map((a) => (
              <button key={a.id} className={'acct' + (a.id === selected ? ' on' : '')} onClick={() => setSelected(a.id)}>
                {a.name}<small>{a.type}</small>
                <div className="bal">{balances[a.id] == null ? '—' : money(balances[a.id])}</div>
              </button>
            ))}
          </div>
          {sel && <p className="id">ID: {sel.id} <button className="link" onClick={() => copy(sel.id)}>Copy</button></p>}
        </div>
        <div className="panel">
          <h2>Entries{sel ? ` — ${sel.name}` : ''}</h2>
          {entries.length === 0 ? <div className="empty">Is account mein abhi koi entry nahi hai.</div> : (
            <table><thead><tr><th>Date</th><th>Details</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead><tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td>{e.createdAt ? new Date(e.createdAt).toLocaleString() : '—'}</td>
                  <td>{e.description ?? e.transaction?.description ?? e.type}</td>
                  <td className="num dr">{e.type === 'DEBIT' ? money(e.amount) : ''}</td>
                  <td className="num cr">{e.type === 'CREDIT' ? money(e.amount) : ''}</td>
                </tr>))}
            </tbody></table>)}
        </div>
      </div>
      <div>
        <div className="panel">
          <div className="tabs">
            {[['transfer', 'Transfer'], ['deposit', 'Deposit'], ['account', 'New account']].map(([k, l]) => (
              <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>))}
          </div>
          {tab === 'transfer' && <form onSubmit={transfer}>
            <label>From</label>
            <select value={form.from} onChange={setF('from')}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({money(balances[a.id])})</option>)}</select>
            <label>To (account ID)</label>
            <input value={form.to} onChange={setF('to')} placeholder="Receiver ka account ID" list="own" />
            <datalist id="own">{accounts.filter((a) => a.id !== form.from).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</datalist>
            <label>Amount</label><input type="number" step="0.01" min="0.01" value={form.amount} onChange={setF('amount')} />
            <label>Description</label><input value={form.desc} onChange={setF('desc')} placeholder="Transfer" />
            <button className="go" disabled={busy}>Send money</button>
          </form>}
          {tab === 'deposit' && <form onSubmit={deposit}>
            <label>Account</label>
            <select value={form.depAcc} onChange={setF('depAcc')}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
            <label>Amount</label><input type="number" step="0.01" min="0.01" value={form.depAmt} onChange={setF('depAmt')} />
            <label>Description</label><input value={form.depDesc} onChange={setF('depDesc')} />
            <button className="go" disabled={busy}>Add funds</button>
          </form>}
          {tab === 'account' && <form onSubmit={createAcc}>
            <label>Name</label><input value={form.name} onChange={setF('name')} placeholder="e.g. Savings" />
            <label>Type</label>
            <select value={form.type} onChange={setF('type')}>{['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'].map((t) => <option key={t}>{t}</option>)}</select>
            <button className="go" disabled={busy}>Create account</button>
          </form>}
        </div>
        <div className="panel">
          <h2>Recent transfers</h2>
          {recent.length === 0 ? <div className="empty">Is browser se bheje gaye transfers yahan dikhenge.</div> : (
            <table><tbody>{recent.map((t) => (
              <tr key={t.id}>
                <td>{t.desc}<div className="id">{name(t.from)} → {name(t.to)}</div></td>
                <td className="num">{money(t.amount)}</td>
                <td className="num">{t.reversed ? <span className="empty">Reversed</span> : <button className="link" disabled={busy || !t.id} onClick={() => reverse(t)}>Reverse</button>}</td>
              </tr>))}</tbody></table>)}
        </div>
      </div>
    </div>
  </>)
}

export default function App() {
  const [token, setToken] = useState(() => localStorage.getItem('token'))
  const [user, setUser] = useState(() => read('user', null))
  const [toast, setToast] = useState(null)

  const notify = useCallback((msg, ok) => setToast({ msg, ok, n: Date.now() }), [])
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 4000); return () => clearTimeout(t) }, [toast])

  const onLogin = (t, u) => { localStorage.setItem('token', t); localStorage.setItem('user', JSON.stringify(u)); setToken(t); setUser(u) }
  const logout = useCallback(() => { localStorage.removeItem('token'); localStorage.removeItem('user'); setToken(null); setUser(null) }, [])

  return (<>
    {token ? <Dashboard token={token} user={user} logout={logout} notify={notify} /> : <Auth onLogin={onLogin} notify={notify} />}
    {toast && <div className={'toast ' + (toast.ok ? 'ok' : 'bad')} role="status">{toast.msg}</div>}
  </>)
}
