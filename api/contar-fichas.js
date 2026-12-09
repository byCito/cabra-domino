// Vercel Serverless Function: cuenta los puntos de las fichas en una foto con Gemini.
// La IA solo identifica cada ficha (izquierda/derecha); la suma la hace este código.
// Clave: variable de entorno `conteo` (o GEMINI_API_KEY). Respaldo: la clave pegada en Ajustes (x-gemini-key).

const MODELS = [process.env.GEMINI_MODEL || 'gemini-3-flash-preview', 'gemini-3.5-flash-lite']
  .filter((m, i, a) => m && a.indexOf(m) === i);

const PROMPT = `Eres un árbitro experto de dominó dominicano (fichas doble seis, valores de 0 a 6 por mitad).
Analiza la foto y localiza UNA POR UNA cada ficha de dominó que esté BOCA ARRIBA (con los puntos visibles) sobre la mesa.
Reglas:
- Ignora fichas boca abajo, manos, dedos, vasos, botellas, sombras, reflejos y cualquier otro objeto.
- Para cada ficha cuenta los puntos (pips) de la mitad izquierda y de la mitad derecha por separado. Una mitad sin puntos vale 0 (blanca). Ningún lado puede pasar de 6.
- Si la ficha está vertical, "izquierda" es la mitad de arriba y "derecha" la de abajo.
- No cuentes la misma ficha dos veces y no inventes fichas que no se vean.
Patrones exactos de cada mitad (reglas geométricas estrictas, revisa cada mitad con cuidado):
- 0 (Blanca): completely blank half.
- 1: single dot in the exact center.
- 2: two diagonal corner dots.
- 3: three diagonal dots (including center).
- 4: four corner dots (empty center).
- 5: four corner dots PLUS one dot in the exact center.
- 6: two parallel columns of 3 dots (six dots total, NO center dot).
- Ignore the metallic spinner/rivet in the middle divider line; never count it as a dot.
- Los reflejos de luz y las sombras no son puntos: un punto es una marca redonda y oscura (o de color) hundida en la ficha.
Responde ÚNICAMENTE con JSON válido en este formato exacto, sin texto extra ni markdown:
{"fichas":[{"izquierda":6,"derecha":5,"subtotal":11},{"izquierda":4,"derecha":0,"subtotal":4}],"puntos":15,"detalle":"6-5 (11) + 4-0 (4)"}
Si no ves ninguna ficha boca arriba responde {"fichas":[],"puntos":0,"detalle":"sin fichas"}.`;

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    fichas: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { izquierda: { type: 'INTEGER' }, derecha: { type: 'INTEGER' }, subtotal: { type: 'INTEGER' } },
        required: ['izquierda', 'derecha'],
      },
    },
    puntos: { type: 'INTEGER' },
    detalle: { type: 'STRING' },
  },
  required: ['fichas'],
};

const MAX_B64 = 4 * 1024 * 1024;
const pip = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 0 && n <= 6 ? n : null; };

// La suma la hace JavaScript, nunca la IA
function computeResult(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Gemini no devolvió JSON');
  const obj = JSON.parse(m[0]);
  if (!Array.isArray(obj.fichas)) throw new Error('Gemini no devolvió la lista de fichas');
  const fichas = [];
  for (const f of obj.fichas) {
    const a = pip(f && f.izquierda), b = pip(f && f.derecha);
    if (a === null || b === null) continue; // valores imposibles: se descartan
    fichas.push({ izquierda: a, derecha: b, subtotal: a + b });
  }
  const puntos = fichas.reduce((s, f) => s + f.subtotal, 0);
  const detalle = fichas.length ? fichas.map((f) => `${f.izquierda}-${f.derecha} (${f.subtotal})`).join(' + ') : 'sin fichas boca arriba';
  const iaPuntos = Number(obj.puntos);
  return { puntos, fichas_detectadas: fichas.length, fichas, detalle, ...(Number.isFinite(iaPuntos) && iaPuntos !== puntos ? { suma_ia: iaPuntos } : {}) };
}

async function askGemini(model, key, mime, data) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ inline_data: { mime_type: mime, data } }, { text: PROMPT }] }],
      generationConfig: { temperature: 0.1, responseMimeType: 'application/json', responseSchema: SCHEMA },
    }),
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(`Google (${model}): ${(json && json.error && json.error.message) || 'HTTP ' + r.status}`);
    err.status = r.status;
    throw err;
  }
  const text = (json.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  if (!text) throw new Error(`Google (${model}): ${json.promptFeedback?.blockReason || json.candidates?.[0]?.finishReason || 'respuesta vacía'}`);
  return computeResult(text);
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
      if (e.status === 400 && /api key/i.test(e.message)) break;
      if (e.status === 401 || e.status === 403) break;
    }
  }
  return res.status(502).json({ error: errors[0] || 'Error contando las fichas', errores: errors });
};

module.exports.config = { maxDuration: 60 };
