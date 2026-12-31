/* Takes the README pictures from the real page, with seed 42 and the cutoff at 600.
   Run it from a folder with playwright installed (it uses the Chrome on this machine):
     node <repo>/tools/readme_shots.cjs
   Writes .github/readme/cutoff-{light,dark}.png and cutoff-phone-{light,dark}.png.
   That folder is left out of the Pages upload, so the pictures are not part of the site. */
const { createRequire } = require('node:module');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = createRequire(path.join(process.cwd(), 'x.js'))('playwright');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, '.github', 'readme');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const CUTOFF = 600;

// the page must show the same numbers as the checked golden values
const g = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/golden.json'), 'utf8')).econ_600;
const EXPECT = { 'k-appr': (g.approval_rate * 100).toFixed(1) + '%', 'k-profit': '£' + (g.profit / 1e6).toFixed(2) + 'M' };

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  const file = path.join(ROOT, url === '/' ? 'index.html' : url);
  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  });
});

server.listen(0, '127.0.0.1', async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    for (const theme of ['light', 'dark'])
      for (const [name, width] of [['cutoff', 900], ['cutoff-phone', 440]]) {
        const page = await browser.newPage({ viewport: { width, height: 2400 }, colorScheme: theme, deviceScaleFactor: name === 'cutoff' ? 1.7 : 2 });
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        await page.waitForSelector('#chart-profit svg');
        await page.locator('#cutoff').fill(String(CUTOFF));
        await page.evaluate(() => document.fonts.ready);
        for (const [id, want] of Object.entries(EXPECT)) {
          const got = await page.locator('#' + id).textContent();
          if (got !== want) throw new Error(`${id}: page says ${got}, golden.json says ${want}`);
        }
        const card = await page.locator('.card:has(#cutoff)').boundingBox();
        // the whole card on a desktop; on a phone, stop after the profit chart
        const chart = await page.locator('#chart-profit').boundingBox();
        const height = name === 'cutoff' ? card.height : chart.y + chart.height + 10 - card.y;
        await page.screenshot({
          path: path.join(OUT, `${name}-${theme}.png`),
          clip: { x: card.x, y: card.y, width: card.width, height },
        });
        await page.close();
      }
  } finally {
    await browser.close();
    server.close();
  }
});
