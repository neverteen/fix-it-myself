import { neon } from '@neondatabase/serverless';
import nodemailer from 'nodemailer';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';

const json = (res, status, body) => res.status(status).json(body);
const hash = value => createHash('sha256').update(value).digest('hex');
const sql = () => neon(process.env.DATABASE_URL || process.env.POSTGRES_URL);
let schemaReady;

async function ensureSchema(db) {
  if (!schemaReady) schemaReady = (async () => {
    await db`CREATE TABLE IF NOT EXISTS users (id text PRIMARY KEY, email text UNIQUE NOT NULL, name text NOT NULL, password_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`;
    await db`ALTER TABLE users ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'client'`;
    await db`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified boolean NOT NULL DEFAULT true`;
    await db`CREATE TABLE IF NOT EXISTS sessions (token_hash text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL)`;
    await db`CREATE TABLE IF NOT EXISTS repairs (id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, category text NOT NULL, title text NOT NULL, description text NOT NULL, risk text NOT NULL, status text NOT NULL, photo_data text, checklist jsonb NOT NULL DEFAULT '[]', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`;
    await db`ALTER TABLE repairs ADD COLUMN IF NOT EXISTS master_id text REFERENCES users(id) ON DELETE SET NULL`;
    await db`ALTER TABLE repairs ADD COLUMN IF NOT EXISTS completion_note text`;
    await db`ALTER TABLE repairs ADD COLUMN IF NOT EXISTS city text NOT NULL DEFAULT ''`;
    await db`CREATE TABLE IF NOT EXISTS auth_tokens (token_hash text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, purpose text NOT NULL, expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`;
    await db`CREATE TABLE IF NOT EXISTS master_profiles (user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, specialty text NOT NULL DEFAULT 'Другое', city text NOT NULL DEFAULT '', experience_years integer NOT NULL DEFAULT 0, about text NOT NULL DEFAULT '')`;
    await db`CREATE TABLE IF NOT EXISTS reviews (repair_id text PRIMARY KEY REFERENCES repairs(id) ON DELETE CASCADE, master_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, client_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5), comment text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now())`;
    await db`CREATE TABLE IF NOT EXISTS repair_events (id text PRIMARY KEY, repair_id text NOT NULL REFERENCES repairs(id) ON DELETE CASCADE, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, event text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`;
    await db`CREATE TABLE IF NOT EXISTS repair_offers (id text PRIMARY KEY, repair_id text NOT NULL REFERENCES repairs(id) ON DELETE CASCADE, master_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, price integer NOT NULL CHECK (price BETWEEN 100 AND 10000000), description text NOT NULL, status text NOT NULL DEFAULT 'pending', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(repair_id, master_id))`;
    await db`CREATE TABLE IF NOT EXISTS repair_messages (id text PRIMARY KEY, repair_id text NOT NULL REFERENCES repairs(id) ON DELETE CASCADE, master_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, sender_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000), created_at timestamptz NOT NULL DEFAULT now())`;
    await db`CREATE TABLE IF NOT EXISTS user_tools (user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, name text NOT NULL, PRIMARY KEY(user_id,name))`;
    await db`CREATE INDEX IF NOT EXISTS repairs_user_date ON repairs(user_id, created_at DESC)`;
    await db`CREATE INDEX IF NOT EXISTS repair_messages_thread_date ON repair_messages(repair_id, master_id, created_at DESC)`;
    if (process.env.ENABLE_DEMO_ACCOUNTS === 'true' && process.env.DEMO_ACCOUNT_PASSWORD?.length >= 16) await seedDemoData(db);
  })().catch(error => { schemaReady = null; throw error; });
  await schemaReady;
}

async function seedDemoData(db, resetProfiles = false) {
  const demoPassword = process.env.DEMO_ACCOUNT_PASSWORD;
  if (!demoPassword || demoPassword.length < 16) throw new Error('Demo password must contain at least 16 characters');
  const accounts = [
    ['demo-client', 'client.demo@domservice.example', 'Анна (демо)', 'client'],
    ['demo-client-astana', 'client.astana@domservice.example', 'Данияр (демо)', 'client'],
    ['demo-master', 'master.demo@domservice.example', 'Алексей (демо)', 'master'],
    ['demo-master-2', 'master2.demo@domservice.example', 'Марат (демо)', 'master'],
    ['demo-master-astana', 'master.astana@domservice.example', 'Айгерим (демо)', 'master'],
    ['demo-master-almaty', 'master.almaty@domservice.example', 'Руслан (демо)', 'master'],
  ];
  for (const [id, email, name, role] of accounts) {
    await db`INSERT INTO users (id,email,name,password_hash,role,email_verified) VALUES (${id},${email},${name},${passwordHash(demoPassword)},${role},true) ON CONFLICT (id) DO UPDATE SET password_hash=excluded.password_hash,email_verified=true`;
  }
  const profiles = [
    ['demo-master', 'Сантехника', 'Кызылорда', 7, 'Ремонтирую смесители и трубы. Стоимость согласовываю до начала работ.'],
    ['demo-master-2', 'Сантехника', 'Кызылорда', 4, 'Меняю краны, устраняю небольшие протечки и объясняю причину поломки.'],
    ['demo-master-astana', 'Электрика', 'Астана', 6, 'Диагностика и безопасный ремонт домашней электрики.'],
    ['demo-master-almaty', 'Мебель', 'Алматы', 5, 'Сборка и ремонт мебели. Работаю по Алматы.'],
  ];
  for (const [id, specialty, city, years, about] of profiles) {
    if (resetProfiles) await db`INSERT INTO master_profiles (user_id,specialty,city,experience_years,about) VALUES (${id},${specialty},${city},${years},${about}) ON CONFLICT (user_id) DO UPDATE SET specialty=excluded.specialty,city=excluded.city,experience_years=excluded.experience_years,about=excluded.about`;
    else await db`INSERT INTO master_profiles (user_id,specialty,city,experience_years,about) VALUES (${id},${specialty},${city},${years},${about}) ON CONFLICT (user_id) DO NOTHING`;
  }
  await db`INSERT INTO repairs (id,user_id,category,city,title,description,risk,status,checklist) VALUES ('demo-repair','demo-client','Сантехника','Кызылорда','Протекает кран на кухне','Вода капает даже после закрытия. Нужно заменить картридж или прокладку.','low','Новая','[]'::jsonb) ON CONFLICT (id) DO NOTHING`;
  await db`INSERT INTO repairs (id,user_id,master_id,category,city,title,description,risk,status,completion_note,checklist) VALUES ('demo-repair-done','demo-client','demo-master','Мебель','Кызылорда','Шатается стул','Нужно закрепить ножку стула.','low','Завершена','Укрепил соединение и проверил устойчивость.','[]'::jsonb) ON CONFLICT (id) DO NOTHING`;
  await db`INSERT INTO repairs (id,user_id,category,city,title,description,risk,status,checklist) VALUES ('demo-astana-repair','demo-client-astana','Электрика','Астана','Не работает розетка в спальне','После включения настольной лампы розетка перестала работать. Нужна диагностика электрика.','medium','Новая','[]'::jsonb) ON CONFLICT (id) DO NOTHING`;
  await db`INSERT INTO repairs (id,user_id,category,city,title,description,risk,status,checklist) VALUES ('demo-astana-repair-2','demo-client-astana','Сантехника','Астана','Подтекает соединение под раковиной','Под сифоном появляется вода после использования раковины.','low','Новая','[]'::jsonb) ON CONFLICT (id) DO NOTHING`;
  await db`INSERT INTO reviews (repair_id,master_id,client_id,rating,comment) VALUES ('demo-repair-done','demo-master','demo-client',5,'Приехал вовремя, всё аккуратно исправил.') ON CONFLICT (repair_id) DO NOTHING`;
  await db`INSERT INTO repair_offers (id,repair_id,master_id,price,description,status) VALUES ('demo-offer-1','demo-repair','demo-master',9000,'Проверю картридж и соединения, заменю неисправную деталь. Материалы обсудим отдельно.','pending') ON CONFLICT (repair_id,master_id) DO NOTHING`;
  await db`INSERT INTO repair_offers (id,repair_id,master_id,price,description,status) VALUES ('demo-offer-2','demo-repair','demo-master-2',12000,'Приеду сегодня, диагностирую смеситель и устраню протечку.','pending') ON CONFLICT (repair_id,master_id) DO NOTHING`;
  await db`INSERT INTO repair_offers (id,repair_id,master_id,price,description,status) VALUES ('demo-offer-astana','demo-astana-repair','demo-master-astana',15000,'Проверю линию и розетку, объясню причину и согласую ремонт перед началом.','pending') ON CONFLICT (repair_id,master_id) DO NOTHING`;
  await db`INSERT INTO repair_messages (id,repair_id,master_id,sender_id,body) VALUES ('demo-message-1','demo-repair','demo-master','demo-master','Здравствуйте! Могу осмотреть кран и уточнить стоимость деталей на месте.') ON CONFLICT (id) DO NOTHING`;
  await db`INSERT INTO repair_messages (id,repair_id,master_id,sender_id,body) VALUES ('demo-message-2','demo-repair','demo-master','demo-client','Здравствуйте! Вода капает постоянно. Когда сможете приехать?') ON CONFLICT (id) DO NOTHING`;
  await db`INSERT INTO repair_events (id,repair_id,user_id,event) VALUES ('demo-event-created','demo-repair','demo-client','Заявка создана') ON CONFLICT (id) DO NOTHING`;
  await db`INSERT INTO repair_events (id,repair_id,user_id,event) VALUES ('demo-event-offer-1','demo-repair','demo-master','Мастер отправил предложение') ON CONFLICT (id) DO NOTHING`;
  await db`INSERT INTO repair_events (id,repair_id,user_id,event) VALUES ('demo-event-offer-2','demo-repair','demo-master-2','Мастер отправил предложение') ON CONFLICT (id) DO NOTHING`;
  await db`INSERT INTO repair_events (id,repair_id,user_id,event) VALUES ('demo-event-astana-created','demo-astana-repair','demo-client-astana','Заявка создана') ON CONFLICT (id) DO NOTHING`;
  await db`INSERT INTO repair_events (id,repair_id,user_id,event) VALUES ('demo-event-astana-offer','demo-astana-repair','demo-master-astana','Мастер отправил предложение') ON CONFLICT (id) DO NOTHING`;
}

function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}
function passwordMatches(password, stored) {
  const [salt, expected] = String(stored).split(':');
  if (!salt || !expected) return false;
  const a = Buffer.from(expected, 'hex');
  const b = scryptSync(password, salt, 64);
  return a.length === b.length && timingSafeEqual(a, b);
}
async function session(db, userId, days = 30) {
  const token = randomBytes(32).toString('hex');
  await db`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${hash(token)}, ${userId}, now() + ${days} * interval '1 day')`;
  return token;
}
async function currentUser(db, req) {
  const token = String(req.headers.authorization || '').replace(/^Bearer /i, '');
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const rows = await db`SELECT u.id, u.name, u.email, u.role, u.email_verified FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=${hash(token)} AND s.expires_at>now() LIMIT 1`;
  return rows[0] || null;
}

const missingEmailSettings = () => ['SMTP_LOGIN', 'SMTP_KEY', 'EMAIL_FROM'].filter(name => !String(process.env[name] || '').trim());
const emailConfigured = () => missingEmailSettings().length === 0;
const emailSetupError = () => `Подтверждение почты не настроено: ${missingEmailSettings().join(', ')}. Добавьте переменные для Production в Vercel и выполните Redeploy.`;
const demoQuickLoginEnabled = () => process.env.ENABLE_DEMO_ACCOUNTS === 'true' && process.env.DEMO_QUICK_LOGIN_ENABLED === 'true' && Boolean(process.env.DEMO_ACCOUNT_PASSWORD?.length >= 16);
const demoAccountIds = new Set(['demo-client', 'demo-client-astana', 'demo-master', 'demo-master-2', 'demo-master-astana', 'demo-master-almaty']);
const emailDeliveryError = error => error?.responseCode === 525
  ? 'Brevo заблокировал IP сервера. Разрешите SMTP-запросы в Brevo: Settings → Security → Authorized IPs, затем повторите отправку письма.'
  : /PUBLIC_APP_URL/.test(error?.message || '')
    ? 'Укажите новый адрес сайта в PUBLIC_APP_URL для Production в Vercel и выполните Redeploy.'
  : 'Письмо не отправлено. Проверьте настройки SMTP и повторите попытку.';
async function sendEmail(to, subject, url, label) {
  const text = `${label}: ${url}\n\nЕсли вы не запрашивали это письмо, просто проигнорируйте его.`;
  const port = Number(process.env.SMTP_PORT || 587);
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp-relay.brevo.com',
    port,
    secure: port === 465,
    auth: { user: process.env.SMTP_LOGIN, pass: process.env.SMTP_KEY },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
  await transport.sendMail({ from: process.env.EMAIL_FROM, to, subject, text });
}
async function issueEmailToken(db, user, purpose) {
  const token = randomBytes(32).toString('hex');
  const appUrl = process.env.PUBLIC_APP_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL && `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`);
  if (!appUrl) throw new Error('PUBLIC_APP_URL is missing');
  const url = new URL(appUrl);
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') throw new Error('PUBLIC_APP_URL must use HTTPS');
  url.searchParams.set(purpose === 'verify' ? 'verify' : 'reset', token);
  await db`DELETE FROM auth_tokens WHERE user_id=${user.id} AND purpose=${purpose}`;
  await db`INSERT INTO auth_tokens (token_hash,user_id,purpose,expires_at) VALUES (${hash(token)},${user.id},${purpose},now() + interval '30 minutes')`;
  await sendEmail(user.email, purpose === 'verify' ? 'Подтвердите почту — ДомСервис' : 'Смена пароля — ДомСервис', url.toString(), purpose === 'verify' ? 'Подтвердить почту' : 'Установить новый пароль');
}

const templates = {
  'Сантехника': ['Перекройте воду, если это можно сделать безопасно.', 'Осмотрите доступные соединения без разборки труб.', 'Запишите результат и при необходимости вызовите сантехника.'],
  'Электрика': ['Не прикасайтесь к повреждённым проводам и розеткам.', 'Отойдите от опасного участка.', 'Обратитесь к квалифицированному электрику.'],
  'Мебель': ['Проверьте устойчивость предмета.', 'Подберите подходящий крепёж и инструменты.', 'Выполните ремонт и проверьте устойчивость ещё раз.'],
  'Техника': ['Отключите прибор от питания, если это безопасно.', 'Проверьте инструкцию производителя и гарантию.', 'При необходимости обратитесь в сервис.'],
  'Другое': ['Опишите проблему и сделайте фото.', 'Оцените, есть ли риск травмы или ущерба.', 'При сомнении обратитесь к специалисту.'],
};
const danger = /газ|дым|искр|ток|огол[её]н|провод|пожар|затоп|угар|gas|smoke|spark|electric|flood/i;
function guidance(category, description, urgent) {
  const high = urgent || danger.test(description);
  return { risk: high ? 'high' : category === 'Электрика' ? 'medium' : 'low', checklist: high ? ['Не приступайте к ремонту самостоятельно.', 'Покиньте опасную зону, если есть непосредственная угроза.', 'Свяжитесь с аварийной службой или профильным специалистом.'] : templates[category] || templates['Другое'] };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL) return json(res, 503, { error: 'База данных ещё не подключена в Vercel.' });
  try {
    const db = sql();
    await ensureSchema(db);
    const action = String(req.query.action || '');
    const body = req.body || {};
    if (action === 'demoStatus') return json(res, 200, { enabled: demoQuickLoginEnabled() });
    if (action === 'demoLogin') {
      if (!demoQuickLoginEnabled()) return json(res, 404, { error: 'Быстрый вход в демоаккаунты выключен.' });
      const account = String(body.account || '');
      if (!demoAccountIds.has(account)) return json(res, 400, { error: 'Неизвестный демоаккаунт.' });
      const rows = await db`SELECT id,name,email,role,email_verified FROM users WHERE id=${account} AND email_verified=true LIMIT 1`;
      if (!rows.length) return json(res, 404, { error: 'Демоаккаунт ещё не подготовлен.' });
      const token = await session(db, rows[0].id, 1);
      await db`DELETE FROM sessions WHERE user_id=${rows[0].id} AND expires_at<now()`;
      await db`DELETE FROM sessions WHERE user_id=${rows[0].id} AND expires_at<=now()+interval '2 days' AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id=${rows[0].id} AND expires_at<=now()+interval '2 days' ORDER BY expires_at DESC LIMIT 50)`;
      return json(res, 200, { token, user: rows[0] });
    }
    if (action === 'register') {
      if (!emailConfigured()) return json(res, 503, { error: emailSetupError() });
      const email = String(body.email || '').trim().toLowerCase();
      const name = String(body.name || '').trim().slice(0, 60);
      const password = String(body.password || '');
      const role = body.role === 'master' ? 'master' : 'client';
      if (!/^\S+@\S+\.\S+$/.test(email) || !name || password.length < 8) return json(res, 400, { error: 'Введите имя, почту и пароль от 8 символов.' });
      const id = randomUUID();
      try { await db`INSERT INTO users (id,email,name,password_hash,role,email_verified) VALUES (${id},${email},${name},${passwordHash(password)},${role},false)`; }
      catch (error) { if (error.code === '23505') return json(res, 409, { error: 'Эта почта уже зарегистрирована.' }); throw error; }
      if (role === 'master') await db`INSERT INTO master_profiles (user_id) VALUES (${id})`;
      try { await issueEmailToken(db, { id, email }, 'verify'); }
      catch (error) { console.error('Verification email failed', error); return json(res, 503, { error: `Аккаунт создан, но ${emailDeliveryError(error)} На экране входа запросите письмо повторно.` }); }
      return json(res, 200, { pendingVerification: true, email });
    }
    if (action === 'login') {
      const email = String(body.email || '').trim().toLowerCase();
      const rows = await db`SELECT id,name,email,password_hash FROM users WHERE email=${email} LIMIT 1`;
      if (!rows[0] || !passwordMatches(String(body.password || ''), rows[0].password_hash)) return json(res, 401, { error: 'Неверная почта или пароль.' });
      const full = await db`SELECT id,name,email,role,email_verified FROM users WHERE id=${rows[0].id}`;
      if (!full[0].email_verified) return json(res, 403, { error: 'Подтвердите почту по ссылке из письма.', pendingVerification: true });
      return json(res, 200, { token: await session(db, full[0].id), user: full[0] });
    }
    if (action === 'resendVerification') {
      if (!emailConfigured()) return json(res, 503, { error: emailSetupError() });
      const email = String(body.email || '').trim().toLowerCase();
      const rows = await db`SELECT id,email FROM users WHERE email=${email} AND email_verified=false LIMIT 1`;
      if (rows[0]) {
        try { await issueEmailToken(db, rows[0], 'verify'); }
        catch (error) { console.error('Verification resend failed', error); return json(res, 503, { error: emailDeliveryError(error) }); }
      }
      return json(res, 200, { message: 'Если аккаунт ожидает подтверждения, письмо отправлено.' });
    }
    if (action === 'verifyEmail') {
      const token = String(body.token || '');
      if (!/^[a-f0-9]{64}$/.test(token)) return json(res, 400, { error: 'Неверная ссылка подтверждения.' });
      const rows = await db`DELETE FROM auth_tokens WHERE token_hash=${hash(token)} AND purpose='verify' AND expires_at>now() RETURNING user_id`;
      if (!rows[0]) return json(res, 400, { error: 'Ссылка истекла. Запросите новое письмо.' });
      await db`UPDATE users SET email_verified=true WHERE id=${rows[0].user_id}`;
      return json(res, 200, { ok: true });
    }
    if (action === 'requestReset') {
      if (!emailConfigured()) return json(res, 503, { error: 'Восстановление пароля ещё не настроено администратором.' });
      const email = String(body.email || '').trim().toLowerCase();
      const rows = await db`SELECT id,email FROM users WHERE email=${email} AND email_verified=true AND id NOT LIKE 'demo-%' LIMIT 1`;
      if (rows[0]) {
        try { await issueEmailToken(db, rows[0], 'reset'); }
        catch (error) { console.error('Password reset email failed', error); return json(res, 503, { error: emailDeliveryError(error) }); }
      }
      return json(res, 200, { message: 'Если аккаунт существует, письмо для смены пароля отправлено.' });
    }
    if (action === 'resetPassword') {
      const resetToken = String(body.token || ''), newPassword = String(body.password || '');
      if (!/^[a-f0-9]{64}$/.test(resetToken) || newPassword.length < 8) return json(res, 400, { error: 'Неверная ссылка или короткий пароль.' });
      const rows = await db`DELETE FROM auth_tokens WHERE token_hash=${hash(resetToken)} AND purpose='reset' AND expires_at>now() RETURNING user_id`;
      if (!rows[0]) return json(res, 400, { error: 'Ссылка истекла. Запросите новую.' });
      await db`UPDATE users SET password_hash=${passwordHash(newPassword)} WHERE id=${rows[0].user_id}`;
      await db`DELETE FROM sessions WHERE user_id=${rows[0].user_id}`;
      return json(res, 200, { ok: true });
    }
    const user = await currentUser(db, req);
    if (!user) return json(res, 401, { error: 'Войдите в аккаунт ещё раз.' });
    if (action === 'me') return json(res, 200, { user });
    if (action === 'changePassword') {
      if (user.id.startsWith('demo-')) return json(res, 403, { error: 'Пароль демоаккаунта менять нельзя.' });
      const oldPassword = String(body.oldPassword || ''), newPassword = String(body.newPassword || '');
      const rows = await db`SELECT password_hash FROM users WHERE id=${user.id}`;
      if (!passwordMatches(oldPassword, rows[0]?.password_hash)) return json(res, 401, { error: 'Текущий пароль неверный.' });
      if (newPassword.length < 8) return json(res, 400, { error: 'Новый пароль должен быть не короче 8 символов.' });
      await db`UPDATE users SET password_hash=${passwordHash(newPassword)} WHERE id=${user.id}`;
      const currentToken = String(req.headers.authorization || '').replace(/^Bearer /i, '');
      await db`DELETE FROM sessions WHERE user_id=${user.id} AND token_hash<>${hash(currentToken)}`;
      return json(res, 200, { ok: true });
    }
    if (action === 'logout') {
      const token = String(req.headers.authorization || '').replace(/^Bearer /i, '');
      await db`DELETE FROM sessions WHERE token_hash=${hash(token)} AND user_id=${user.id}`;
      return json(res, 200, { ok: true });
    }
    if (action === 'tools') {
      const rows = await db`SELECT name FROM user_tools WHERE user_id=${user.id} ORDER BY name`;
      return json(res, 200, { tools: rows.map(row => row.name) });
    }
    if (action === 'toggleTool') {
      const name = String(body.name || '').trim().slice(0, 60);
      if (!name) return json(res, 400, { error: 'Укажите инструмент.' });
      const existing = await db`SELECT name FROM user_tools WHERE user_id=${user.id} AND name=${name}`;
      if (existing.length) await db`DELETE FROM user_tools WHERE user_id=${user.id} AND name=${name}`;
      else await db`INSERT INTO user_tools (user_id,name) VALUES (${user.id},${name})`;
      return json(res, 200, { selected: !existing.length });
    }
    if (action === 'list') {
      const demo = user.id.startsWith('demo-');
      const repairs = user.role === 'master'
        ? await db`SELECT r.id,r.user_id,r.master_id,r.category,r.city,r.title,r.description,r.risk,r.status,r.photo_data AS photo,r.checklist,r.completion_note,r.created_at,r.updated_at,u.name AS client_name,CASE WHEN r.master_id=${user.id} THEN u.email ELSE NULL END AS client_email,(SELECT COUNT(*)::integer FROM repair_offers o WHERE o.repair_id=r.id AND o.status='pending') AS offer_count,(SELECT o.status FROM repair_offers o WHERE o.repair_id=r.id AND o.master_id=${user.id}) AS my_offer_status FROM repairs r JOIN users u ON u.id=r.user_id JOIN master_profiles p ON p.user_id=${user.id} WHERE (r.user_id LIKE 'demo-%')=${demo} AND (r.master_id=${user.id} OR EXISTS (SELECT 1 FROM repair_offers o WHERE o.repair_id=r.id AND o.master_id=${user.id}) OR (r.master_id IS NULL AND r.status IN ('Новая','Нужен специалист') AND trim(p.city)<>'' AND lower(trim(r.city))=lower(trim(p.city)))) ORDER BY r.created_at DESC LIMIT 100`
        : await db`SELECT r.id,r.user_id,r.master_id,r.category,r.city,r.title,r.description,r.risk,r.status,r.photo_data AS photo,r.checklist,r.completion_note,r.created_at,r.updated_at,u.name AS master_name,u.email AS master_email,(SELECT COUNT(*)::integer FROM repair_offers o WHERE o.repair_id=r.id AND o.status='pending') AS offer_count FROM repairs r LEFT JOIN users u ON u.id=r.master_id WHERE r.user_id=${user.id} ORDER BY r.created_at DESC LIMIT 100`;
      return json(res, 200, { repairs });
    }
    if (action === 'offers') {
      const id = String(body.id || '');
      const repair = await db`SELECT r.id,r.user_id,r.master_id,r.city,r.status FROM repairs r WHERE r.id=${id}`;
      if (!repair[0]) return json(res, 404, { error: 'Заявка не найдена.' });
      const owner = repair[0].user_id === user.id;
      if (!owner) {
        if (user.role !== 'master') return json(res, 403, { error: 'Нет доступа к предложениям.' });
        const allowed = await db`
          SELECT 1
          FROM repairs r
          LEFT JOIN master_profiles p ON p.user_id = ${user.id}
          WHERE r.id = ${id}
            AND (r.user_id LIKE 'demo-%') = ${user.id.startsWith('demo-')}
            AND (
              r.master_id = ${user.id}
              OR EXISTS (
                SELECT 1 FROM repair_offers o
                WHERE o.repair_id = r.id AND o.master_id = ${user.id}
              )
              OR (
                r.master_id IS NULL
                AND r.status IN ('Новая', 'Нужен специалист')
                AND trim(p.city) <> ''
                AND lower(trim(p.city)) = lower(trim(r.city))
              )
            )`;
        if (!allowed.length) return json(res, 403, { error: 'Заявка доступна только мастерам города заказа.' });
      }
      const offers = owner
        ? await db`SELECT o.id,o.repair_id,o.master_id,o.price,o.description,o.status,o.created_at,o.updated_at,u.name AS master_name,p.specialty,p.city,p.experience_years,COALESCE(v.rating,0) AS rating,COALESCE(v.review_count,0) AS review_count FROM repair_offers o JOIN users u ON u.id=o.master_id JOIN master_profiles p ON p.user_id=o.master_id LEFT JOIN (SELECT master_id,ROUND(AVG(rating)::numeric,1) AS rating,COUNT(*)::integer AS review_count FROM reviews GROUP BY master_id) v ON v.master_id=o.master_id WHERE o.repair_id=${id} ORDER BY CASE o.status WHEN 'pending' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END,o.created_at DESC`
        : await db`SELECT o.id,o.repair_id,o.master_id,o.price,o.description,o.status,o.created_at,o.updated_at,u.name AS master_name,p.specialty,p.city,p.experience_years,COALESCE(v.rating,0) AS rating,COALESCE(v.review_count,0) AS review_count FROM repair_offers o JOIN users u ON u.id=o.master_id JOIN master_profiles p ON p.user_id=o.master_id LEFT JOIN (SELECT master_id,ROUND(AVG(rating)::numeric,1) AS rating,COUNT(*)::integer AS review_count FROM reviews GROUP BY master_id) v ON v.master_id=o.master_id WHERE o.repair_id=${id} AND o.master_id=${user.id}`;
      return json(res, 200, { offers });
    }
    if (action === 'messages' || action === 'sendMessage') {
      const id = String(body.id || '');
      const masterId = user.role === 'master' ? user.id : String(body.masterId || '');
      const thread = await db`SELECT r.id,r.user_id,r.master_id,r.status,u.name AS client_name,m.name AS master_name,o.status AS offer_status FROM repairs r JOIN users u ON u.id=r.user_id JOIN users m ON m.id=${masterId} AND m.role='master' LEFT JOIN repair_offers o ON o.repair_id=r.id AND o.master_id=m.id WHERE r.id=${id} AND (r.master_id=m.id OR o.id IS NOT NULL) AND (r.user_id=${user.id} OR m.id=${user.id}) LIMIT 1`;
      if (!thread.length) return json(res, 403, { error: 'Этот чат вам недоступен.' });
      const item = thread[0];
      const canSend = item.master_id === masterId || (!item.master_id && ['Новая', 'Нужен специалист'].includes(item.status) && item.offer_status === 'pending');
      if (action === 'messages') {
        const messages = await db`SELECT msg.id,msg.sender_id,msg.body,msg.created_at FROM repair_messages msg WHERE msg.repair_id=${id} AND msg.master_id=${masterId} ORDER BY msg.created_at ASC,msg.id ASC LIMIT 200`;
        return json(res, 200, { messages, canSend, clientName: item.client_name, masterName: item.master_name });
      }
      const message = String(body.message || '').trim();
      if (!message || message.length > 2000) return json(res, 400, { error: 'Сообщение должно содержать от 1 до 2000 символов.' });
      if (!canSend) return json(res, 409, { error: 'Предложение уже закрыто. Переписка доступна только для чтения.' });
      const sent = await db`INSERT INTO repair_messages (id,repair_id,master_id,sender_id,body) SELECT ${randomUUID()},r.id,${masterId},${user.id},${message} FROM repairs r LEFT JOIN repair_offers o ON o.repair_id=r.id AND o.master_id=${masterId} WHERE r.id=${id} AND (r.user_id=${user.id} OR ${masterId}=${user.id}) AND (r.master_id=${masterId} OR (r.master_id IS NULL AND r.status IN ('Новая','Нужен специалист') AND o.status='pending')) RETURNING id,sender_id,body,created_at`;
      if (!sent.length) return json(res, 409, { error: 'Статус заявки изменился. Обновите чат.' });
      return json(res, 200, { message: sent[0] });
    }
    if (action === 'masterProfile') {
      const masterId = user.role === 'master' && !body.id ? user.id : String(body.id || '');
      const rows = await db`SELECT u.id,u.name,p.specialty,p.city,p.experience_years,p.about,COALESCE(ROUND(AVG(v.rating)::numeric,1),0) AS rating,COUNT(v.rating)::integer AS review_count FROM users u JOIN master_profiles p ON p.user_id=u.id LEFT JOIN reviews v ON v.master_id=u.id WHERE u.id=${masterId} AND u.role='master' GROUP BY u.id,u.name,p.specialty,p.city,p.experience_years,p.about`;
      if (!rows[0]) return json(res, 404, { error: 'Мастер не найден.' });
      const reviews = await db`SELECT v.repair_id,v.rating,v.comment,v.created_at,u.name AS client_name FROM reviews v JOIN users u ON u.id=v.client_id WHERE v.master_id=${masterId} ORDER BY v.created_at DESC LIMIT 20`;
      return json(res, 200, { profile: rows[0], reviews });
    }
    if (action === 'saveMasterProfile') {
      if (user.role !== 'master') return json(res, 403, { error: 'Только мастер может заполнить профиль.' });
      const specialty = templates[body.specialty] ? body.specialty : 'Другое';
      const city = String(body.city || '').trim().slice(0, 80);
      const about = String(body.about || '').trim().slice(0, 500);
      const years = Math.max(0, Math.min(60, Number.parseInt(body.experienceYears,10)||0));
      if (!city) return json(res, 400, { error: 'Укажите город, в котором хотите видеть заявки.' });
      await db`INSERT INTO master_profiles (user_id,specialty,city,experience_years,about) VALUES (${user.id},${specialty},${city},${years},${about}) ON CONFLICT (user_id) DO UPDATE SET specialty=excluded.specialty,city=excluded.city,experience_years=excluded.experience_years,about=excluded.about`;
      await db`UPDATE repair_offers o SET status='withdrawn',updated_at=now() FROM repairs r WHERE o.repair_id=r.id AND o.master_id=${user.id} AND o.status='pending' AND lower(trim(r.city))<>lower(trim(${city}))`;
      return json(res, 200, { ok: true });
    }
    if (action === 'create') {
      if (user.role !== 'client') return json(res, 403, { error: 'Заявки создаёт заказчик.' });
      const category = templates[body.category] ? body.category : 'Другое';
      const title = String(body.title || '').trim().slice(0, 100);
      const description = String(body.description || '').trim().slice(0, 1500);
      const city = String(body.city || '').trim().slice(0, 80);
      const photo = typeof body.photo === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(body.photo) && body.photo.length <= 900000 ? body.photo : null;
      if (!title || !description || !city) return json(res, 400, { error: 'Укажите название, город и описание проблемы.' });
      if (body.photo && !photo) return json(res, 413, { error: 'Фото слишком большое. Выберите другое изображение.' });
      const { risk, checklist } = guidance(category, description, Boolean(body.urgent));
      const id = randomUUID(), status = risk === 'high' ? 'Нужен специалист' : 'Новая';
      const rows = await db`INSERT INTO repairs (id,user_id,category,city,title,description,risk,status,photo_data,checklist) VALUES (${id},${user.id},${category},${city},${title},${description},${risk},${status},${photo},${JSON.stringify(checklist)}::jsonb) RETURNING id,user_id,master_id,category,city,title,description,risk,status,photo_data AS photo,checklist,created_at,updated_at`;
      await db`INSERT INTO repair_events (id,repair_id,user_id,event) VALUES (${randomUUID()},${id},${user.id},'Заявка создана')`;
      return json(res, 200, { repair: rows[0] });
    }
    if (action === 'makeOffer') {
      if (user.role !== 'master') return json(res, 403, { error: 'Предложение отправляет мастер.' });
      const id = String(body.id || ''), price = Number(body.price), description = String(body.description || '').trim().slice(0, 500);
      if (!Number.isInteger(price) || price < 100 || price > 10000000 || description.length < 10) return json(res, 400, { error: 'Укажите стоимость от 100 до 10 000 000 ₸ и описание от 10 символов.' });
      const rows = await db`WITH available AS (SELECT r.id FROM repairs r JOIN master_profiles p ON p.user_id=${user.id} WHERE r.id=${id} AND r.master_id IS NULL AND r.status IN ('Новая','Нужен специалист') AND (r.user_id LIKE 'demo-%')=${user.id.startsWith('demo-')} AND trim(p.city)<>'' AND lower(trim(r.city))=lower(trim(p.city)) FOR UPDATE OF r) INSERT INTO repair_offers (id,repair_id,master_id,price,description,status) SELECT ${randomUUID()},available.id,${user.id},${price},${description},'pending' FROM available WHERE true ON CONFLICT (repair_id,master_id) DO UPDATE SET price=excluded.price,description=excluded.description,status='pending',updated_at=now() RETURNING id`;
      if (!rows.length) return json(res, 403, { error: 'Предложение можно отправить только по открытой заявке вашего текущего города.' });
      await db`INSERT INTO repair_events (id,repair_id,user_id,event) VALUES (${randomUUID()},${id},${user.id},'Мастер отправил предложение')`;
      return json(res, 200, { ok: true });
    }
    if (action === 'withdrawOffer') {
      if (user.role !== 'master') return json(res, 403, { error: 'Предложение отзывает мастер.' });
      const id = String(body.id || '');
      const rows = await db`UPDATE repair_offers o SET status='withdrawn',updated_at=now() FROM repairs r WHERE o.repair_id=r.id AND r.id=${id} AND o.master_id=${user.id} AND o.status='pending' AND r.master_id IS NULL RETURNING o.id`;
      if (!rows.length) return json(res, 409, { error: 'Активное предложение не найдено.' });
      await db`INSERT INTO repair_events (id,repair_id,user_id,event) VALUES (${randomUUID()},${id},${user.id},'Мастер отозвал предложение')`;
      return json(res, 200, { ok: true });
    }
    if (action === 'decideOffer') {
      if (user.role !== 'client') return json(res, 403, { error: 'Предложение выбирает заказчик.' });
      const offerId = String(body.offerId || ''), decision = String(body.decision || '');
      if (decision === 'reject') {
        const rows = await db`UPDATE repair_offers o SET status='rejected',updated_at=now() FROM repairs r WHERE o.repair_id=r.id AND o.id=${offerId} AND r.user_id=${user.id} AND r.master_id IS NULL AND r.status IN ('Новая','Нужен специалист') AND o.status='pending' RETURNING r.id`;
        if (!rows.length) return json(res, 409, { error: 'Предложение уже недоступно.' });
        await db`INSERT INTO repair_events (id,repair_id,user_id,event) VALUES (${randomUUID()},${rows[0].id},${user.id},'Заказчик отклонил предложение')`;
        return json(res, 200, { ok: true });
      }
      if (decision !== 'accept') return json(res, 400, { error: 'Неизвестное решение по предложению.' });
      const rows = await db`WITH chosen AS (UPDATE repairs r SET master_id=o.master_id,status='В работе',updated_at=now() FROM repair_offers o JOIN master_profiles p ON p.user_id=o.master_id WHERE r.id=o.repair_id AND o.id=${offerId} AND r.user_id=${user.id} AND r.master_id IS NULL AND r.status IN ('Новая','Нужен специалист') AND o.status='pending' AND lower(trim(p.city))=lower(trim(r.city)) RETURNING r.id), updated_offers AS (UPDATE repair_offers SET status=CASE WHEN id=${offerId} THEN 'accepted' ELSE 'rejected' END,updated_at=now() WHERE repair_id IN (SELECT id FROM chosen) AND status='pending' RETURNING id) SELECT id FROM chosen`;
      if (!rows.length) return json(res, 409, { error: 'Предложение уже недоступно или мастер изменил город.' });
      await db`INSERT INTO repair_events (id,repair_id,user_id,event) VALUES (${randomUUID()},${rows[0].id},${user.id},'Заказчик принял предложение мастера')`;
      return json(res, 200, { ok: true });
    }
    if (action === 'submitWork') {
      if (user.role !== 'master') return json(res, 403, { error: 'Только мастер может завершить работу.' });
      const id = String(body.id || ''), note = String(body.note || '').trim().slice(0, 500);
      if (!note) return json(res, 400, { error: 'Опишите выполненную работу.' });
      const rows = await db`UPDATE repairs SET status='На проверке',completion_note=${note},updated_at=now() WHERE id=${id} AND master_id=${user.id} AND status='В работе' RETURNING id`;
      if (!rows.length) return json(res, 409, { error: 'Нельзя завершить этот заказ.' });
      await db`INSERT INTO repair_events (id,repair_id,user_id,event) VALUES (${randomUUID()},${id},${user.id},'Мастер отправил результат')`;
      return json(res, 200, { ok: true });
    }
    if (action === 'confirmWork') {
      if (user.role !== 'client') return json(res, 403, { error: 'Работу подтверждает заказчик.' });
      const id = String(body.id || '');
      const rows = await db`UPDATE repairs SET status='Завершена',updated_at=now() WHERE id=${id} AND user_id=${user.id} AND status='На проверке' RETURNING id`;
      if (!rows.length) return json(res, 409, { error: 'Работа ещё не отправлена на проверку.' });
      await db`INSERT INTO repair_events (id,repair_id,user_id,event) VALUES (${randomUUID()},${id},${user.id},'Заказчик подтвердил работу')`;
      return json(res, 200, { ok: true });
    }
    if (action === 'review') {
      if (user.role !== 'client') return json(res, 403, { error: 'Оценку оставляет заказчик.' });
      const id = String(body.id || ''), rating = Number(body.rating), comment = String(body.comment || '').trim().slice(0, 500);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) return json(res, 400, { error: 'Выберите оценку от 1 до 5.' });
      const rows = await db`SELECT master_id FROM repairs WHERE id=${id} AND user_id=${user.id} AND status='Завершена'`;
      if (!rows[0]?.master_id) return json(res, 403, { error: 'Оценить можно только завершённый заказ.' });
      await db`INSERT INTO reviews (repair_id,master_id,client_id,rating,comment) VALUES (${id},${rows[0].master_id},${user.id},${rating},${comment}) ON CONFLICT (repair_id) DO UPDATE SET rating=excluded.rating,comment=excluded.comment,created_at=now()`;
      return json(res, 200, { ok: true });
    }
    if (action === 'events') {
      const id = String(body.id || '');
      const allowed = await db`SELECT 1 FROM repairs r LEFT JOIN master_profiles p ON p.user_id=${user.id} WHERE r.id=${id} AND (r.user_id=${user.id} OR r.master_id=${user.id} OR EXISTS (SELECT 1 FROM repair_offers o WHERE o.repair_id=r.id AND o.master_id=${user.id}) OR (${user.role==='master'} AND (r.user_id LIKE 'demo-%')=${user.id.startsWith('demo-')} AND r.master_id IS NULL AND r.status IN ('Новая','Нужен специалист') AND lower(trim(p.city))=lower(trim(r.city))))`;
      if (!allowed.length) return json(res, 403, { error: 'История заявки недоступна.' });
      const events = await db`SELECT event,created_at FROM repair_events WHERE repair_id=${id} ORDER BY created_at DESC`;
      return json(res, 200, { events });
    }
    if (action === 'delete') {
      const id = String(body.id || '');
      const rows = await db`DELETE FROM repairs WHERE id=${id} AND user_id=${user.id} AND master_id IS NULL RETURNING id`;
      return json(res, rows.length ? 200 : 404, rows.length ? { ok: true } : { error: 'Заявка не найдена.' });
    }
    if (action === 'deleteAccount') {
      if (user.id.startsWith('demo-')) return json(res, 403, { error: 'Демоаккаунт удалить нельзя.' });
      if (user.role === 'master') await db`UPDATE repairs SET master_id=NULL,status='Новая',completion_note=NULL,updated_at=now() WHERE master_id=${user.id} AND status IN ('В работе','На проверке')`;
      await db`DELETE FROM users WHERE id=${user.id}`;
      return json(res, 200, { ok: true });
    }
    if (action === 'resetDemo') {
      if (!user.id.startsWith('demo-') || process.env.ENABLE_DEMO_ACCOUNTS !== 'true' || !process.env.DEMO_ACCOUNT_PASSWORD) return json(res, 403, { error: 'Недоступно.' });
      await db`DELETE FROM repairs WHERE user_id LIKE 'demo-%'`;
      await seedDemoData(db, true);
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'Неизвестная операция.' });
  } catch (error) {
    const errorId = randomUUID().slice(0, 8);
    console.error('API error', { errorId, action: req.query.action, code: error?.code, message: error?.message, stack: error?.stack });
    return json(res, 500, { error: `Ошибка сервера. Код: ${errorId}. Сообщите этот код для проверки логов.`, errorId });
  }
}
