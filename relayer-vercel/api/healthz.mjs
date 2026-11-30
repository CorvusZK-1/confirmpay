export default function handler(req, res) { res.setHeader("content-type", "application/json"); res.setHeader("access-control-allow-origin", "*"); res.end(JSON.stringify({ ok: true })); }
