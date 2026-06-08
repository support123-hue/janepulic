require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const fs = require('fs/promises');

const app = express();
const PORT = process.env.PORT || 10000;
const JWT_SECRET = process.env.JWT_SECRET || 'change-this-secret-before-production';
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'ChangeMe123!';
const CONTACT_PHONE = process.env.CONTACT_PHONE || '0729447922';
const DATA_FILE = path.join(__dirname, 'data', 'local-db.json');

const PUBLIC_ROLES = ['supporter','volunteer','mobilizer','community_contact','digital_supporter'];
const STAFF_ROLES = ['admin','jane','developer','finance','manager'];
const ALL_ROLES = [...PUBLIC_ROLES, ...STAFF_ROLES];
const STAFF_MANAGEMENT_ROLES = ['admin','jane','developer'];

let pool = null;
if (process.env.DATABASE_URL) {
  pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false });
}

app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 250, standardHeaders: true, legacyHeaders: false }));
app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false }));
app.use(express.static(path.join(__dirname, 'public')));

const defaultDb = { users: [], contributions: [], messages: [], audits: [], settings: [] };
function dbWithDefaults(db) { return { ...defaultDb, ...(db || {}), settings: (db && db.settings) || [] }; }
const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
const now = () => new Date().toISOString();
const clean = (v) => String(v || '').trim();
const phoneClean = (v) => clean(v).replace(/\s+/g, '');

async function readLocal() {
  try { return dbWithDefaults(JSON.parse(await fs.readFile(DATA_FILE, 'utf8'))); }
  catch { await fs.mkdir(path.dirname(DATA_FILE), { recursive: true }); await fs.writeFile(DATA_FILE, JSON.stringify(defaultDb, null, 2)); return { ...defaultDb }; }
}
async function writeLocal(db) { await fs.writeFile(DATA_FILE, JSON.stringify(db, null, 2)); }
async function query(sql, params = []) {
  if (!pool) throw new Error('NO_DATABASE');
  const result = await pool.query(sql, params);
  return result;
}

async function initDb() {
  if (pool) {
    await query(`CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, full_name TEXT NOT NULL, phone TEXT UNIQUE NOT NULL, email TEXT, password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'supporter', constituency TEXT, ward TEXT, location TEXT, interests TEXT,
      consent BOOLEAN NOT NULL DEFAULT false, status TEXT NOT NULL DEFAULT 'active', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await query(`CREATE TABLE IF NOT EXISTS contributions (
      id TEXT PRIMARY KEY, user_id TEXT, full_name TEXT, phone TEXT NOT NULL, amount NUMERIC NOT NULL,
      method TEXT NOT NULL DEFAULT 'manual_mpesa', mpesa_code TEXT, status TEXT NOT NULL DEFAULT 'pending', note TEXT,
      checkout_request_id TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await query(`CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, user_id TEXT, full_name TEXT, phone TEXT, category TEXT, message TEXT NOT NULL,
      constituency TEXT, ward TEXT, status TEXT NOT NULL DEFAULT 'new', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await query(`CREATE TABLE IF NOT EXISTS audits (
      id TEXT PRIMARY KEY, user_id TEXT, action TEXT NOT NULL, ip TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await query(`CREATE TABLE IF NOT EXISTS platform_settings (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await query('CREATE INDEX IF NOT EXISTS idx_users_role ON users(role)');
    await query('CREATE INDEX IF NOT EXISTS idx_users_location ON users(constituency, ward)');
    await query('CREATE INDEX IF NOT EXISTS idx_contributions_status ON contributions(status)');
    await query('CREATE INDEX IF NOT EXISTS idx_contributions_phone ON contributions(phone)');
    await query('CREATE INDEX IF NOT EXISTS idx_messages_status ON messages(status)');
    const admin = await query('SELECT id FROM users WHERE phone=$1 OR email=$2 LIMIT 1', [ADMIN_USERNAME, ADMIN_USERNAME]);
    if (admin.rowCount === 0) {
      const hash = await bcrypt.hash(ADMIN_PASSWORD, 12);
      await query(`INSERT INTO users(id, full_name, phone, email, password_hash, role, consent, status)
        VALUES($1,$2,$3,$4,$5,'admin',true,'active')`, [uid(), 'Platform Administrator', ADMIN_USERNAME, 'admin@janekibati.local', hash]);
    }
  } else {
    const db = await readLocal();
    const exists = db.users.some(u => u.phone === ADMIN_USERNAME || u.email === ADMIN_USERNAME || u.role === 'admin');
    if (!exists) {
      db.users.push({ id: uid(), full_name: 'Platform Administrator', phone: ADMIN_USERNAME, email: 'admin@janekibati.local', password_hash: await bcrypt.hash(ADMIN_PASSWORD, 12), role: 'admin', consent: true, status: 'active', created_at: now() });
      await writeLocal(db);
    }
  }
  await seedConfiguredStaff();
}

async function seedConfiguredStaff() {
  const raw = process.env.STAFF_ACCOUNTS;
  if (!raw) return;
  let accounts = [];
  try { accounts = JSON.parse(raw); } catch { return; }
  if (!Array.isArray(accounts)) return;
  for (const account of accounts) {
    const fullName = clean(account.fullName || account.name);
    const phone = phoneClean(account.phone || account.login);
    const email = clean(account.email).toLowerCase();
    const password = String(account.password || '');
    const role = STAFF_ROLES.includes(account.role) ? account.role : 'manager';
    if (!fullName || !phone || password.length < 10) continue;
    const password_hash = await bcrypt.hash(password, 12);
    if (pool) {
      const existing = await query('SELECT id FROM users WHERE phone=$1 OR email=$2 LIMIT 1', [phone, email || phone]);
      if (existing.rowCount === 0) await query(`INSERT INTO users(id, full_name, phone, email, password_hash, role, consent, status) VALUES($1,$2,$3,$4,$5,$6,true,'active')`, [uid(), fullName, phone, email || null, password_hash, role]);
    } else {
      const db = await readLocal();
      if (!db.users.some(u => u.phone === phone || (email && u.email === email))) {
        db.users.push({ id: uid(), full_name: fullName, phone, email, password_hash, role, consent: true, status: 'active', created_at: now() });
        await writeLocal(db);
      }
    }
  }
}

function tokenFor(user) { return jwt.sign({ id: user.id, role: user.role, name: user.full_name }, JWT_SECRET, { expiresIn: '8h' }); }
function publicUser(user) { return { id: user.id, fullName: user.full_name, phone: user.phone, email: user.email, role: user.role, constituency: user.constituency, ward: user.ward, location: user.location, interests: user.interests, status: user.status }; }
async function getUserByLogin(login) {
  const value = phoneClean(login);
  if (pool) {
    const r = await query('SELECT * FROM users WHERE phone=$1 OR email=$1 LIMIT 1', [value]);
    return r.rows[0] || null;
  }
  const db = await readLocal();
  return db.users.find(u => u.phone === value || u.email === value) || null;
}
async function getUserById(id) {
  if (pool) { const r = await query('SELECT * FROM users WHERE id=$1 LIMIT 1', [id]); return r.rows[0] || null; }
  const db = await readLocal(); return db.users.find(u => u.id === id) || null;
}
async function audit(userId, action, req) {
  try {
    if (pool) await query('INSERT INTO audits(id,user_id,action,ip) VALUES($1,$2,$3,$4)', [uid(), userId || null, action, req.ip]);
    else { const db = await readLocal(); db.audits.push({ id: uid(), user_id: userId || null, action, ip: req.ip, created_at: now() }); await writeLocal(db); }
  } catch {}
}
function auth(required = true) { return async (req, res, next) => {
  const token = req.cookies.jane_session || (req.headers.authorization || '').replace('Bearer ', '');
  if (!token) return required ? res.status(401).json({ error: 'Login required' }) : next();
  try { const data = jwt.verify(token, JWT_SECRET); const user = await getUserById(data.id); if (!user) throw new Error('missing'); req.user = user; next(); }
  catch { return required ? res.status(401).json({ error: 'Session expired' }) : next(); }
};}
function adminOnly(req, res, next) { if (!req.user || !STAFF_ROLES.includes(req.user.role)) return res.status(403).json({ error: 'Access denied' }); next(); }
function staffManagerOnly(req, res, next) { if (!req.user || !STAFF_MANAGEMENT_ROLES.includes(req.user.role)) return res.status(403).json({ error: 'Only authorized senior team accounts can manage roles.' }); next(); }
function canEditContribution(role) { return ['admin','jane','developer','finance'].includes(role); }

app.post('/api/auth/register', async (req, res) => {
  const fullName = clean(req.body.fullName || req.body.name);
  const phone = phoneClean(req.body.phone);
  const email = clean(req.body.email).toLowerCase();
  const password = String(req.body.password || '');
  const role = PUBLIC_ROLES.includes(req.body.role) ? req.body.role : 'supporter';
  const constituency = clean(req.body.constituency);
  const ward = clean(req.body.ward);
  const location = clean(req.body.location);
  const interests = clean(req.body.interests);
  const consent = req.body.consent === true || req.body.consent === 'on' || req.body.consent === 'true';
  if (!fullName || !phone || password.length < 8 || !consent) return res.status(400).json({ error: 'Provide name, phone, password of at least 8 characters, and consent.' });
  const password_hash = await bcrypt.hash(password, 12);
  try {
    const id = uid();
    if (pool) await query(`INSERT INTO users(id,full_name,phone,email,password_hash,role,constituency,ward,location,interests,consent)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [id, fullName, phone, email || null, password_hash, role, constituency, ward, location, interests, consent]);
    else { const db = await readLocal(); if (db.users.some(u => u.phone === phone || (email && u.email === email))) return res.status(409).json({ error: 'This phone or email is already registered.' }); db.users.push({ id, full_name: fullName, phone, email, password_hash, role, constituency, ward, location, interests, consent, status: 'active', created_at: now() }); await writeLocal(db); }
    await audit(id, 'register_account', req);
    res.status(201).json({ message: 'Account created successfully. You can now login.' });
  } catch (e) { res.status(409).json({ error: 'This phone or email is already registered.' }); }
});

app.post('/api/auth/login', async (req, res) => {
  const login = clean(req.body.login || req.body.username || req.body.phone);
  const password = String(req.body.password || '');
  const user = await getUserByLogin(login);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ error: 'Invalid login details.' });
  if (user.status && user.status !== 'active') return res.status(403).json({ error: 'Account is not active.' });
  const token = tokenFor(user);
  res.cookie('jane_session', token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 8 * 60 * 60 * 1000 });
  await audit(user.id, 'login', req);
  res.json({ user: publicUser(user), dashboard: STAFF_ROLES.includes(user.role) ? '/admin' : '/account' });
});
app.post('/api/auth/logout', auth(false), async (req, res) => { if (req.user) await audit(req.user.id, 'logout', req); res.clearCookie('jane_session'); res.json({ ok: true }); });
app.get('/api/me', auth(), (req, res) => res.json({ user: publicUser(req.user), isAdmin: STAFF_ROLES.includes(req.user.role) }));

app.post('/api/support', auth(false), async (req, res) => {
  const user = req.user;
  const fullName = clean(req.body.fullName || req.body.name || (user && user.full_name));
  const phone = phoneClean(req.body.phone || (user && user.phone));
  const amount = Number(req.body.amount);
  const mpesaCode = clean(req.body.mpesaCode).toUpperCase();
  const note = clean(req.body.note);
  if (!phone || !amount || amount < 10) return res.status(400).json({ error: 'Provide a valid phone number and amount.' });
  const id = uid();
  if (pool) await query(`INSERT INTO contributions(id,user_id,full_name,phone,amount,method,mpesa_code,status,note) VALUES($1,$2,$3,$4,$5,'manual_mpesa',$6,$7,$8)`, [id, user ? user.id : null, fullName, phone, amount, mpesaCode || null, mpesaCode ? 'submitted' : 'pending', note]);
  else { const db = await readLocal(); db.contributions.push({ id, user_id: user ? user.id : null, full_name: fullName, phone, amount, method: 'manual_mpesa', mpesa_code: mpesaCode, status: mpesaCode ? 'submitted' : 'pending', note, created_at: now() }); await writeLocal(db); }
  await audit(user ? user.id : null, 'submit_support', req);
  res.status(201).json({ message: mpesaCode ? 'Support details received. The team will verify the M-Pesa confirmation.' : 'Support request saved. Use the M-Pesa details shown to complete payment.', reference: id });
});

app.post('/api/messages', auth(false), async (req, res) => {
  const user = req.user;
  const fullName = clean(req.body.fullName || req.body.name || (user && user.full_name));
  const phone = phoneClean(req.body.phone || (user && user.phone));
  const message = clean(req.body.message);
  const category = clean(req.body.category || 'General');
  const constituency = clean(req.body.constituency || (user && user.constituency));
  const ward = clean(req.body.ward || (user && user.ward));
  if (!message || message.length < 3) return res.status(400).json({ error: 'Write a message before submitting.' });
  const id = uid();
  if (pool) await query(`INSERT INTO messages(id,user_id,full_name,phone,category,message,constituency,ward) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [id, user ? user.id : null, fullName, phone, category, message, constituency, ward]);
  else { const db = await readLocal(); db.messages.push({ id, user_id: user ? user.id : null, full_name: fullName, phone, category, message, constituency, ward, status: 'new', created_at: now() }); await writeLocal(db); }
  await audit(user ? user.id : null, 'send_message', req);
  res.status(201).json({ message: 'Message received. Thank you for reaching the campaign team.' });
});

app.get('/api/account', auth(), async (req, res) => {
  let contributions = [], messages = [];
  if (pool) {
    contributions = (await query('SELECT id,amount,method,mpesa_code,status,note,created_at FROM contributions WHERE user_id=$1 OR phone=$2 ORDER BY created_at DESC LIMIT 50', [req.user.id, req.user.phone])).rows;
    messages = (await query('SELECT id,category,message,status,created_at FROM messages WHERE user_id=$1 OR phone=$2 ORDER BY created_at DESC LIMIT 50', [req.user.id, req.user.phone])).rows;
  } else {
    const db = await readLocal();
    contributions = db.contributions.filter(c => c.user_id === req.user.id || c.phone === req.user.phone).sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))).slice(0,50);
    messages = db.messages.filter(m => m.user_id === req.user.id || m.phone === req.user.phone).sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))).slice(0,50);
  }
  res.json({ user: publicUser(req.user), contributions, messages });
});

function getThemes(messages) {
  const keywords = ['women','youth','education','bursary','health','family','water','jobs','roads','business','security','development','church','school','market','farmer','mothers'];
  const counts = Object.fromEntries(keywords.map(k => [k, 0]));
  messages.forEach(m => { const t = (m.message || '').toLowerCase(); keywords.forEach(k => { if (t.includes(k)) counts[k] += 1; }); });
  return Object.entries(counts).filter(([,v])=>v>0).sort((a,b)=>b[1]-a[1]).map(([theme,count])=>({theme,count}));
}
app.get('/api/admin/summary', auth(), adminOnly, async (req, res) => {
  let users=[], contributions=[], messages=[];
  if (pool) {
    users = (await query('SELECT id,full_name,phone,email,role,constituency,ward,location,status,created_at FROM users ORDER BY created_at DESC')).rows;
    contributions = (await query('SELECT * FROM contributions ORDER BY created_at DESC')).rows;
    messages = (await query('SELECT * FROM messages ORDER BY created_at DESC')).rows;
  } else { const db = await readLocal(); users = db.users.map(({password_hash,...u})=>u).sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))); contributions = db.contributions.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))); messages = db.messages.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))); }
  const supporters = users.filter(u => !['admin','jane','developer','finance','manager'].includes(u.role));
  const total = contributions.filter(c => c.status === 'confirmed').reduce((s,c)=>s+Number(c.amount||0),0);
  res.json({
    stats: { totalSupporters: supporters.length, totalRaised: total, totalContributions: contributions.length, totalMessages: messages.length, pending: contributions.filter(c=>c.status==='pending').length, confirmed: contributions.filter(c=>c.status==='confirmed').length, submitted: contributions.filter(c=>c.status==='submitted').length },
    users, contributions, messages, themes: getThemes(messages)
  });
});
app.patch('/api/admin/contributions/:id', auth(), adminOnly, async (req, res) => {
  if (!canEditContribution(req.user.role)) return res.status(403).json({ error: 'This account cannot update contribution status.' });
  const status = ['pending','submitted','confirmed','rejected'].includes(req.body.status) ? req.body.status : null;
  if (!status) return res.status(400).json({ error: 'Invalid status.' });
  if (pool) await query('UPDATE contributions SET status=$1 WHERE id=$2', [status, req.params.id]);
  else { const db = await readLocal(); const c = db.contributions.find(x=>x.id===req.params.id); if (c) c.status = status; await writeLocal(db); }
  await audit(req.user.id, `update_contribution_${status}`, req);
  res.json({ ok: true });
});

app.patch('/api/admin/users/:id', auth(), adminOnly, staffManagerOnly, async (req, res) => {
  const nextRole = ALL_ROLES.includes(req.body.role) ? req.body.role : null;
  const nextStatus = ['active','inactive','suspended'].includes(req.body.status) ? req.body.status : null;
  if (!nextRole && !nextStatus) return res.status(400).json({ error: 'Choose a valid role or status.' });
  if (req.params.id === req.user.id && nextStatus && nextStatus !== 'active') return res.status(400).json({ error: 'You cannot deactivate your own account.' });
  if (pool) {
    const sets = []; const values = [];
    if (nextRole) { values.push(nextRole); sets.push(`role=$${values.length}`); }
    if (nextStatus) { values.push(nextStatus); sets.push(`status=$${values.length}`); }
    values.push(req.params.id);
    await query(`UPDATE users SET ${sets.join(', ')} WHERE id=$${values.length}`, values);
  } else {
    const db = await readLocal();
    const user = db.users.find(u => u.id === req.params.id);
    if (user) { if (nextRole) user.role = nextRole; if (nextStatus) user.status = nextStatus; }
    await writeLocal(db);
  }
  await audit(req.user.id, `update_user_${req.params.id}`, req);
  res.json({ ok: true });
});

app.get('/api/admin/audits', auth(), adminOnly, async (req, res) => {
  let audits = [];
  if (pool) audits = (await query('SELECT id,user_id,action,ip,created_at FROM audits ORDER BY created_at DESC LIMIT 250')).rows;
  else { const db = await readLocal(); audits = db.audits.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))).slice(0,250); }
  res.json({ audits });
});

app.get('/api/admin/settings', auth(), adminOnly, async (req, res) => {
  const defaults = { platformName: 'Jane Mwende Kibati Support Platform', contactPhone: CONTACT_PHONE, paymentNumber: CONTACT_PHONE, accountReference: 'Jane Support' };
  if (pool) {
    const rows = (await query('SELECT key,value FROM platform_settings')).rows;
    rows.forEach(r => defaults[r.key] = r.value);
  } else {
    const db = await readLocal();
    (db.settings || []).forEach(r => defaults[r.key] = r.value);
  }
  res.json({ settings: defaults, roles: { public: PUBLIC_ROLES, staff: STAFF_ROLES } });
});

app.post('/api/mpesa/stk-push', auth(false), async (req, res) => {
  // Daraja-ready endpoint. It activates only after credentials are added in Render environment variables.
  const configured = process.env.MPESA_CONSUMER_KEY && process.env.MPESA_CONSUMER_SECRET && process.env.MPESA_SHORTCODE && process.env.MPESA_PASSKEY;
  if (!configured) return res.status(503).json({ error: 'M-Pesa STK Push is not active yet. Manual M-Pesa support is available.' });
  res.status(501).json({ error: 'Daraja credentials detected. Live STK Push implementation will be enabled in the payments part.' });
});
app.post('/api/mpesa/callback', async (req, res) => { await audit(null, 'mpesa_callback_received', req); res.json({ ResultCode: 0, ResultDesc: 'Accepted' }); });

app.get('/account', (req,res)=>res.sendFile(path.join(__dirname,'public','account.html')));
app.get('/admin', (req,res)=>res.sendFile(path.join(__dirname,'public','admin.html')));
app.get('/login', (req,res)=>res.sendFile(path.join(__dirname,'public','login.html')));
app.get('/register', (req,res)=>res.sendFile(path.join(__dirname,'public','register.html')));
app.get('*', (req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));

initDb().then(()=>app.listen(PORT, () => console.log(`Jane Mwende Kibati Support Platform running on port ${PORT}`))).catch(err => { console.error(err); process.exit(1); });
