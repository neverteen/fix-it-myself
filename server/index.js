import 'dotenv/config'
import express from 'express'
import multer from 'multer'
import { GoogleGenAI, Type } from '@google/genai'

const app = express()
const port = Number(process.env.PORT || 3001)
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } })
app.set('trust proxy', 1)
// Let the SDK parse Gemini's error response so the server logs keep the
// actionable API message (custom fetch retries only surfaced "Bad Request").
const ai = () => new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY })
const model = () => process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'
const fallbackModel = () => process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.1-flash-lite'
app.use(express.json({ limit: '200kb' }))
const allowedWebOrigins = new Set(
  (process.env.WEB_APP_ORIGINS || '').split(',').map(origin => origin.trim()).filter(Boolean),
)
if (process.env.NODE_ENV !== 'production') {
  allowedWebOrigins.add('http://localhost:8081')
  allowedWebOrigins.add('http://127.0.0.1:8081')
}
app.use((req, res, next) => {
  const origin = req.headers.origin
  if (origin && !allowedWebOrigins.has(origin)) return res.status(403).json({ error: 'This app origin is not allowed to use the AI service.' })
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  if (req.method === 'OPTIONS') return res.sendStatus(204)
  next()
})

function rateLimit(maxRequests, windowMs) {
  const clients = new Map()
  return (req, res, next) => {
    const now = Date.now()
    const key = req.ip || req.socket.remoteAddress || 'unknown'
    let entry = clients.get(key)
    if (!entry || now - entry.start >= windowMs) {
      entry = { start: now, count: 0 }
      clients.set(key, entry)
    }
    entry.count += 1
    if (entry.count > maxRequests) return res.status(429).json({ error: 'Too many requests. Please try again in a minute.' })
    if (clients.size > 5000) {
      for (const [client, value] of clients) if (now - value.start >= windowMs) clients.delete(client)
    }
    next()
  }
}

app.get('/api/health', (_req, res) => res.json({ configured: Boolean(process.env.GEMINI_API_KEY), model: model(), fallbackModel: fallbackModel() }))

function isTemporaryUnavailable(error) {
  const raw = `${error?.status ?? ''} ${error?.statusCode ?? ''} ${error?.code ?? ''} ${error?.message ?? ''}`.toUpperCase()
  // The SDK's built-in retry wrapper only leaves the HTTP status text in its final error.
  return /\b503\b|UNAVAILABLE|SERVICE UNAVAILABLE/.test(raw)
}

async function generateContent(request) {
  const primaryModel = model()
  try {
    return await ai().models.generateContent({ ...request, model: primaryModel })
  } catch (error) {
    const alternateModel = fallbackModel()
    if (!isTemporaryUnavailable(error) || !alternateModel || alternateModel === primaryModel) throw error
    console.warn(`Gemini model ${primaryModel} is overloaded; trying fallback ${alternateModel}.`)
    return ai().models.generateContent({ ...request, model: alternateModel })
  }
}

function explainGeminiError(error, language = 'en') {
  const raw = error?.status ?? error?.statusCode ?? error?.code ?? ''
  const status = Number(raw)
  const code = String(raw).toUpperCase()
  if (status === 401 || status === 403 || code.includes('PERMISSION_DENIED') || code.includes('UNAUTHENTICATED')) return 'Gemini rejected the API key or this model is not enabled for the key.'
  if (status === 404 || code.includes('NOT_FOUND')) return 'The configured Gemini model is unavailable. Update GEMINI_MODEL and restart the server.'
  if (status === 429 || code.includes('RESOURCE_EXHAUSTED')) return 'Gemini rate limit reached. Wait a little and try again.'
  if (status === 503 || code.includes('UNAVAILABLE') || isTemporaryUnavailable(error)) {
    return language === 'ru' ? 'ИИ сейчас перегружен. Попробуйте ещё раз через минуту.' : 'Gemini is temporarily busy. Please try again shortly.'
  }
  if (status === 400 || code.includes('INVALID_ARGUMENT')) return 'Gemini rejected the request. Check the server terminal for details.'
  return 'Gemini could not process this request. Check the server terminal for details.'
}

app.post('/api/analyze', rateLimit(8, 60 * 1000), upload.single('image'), async (req, res) => {
  if (!process.env.GEMINI_API_KEY) return res.status(503).json({ error: 'Gemini is not connected yet. Add a free API key to .env to use real photo analysis.' })
  if (!req.file || !req.file.mimetype.startsWith('image/')) return res.status(400).json({ error: 'Add a photo in an image format first.' })
  try {
    let ownedTools = []
    try {
      const parsed = JSON.parse(String(req.body?.ownedTools || '[]'))
      if (Array.isArray(parsed)) ownedTools = parsed.filter(x => typeof x === 'string').map(x => x.slice(0, 80)).slice(0, 30)
    } catch {}
    const responseLanguage = req.body?.language === 'ru' ? 'Russian' : 'English'
    const schema = {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING }, category: { type: Type.STRING }, summary: { type: Type.STRING },
        difficulty: { type: Type.STRING }, time: { type: Type.STRING }, risk: { type: Type.STRING, enum: ['low', 'medium', 'high'] },
        safetyReason: { type: Type.STRING }, tools: { type: Type.ARRAY, items: { type: Type.STRING } },
        steps: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { title: { type: Type.STRING }, detail: { type: Type.STRING }, tip: { type: Type.STRING }, tools: { type: Type.ARRAY, items: { type: Type.STRING } } }, required: ['title', 'detail'] } },
      },
      required: ['title', 'category', 'summary', 'difficulty', 'time', 'risk', 'safetyReason', 'tools', 'steps'],
    }
    const response = await generateContent({
      contents: [{ role: 'user', parts: [
        { text: `Look at the household problem photo. User description: ${String(req.body.description || '').slice(0, 1200) || 'none'}. Tools the user owns: ${ownedTools.join(', ') || 'none listed'}. Return a concise, practical answer in ${responseLanguage} using the requested JSON schema. Use the requested language for every user-visible field, including titles, categories, summaries, tools, safety reasons, step titles, details and tips. For every step, set tools to only tools from the repair-level tools list that are genuinely needed for that step; return an empty list when no specific tool is needed. Prefer suitable tools the user already owns when safe; do not suggest an unsafe or unsuitable substitute. List the tools actually needed for this repair. Be conservative: do not claim a cause you cannot clearly see. Choose risk=high for gas or fuel leaks or odors, carbon monoxide alarms, fire or smoke, sparks, exposed/live wiring, damaged electrical outlets, structural instability, significant active flooding or water near electricity, sewage backup, high pressure/hot water systems, hazardous materials such as asbestos, fall risks, or any immediate injury risk. For high risk, do not provide DIY repair steps: return an empty steps list, explain the risk, and provide only safe immediate actions in summary. For suspected gas, tell the user to leave the area without using switches, appliances, flames or a phone inside, then contact local emergency services or the gas utility from outside. For carbon monoxide alarms, tell the user to leave for fresh air and contact emergency services from outside. For risk=medium, recommend inspection or a professional and include only safe non-invasive checks. Only choose low risk for simple, low-voltage household tasks. Keep all instructions beginner-safe. Never tell the user to touch live wiring, bypass a safety mechanism, enter floodwater, or force a stuck valve. If uncertain, choose medium or high.` },
        { inlineData: { mimeType: req.file.mimetype, data: req.file.buffer.toString('base64') } },
      ] }],
      // Gemini 3.5 Flash-Lite rejects custom sampling temperatures.
      config: { responseMimeType: 'application/json', responseSchema: schema },
    })
    const text = response.text
    if (!text) throw new Error('The model returned no text')
    res.json(JSON.parse(text))
  } catch (error) {
    console.error('Gemini analyze error:', error?.status || error?.code || 'unknown', error?.message || error)
    res.status(502).json({ error: explainGeminiError(error, req.body?.language) })
  }
})

app.post('/api/ask', rateLimit(20, 60 * 1000), async (req, res) => {
  if (!process.env.GEMINI_API_KEY) return res.status(503).json({ error: 'AI answers are unavailable until a Gemini API key is added to .env.' })
  const question = String(req.body?.question || '').trim().slice(0, 1000)
  if (!question) return res.status(400).json({ error: 'Enter a question first.' })
  const diagnosis = req.body?.diagnosis || {}
  const responseLanguage = req.body?.language === 'ru' ? 'Russian' : 'English'
  try {
    const response = await generateContent({
      contents: `Answer the homeowner's question in concise ${responseLanguage}. Keep the answer beginner-safe and specific to this diagnosis: ${JSON.stringify({ title: diagnosis.title, category: diagnosis.category, risk: diagnosis.risk, summary: diagnosis.summary, steps: diagnosis.steps }).slice(0, 4500)}. If risk is high, do not offer repair instructions; reinforce the professional handoff. If the issue may be a gas leak or carbon monoxide alarm, prioritize leaving for a safe area and contacting local emergency services from outside; never suggest switching appliances on or off, using flames, or trying a repair. If the question indicates immediate danger, tell them to move away and contact local emergency services. Question: ${question}`,
      // Keep the model's default sampling settings for Gemini 3.x compatibility.
      config: {},
    })
    res.json({ answer: response.text || 'I could not form a safe answer. Please contact a professional.' })
  } catch (error) {
    console.error('Gemini question error:', error?.status || error?.code || 'unknown', error?.message || error)
    res.status(502).json({ error: explainGeminiError(error, req.body?.language) })
  }
})

app.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'The photo is too large. Choose one under 8 MB.' })
  console.error('API error:', error.message)
  res.status(500).json({ error: 'Something went wrong. Please try again.' })
})

app.listen(port, () => console.log(`Fix It API listening at http://localhost:${port}`))
