const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const work = process.env.DECK_TMP;
const { chromium } = require(path.join(work, 'node_modules', 'playwright'));

async function render() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, args: ['--allow-file-access-from-files'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const html = pathToFileURL(path.resolve(process.env.PRESENTACION + '.html')).href + '?estatico';
    await page.goto(html + '#1', { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    const fontNames = await page.evaluate(() => [...new Set([...document.fonts].filter(font => font.status === 'loaded').map(font => font.family.replace(/["']/g, '')))]);
    for (const name of ['Bricolage Grotesque', 'Instrument Sans', 'JetBrains Mono']) {
      if (!fontNames.includes(name)) throw new Error('No se cargó la fuente ' + name + ': ' + fontNames.join(', '));
    }
    if (await page.locator('.slide').count() !== 13) throw new Error('El HTML debe tener 13 diapositivas');
    const report = [];
    const speakerNotes = [];
    for (let index = 1; index <= 13; index++) {
      await page.evaluate(n => { location.hash = String(n); }, index);
      const active = page.locator('.slide').nth(index - 1);
      await active.waitFor({ state: 'visible' });
      await page.waitForFunction(n => document.querySelectorAll('.slide')[n - 1].classList.contains('active'), index);
      await active.locator('img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
      const visibleText = await active.innerText();
      const required = { 1: '48 gimnasios', 5: '38 modelos', 6: '102 PR fusionados', 7: '1.708', 8: 'Javier Badilla', 10: '310 casos aprobados', 11: '24 h' };
      if (required[index] && !visibleText.includes(required[index])) throw new Error('Falta texto visible en diapositiva ' + index);
      if (/1\.248|280\s*\/\s*281|83 PR/.test(visibleText)) throw new Error('Cifra anterior en diapositiva ' + index);
      const signature = active.getByRole('img', { name: 'Duoc UC', exact: true });
      if (await signature.count() !== 1) throw new Error('Falta el logo de Duoc UC en diapositiva ' + index);
      await signature.evaluate(element => {
        const background = getComputedStyle(element).backgroundImage;
        const logo = new Image();
        logo.src = background.slice(5, -2);
        return logo.decode();
      });
      const presenter = await active.getAttribute('data-who');
      const language = await active.getAttribute('data-lang');
      const cue = 'Presenta: ' + presenter + (language === 'EN' ? ' · Guion en inglés' : '');
      speakerNotes.push([cue, ...await active.locator('aside.notes p').allTextContents()]);
      await page.screenshot({ path: path.join(work, index + '.png'), animations: 'disabled' });
      await page.pdf({ path: path.join(work, index + '.pdf'), preferCSSPageSize: true, printBackground: true, pageRanges: '1' });
      report.push(await active.evaluate(slide => ({
        title: (slide.querySelector('h1, h2')?.textContent || '').trim(),
        images: slide.querySelectorAll('img').length,
      })));
    }
    if (speakerNotes.some(paragraphs => !paragraphs.length)) throw new Error('Faltan notas');
    await fs.writeFile(path.join(work, 'notes.json'), JSON.stringify(speakerNotes), 'utf8');
    console.log(JSON.stringify({ fontNames, slides: report }, null, 2));
  } finally {
    await browser.close();
  }
}

render().catch(error => { console.error(error); process.exitCode = 1; });
