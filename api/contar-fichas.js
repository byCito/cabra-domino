// Vercel Serverless Function: cuenta los puntos de las fichas en una foto con Gemini.
// La clave se lee de la variable de entorno `conteo` (nunca llega al navegador).

const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const PROMPT =
  'Eres un árbitro experto de dominó dominicano. Cuenta con máxima precisión la suma total de los puntos (pips) de todas las fichas de dominó boca arriba visibles en esta imagen. Responde ÚNICAMENTE con un objeto JSON válido con este formato exacto: {"puntos": numero_entero, "fichas_detectadas": numero_entero, "detalle": "breve resumen ej: 6-6 (12) + 5-3 (8)"}. No agregues texto extra ni markdown.';
const MAX_B64 = 4 * 1024 * 1024; // ~3 MB de imagen

function parseResult(text) {
  const clean = String(text || '').replace(/```(?:json)?/gi, '').trim();
  const m = clean.match(/\{[\s\S]*\}/);
  const obj = JSON.parse(m ? m[0] : clean);
  const puntos = Math.max(0, Math.round(Number(obj.puntos)));
  const fichas = Math.max(0, Math.round(Number(obj.fichas_detectadas)));
  if (!Number.isFinite(puntos)) throw new Error('sin puntos');
  return { puntos, fichas_detectadas: Number.isFinite(fichas) ? fichas : 0, detalle: String(obj.detalle || '').slice(0, 300) };
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Usa POST' });
  }
  const key = process.env.conteo;
  if (!key) return res.status(500).json({ error: 'Falta la variable de entorno "conteo" en Vercel' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  let image = body && (body.image || body.imagen);
  let mime = (body && body.mimeType) || 'image/jpeg';
  if (typeof image !== 'string' || !image) return res.status(400).json({ error: 'Falta la imagen en Base64' });
  const dataUrl = image.match(/^data:(image\/[a-z0-9.+-]+);base64,(.*)$/i);
  if (dataUrl) { mime = dataUrl[1]; image = dataUrl[2]; }
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(mime)) return res.status(400).json({ error: 'Formato de imagen no soportado' });
  if (image.length > MAX_B64) return res.status(413).json({ error: 'La imagen es muy pesada' });

  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: PROMPT }, { inline_data: { mime_type: mime, data: image } }] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json' },
      }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error('Gemini error', r.status, data && data.error && data.error.message);
      return res.status(502).json({ error: 'La IA no pudo procesar la foto' });
    }
    const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
    let out;
    try { out = parseResult(text); } catch {
      return res.status(422).json({ error: 'No pude leer las fichas, prueba otra foto' });
    }
    return res.status(200).json(out);
  } catch (e) {
    console.error('contar-fichas', e);
    return res.status(500).json({ error: 'Error contando las fichas' });
  }
};

module.exports.config = { maxDuration: 30 };
