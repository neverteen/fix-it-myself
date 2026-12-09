import { neon } from '@neondatabase/serverless';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';

const json = (res, status, body) => res.status(status).json(body);
const hash = value => createHash('sha256').update(value).digest('hex');
const sql = () => neon(process.env.DATABASE_URL || process.env.POSTGRES_URL);
let schemaReady;

async function ensureSchema(db) {
  if (!schemaReady) schemaReady = (async () => {
    await db`CREATE TABLE IF NOT EXISTS users (id text PRIMARY KEY, email text UNIQUE NOT NULL, name text NOT NULL, password_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`;
    await db`CREATE TABLE IF NOT EXISTS sessions (token_hash text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL)`;
    await db`CREATE TABLE IF NOT EXISTS repairs (id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, category text NOT NULL, title text NOT NULL, description text NOT NULL, risk text NOT NULL, status text NOT NULL, photo_data text, checklist jsonb NOT NULL DEFAULT '[]', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`;
    await db`CREATE TABLE IF NOT EXISTS repair_events (id text PRIMARY KEY, repair_id text NOT NULL REFERENCES repairs(id) ON DELETE CASCADE, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, event text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`;
    await db`CREATE TABLE IF NOT EXISTS user_tools (user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, name text NOT NULL, PRIMARY KEY(user_id,name))`;
    await db`CREATE INDEX IF NOT EXISTS repairs_user_date ON repairs(user_id, created_at DESC)`;
  })().catch(error => { schemaReady = null; throw error; });
  await schemaReady;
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
async function session(db, userId) {
  const token = randomBytes(32).toString('hex');
  await db`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${hash(token)}, ${userId}, now() + interval '30 days')`;
  return token;
}
async function currentUser(db, req) {
  const token = String(req.headers.authorization || '').replace(/^Bearer /i, '');
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const rows = await db`SELECT u.id, u.name, u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=${hash(token)} AND s.expires_at>now() LIMIT 1`;
  return rows[0] || null;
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
    if (action === 'register') {
      const email = String(body.email || '').trim().toLowerCase();
      const name = String(body.name || '').trim().slice(0, 60);
      const password = String(body.password || '');
      if (!/^\S+@\S+\.\S+$/.test(email) || !name || password.length < 8) return json(res, 400, { error: 'Введите имя, почту и пароль от 8 символов.' });
      const id = randomUUID();
      try { await db`INSERT INTO users (id,email,name,password_hash) VALUES (${id},${email},${name},${passwordHash(password)})`; }
      catch (error) { if (error.code === '23505') return json(res, 409, { error: 'Эта почта уже зарегистрирована.' }); throw error; }
      return json(res, 200, { token: await session(db, id), user: { id, name, email } });
    }
    if (action === 'login') {
      const email = String(body.email || '').trim().toLowerCase();
      const rows = await db`SELECT id,name,email,password_hash FROM users WHERE email=${email} LIMIT 1`;
      if (!rows[0] || !passwordMatches(String(body.password || ''), rows[0].password_hash)) return json(res, 401, { error: 'Неверная почта или пароль.' });
      const { id, name } = rows[0];
      return json(res, 200, { token: await session(db, id), user: { id, name, email } });
    }
    const user = await currentUser(db, req);
    if (!user) return json(res, 401, { error: 'Войдите в аккаунт ещё раз.' });
    if (action === 'me') return json(res, 200, { user });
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
      const repairs = await db`SELECT id,category,title,description,risk,status,photo_data AS photo,checklist,created_at,updated_at FROM repairs WHERE user_id=${user.id} ORDER BY created_at DESC LIMIT 100`;
      return json(res, 200, { repairs });
    }
    if (action === 'create') {
      const category = templates[body.category] ? body.category : 'Другое';
      const title = String(body.title || '').trim().slice(0, 100);
      const description = String(body.description || '').trim().slice(0, 1500);
      const photo = typeof body.photo === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(body.photo) && body.photo.length <= 900000 ? body.photo : null;
      if (!title || !description) return json(res, 400, { error: 'Укажите название и описание проблемы.' });
      if (body.photo && !photo) return json(res, 413, { error: 'Фото слишком большое. Выберите другое изображение.' });
      const { risk, checklist } = guidance(category, description, Boolean(body.urgent));
      const id = randomUUID(), status = risk === 'high' ? 'Нужен специалист' : 'Новая';
      const rows = await db`INSERT INTO repairs (id,user_id,category,title,description,risk,status,photo_data,checklist) VALUES (${id},${user.id},${category},${title},${description},${risk},${status},${photo},${JSON.stringify(checklist)}::jsonb) RETURNING id,category,title,description,risk,status,photo_data AS photo,checklist,created_at,updated_at`;
      await db`INSERT INTO repair_events (id,repair_id,user_id,event) VALUES (${randomUUID()},${id},${user.id},'Заявка создана')`;
      return json(res, 200, { repair: rows[0] });
    }
    if (action === 'update') {
      const id = String(body.id || ''), status = String(body.status || '');
      if (!['Новая','В работе','Нужен специалист','Завершена'].includes(status)) return json(res, 400, { error: 'Неверный статус.' });
      const rows = await db`UPDATE repairs SET status=${status},updated_at=now() WHERE id=${id} AND user_id=${user.id} RETURNING id`;
      if (!rows.length) return json(res, 404, { error: 'Заявка не найдена.' });
      await db`INSERT INTO repair_events (id,repair_id,user_id,event) VALUES (${randomUUID()},${id},${user.id},${status})`;
      return json(res, 200, { ok: true });
    }
    if (action === 'events') {
      const id = String(body.id || '');
      const events = await db`SELECT e.event,e.created_at FROM repair_events e JOIN repairs r ON r.id=e.repair_id WHERE e.repair_id=${id} AND r.user_id=${user.id} ORDER BY e.created_at DESC`;
      return json(res, 200, { events });
    }
    if (action === 'delete') {
      const id = String(body.id || '');
      const rows = await db`DELETE FROM repairs WHERE id=${id} AND user_id=${user.id} RETURNING id`;
      return json(res, rows.length ? 200 : 404, rows.length ? { ok: true } : { error: 'Заявка не найдена.' });
    }
    if (action === 'deleteAccount') {
      await db`DELETE FROM users WHERE id=${user.id}`;
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'Неизвестная операция.' });
  } catch (error) {
    console.error('API error', error);
    return json(res, 500, { error: 'Ошибка сервера. Попробуйте ещё раз.' });
  }
}
