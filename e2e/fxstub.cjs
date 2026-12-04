// Stand-in for the Frankfurter API (blocked in this sandbox).
require('http').createServer((req, res) => {
  if (!req.url.startsWith('/latest')) { res.writeHead(404); return res.end() }
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ amount: 1.0, base: 'EUR', date: '2026-12-03', rates: { USD: 1.0834, PLN: 4.3215, GBP: 0.8412, JPY: 162.6 } }))
}).listen(8099)
