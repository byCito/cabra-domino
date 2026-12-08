// Vercel Serverless Function: cuenta los puntos de las fichas en una foto con Gemini.
// Clave: variable de entorno `conteo` (o GEMINI_API_KEY). Como respaldo acepta la clave
// que el usuario pegó en Ajustes (cabecera x-gemini-key).

const MODELS = [process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-3-flash-preview']
  .filter((m, i, a) => m && a.indexOf(m) === i);
const PROMPT =
  'Eres un árbitro experto de dominó dominicano. Cuenta con máxima precisión la suma total de los puntos (pips) de todas las fichas de dominó boca arriba visibles en esta imagen. Responde ÚNICAMENTE con un objeto JSON válido con este formato exacto: {"puntos": numero_entero, "fichas_detectadas": numero_entero, "detalle": "breve resumen ej: 6-6 (12) + 5-3 (8)"}. No agregues texto extra ni markdown.';
const MAX_B64 = 4 * 1024 * 1024;

function parseResult(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Gemini no devolvió JSON');
  const obj = JSON.parse(m[0]);
  const puntos = Math.round(Number(obj.puntos));
  if (!Number.isFinite(puntos) || puntos < 0) throw new Error('Gemini no devolvió los puntos');
  const fichas = Math.round(Number(obj.fichas_detectadas));
  return { puntos, fichas_detectadas: Number.isFinite(fichas) && fichas >= 0 ? fichas : 0, detalle: String(obj.detalle || '').slice(0, 300) };
}

async function askGemini(model, key, mime, data) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: PROMPT }, { inline_data: { mime_type: mime, data } }] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json' },
    }),
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (json && json.error && json.error.message) || `HTTP ${r.status}`;
    const err = new Error(`Google (${model}): ${msg}`);
    err.status = r.status;
    throw err;
  }
  const text = (json.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  if (!text) {
    const why = json.promptFeedback?.blockReason || json.candidates?.[0]?.finishReason || 'respuesta vacía';
    throw new Error(`Google (${model}): ${why}`);
  }
  return parseResult(text);
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Usa POST' });
  }
  const userKey = String(req.headers['x-gemini-key'] || '').trim();
  const key = process.env.conteo || process.env.GEMINI_API_KEY || userKey;
  if (!key) return res.status(500).json({ error: 'Falta la variable conteo en Vercel' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  let image = body && (body.image || body.imagen);
  let mime = (body && body.mimeType) || 'image/jpeg';
  if (typeof image !== 'string' || !image) return res.status(400).json({ error: 'Falta la imagen en Base64' });
  // quita el prefijo data:image/...;base64,
  const pref = image.match(/^data:(image\/[a-z0-9.+-]+);base64,/i);
  if (pref) { mime = pref[1]; image = image.slice(pref[0].length); }
  image = image.replace(/\s/g, '');
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(mime)) return res.status(400).json({ error: 'Formato de imagen no soportado' });
  if (image.length > MAX_B64) return res.status(413).json({ error: 'La imagen es muy pesada' });

  const errors = [];
  for (const model of MODELS) {
    try {
      const out = await askGemini(model, key, mime, image);
      return res.status(200).json({ ...out, modelo: model });
    } catch (e) {
      errors.push(e.message);
      console.error('contar-fichas', e.message);
      // clave inválida o sin permiso: no tiene sentido probar otro modelo
      if (e.status === 400 && /api key/i.test(e.message)) break;
      if (e.status === 401 || e.status === 403) break;
    }
  }
  return res.status(502).json({ error: errors[0] || 'Error contando las fichas', errores: errors });
};

module.exports.config = { maxDuration: 60 };
