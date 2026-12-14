// web_check.js -- the pages of rv-api in a real browser (Chromium, Playwright), from tests/test_web.py: the jar of
// test_api.py, its little bank, its users tst_desk (DESK), tst_doc (DOCTOR), tst_adm (ADMIN), its doctor (RES) and
// service (SVC) working Mondays 9:00-14:00, and a client (CLIENT, phone PHONE) whose name carries XSS.
const { chromium } = require('playwright');

const { BASE, DAY, RES, RES_NAME, SVC, CLIENT, CLIENT2, PHONE, SHOTS } = process.env;
const PW = JSON.parse(process.env.PWS);
let failed = 0;
function ok(cond, what) {
  console.log((cond ? 'ok   ' : 'FAIL ') + what);
  if (!cond) failed += 1;
}

// nothing of "null", "undefined" or "false" left in the page as text
async function noStray(page, what) {
  const bad = await page.evaluate(() => {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const out = [];
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (['null', 'undefined', 'false', 'NaN'].includes(n.textContent.trim())) out.push(n.parentElement.tagName + ': ' + n.textContent);
    }
    return out;
  });
  ok(bad.length === 0, what + ': no stray null/undefined' + (bad.length ? ' ' + bad.join(', ') : ''));
}

async function login(page, user, pw) {
  await page.goto(BASE + '/web/index.html#/login');
  await page.waitForSelector('input[name=username]');
  await page.fill('input[name=username]', user);
  await page.fill('input[name=password]', pw);
  await page.click('button[type=submit]');
}

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

// a little PNG (8x8, red): an X-ray of the tests
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC', 'base64');

// a little PDF: an exam of the tests
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj '
  + '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

let page = null;
const errors = [];
(async () => {
  const browser = await chromium.launch();
  async function newPage(phone) {
    const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
      : { viewport: { width: 1280, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('console', (m) => { if (m.type() === 'error' && !/status of 4[0-9][0-9]/.test(m.text())) errors.push(m.text()); });
    p.on('dialog', (d) => d.accept('Λόγος από τη σελίδα'));
    return p;
  }

  // a wrong password: the words of the bank, no session
  page = await newPage(false);
  await login(page, 'tst_desk', 'wrong');
  await page.waitForSelector('main [role=alert]:not(:empty)');
  ok(!(await page.isVisible('#top')), 'a wrong password: no menu');

  // DESK: the diary of a Monday; a free 10:00 booked for the client found by phone
  await login(page, 'tst_desk', PW.tst_desk);
  await page.waitForSelector('#nav a');
  const menu = await page.$$eval('#nav a', (a) => a.map((x) => x.textContent));
  ok(menu.includes('Ημερολόγιο') && menu.includes('Πελάτες') && !menu.includes('Ρυθμίσεις'), 'DESK: the menu without the setup');
  await page.goto(`${BASE}/web/index.html#/diary?day=${DAY}&resource_id=${RES}`);
  await page.waitForSelector('.diary');
  ok((await page.textContent('h1')).startsWith('Δευτέρα'), 'the diary: its day');
  const frees = await page.$$('.diary button.free');
  ok(frees.length === 20, `the diary: 9:00-14:00 in 15' free (${frees.length})`);
  await page.click(`button[aria-label="Νέο ραντεβού ${RES_NAME} 10:00"]`);
  await page.waitForSelector('dialog[open]');
  await page.fill('dialog input[placeholder^="επώνυμο"]', PHONE);
  await page.waitForSelector('dialog .picks button');
  await page.click('dialog .picks button');
  await page.selectOption('dialog select >> nth=1', SVC);
  await page.click('dialog button:has-text("Ελεύθερες ώρες")');
  await page.waitForSelector('dialog .buttons button:has-text("13:30")');
  ok(true, 'the free times of the day');
  await page.click('dialog button[type=submit]');
  await page.waitForSelector('.diary .appt');
  ok((await page.textContent('.diary .appt')).includes('10:00'), 'booked: in the diary at 10:00');
  ok(await page.evaluate(() => window.__xss === undefined), 'a name with HTML: shown as text');
  await noStray(page, 'the diary');
  await shot(page, 'diary');

  // the appointment: confirmed; the card of its client
  await page.click('.diary .appt');
  await page.waitForSelector('dialog[open]');
  await page.click('dialog button:has-text("Επιβεβαίωση")');
  await page.waitForSelector('.diary .appt.sC');
  ok(true, 'confirmed');
  // arrived, then paid: its price, cash; a mark on the diary, the payment in the appointment
  await page.click('.diary .appt');
  await page.waitForSelector('dialog[open]');
  await page.click('dialog button:has-text("Ήρθε")');
  await page.waitForSelector('.diary .appt.sA');
  await page.click('.diary .appt');
  await page.waitForSelector('dialog[open] .pay input[name=amount]');
  ok(Number(await page.inputValue('dialog[open] .pay input[name=amount]')) > 0, 'the payment: the price of the service');
  await page.click('dialog[open] .pay button:has-text("Είσπραξη")');
  await page.waitForFunction(() => document.querySelector('.diary .appt.sA').textContent.includes('€'));
  await page.click('.diary .appt');
  await page.waitForSelector('dialog[open] .paid');
  ok((await page.textContent('dialog[open] .paid')).includes('Εισπράχθηκε'), 'paid: in the appointment');
  ok(!(await page.textContent('dialog[open]')).includes('Πίσω σε κλεισμένο'), 'paid: not back to booked');
  await shot(page, 'paid');
  await page.keyboard.press('Escape');
  await page.goto(`${BASE}/web/index.html#/clients?q=${PHONE}`);
  await page.waitForSelector('main table a');
  await page.click('main table a');
  await page.waitForSelector('main h2');
  ok((await page.textContent('main')).includes('Ήρθε'), 'the card: its appointment');
  ok(!(await page.textContent('main')).includes('Αρχεία ('), 'DESK: no files');
  await noStray(page, 'the card');
  // the reminders: the client agrees (its dialog), the list of what was sent
  await page.goto(`${BASE}/web/index.html#/clients`);
  await page.click('text=Νέος πελάτης');
  await page.waitForSelector('dialog[open] input[name="remind_box"]');
  ok((await page.textContent('dialog[open]')).includes('υπενθύμιση'), 'a client: agrees to the reminders');
  await page.keyboard.press('Escape');
  await page.goto(`${BASE}/web/index.html#/reminders`);
  await page.waitForFunction(() => document.querySelector('main h1')?.textContent === 'Υπενθυμίσεις');
  ok(!!(await page.$('main table')) && (await page.textContent('main')).includes('Δεν στέλνονται'), 'the reminders: the list');
  await noStray(page, 'the reminders');

  // DOCTOR: two files at once (an X-ray, a PDF) attached to the card; the gallery with the preview; a file opened,
  // the next one with the arrow; a comment on the exam
  const doc = await newPage(false);
  page = doc;
  await login(doc, 'tst_doc', PW.tst_doc);
  await doc.waitForSelector('#nav a');
  await doc.goto(`${BASE}/web/index.html#/client/${CLIENT}`);
  await doc.waitForSelector('.drop');
  await doc.setInputFiles('input[type=file]', [
    { name: 'ακτινογραφία.png', mimeType: 'image/png', buffer: PNG },
    { name: 'εξέταση αίματος.pdf', mimeType: 'application/pdf', buffer: PDF }]);
  const kinds = await doc.$$eval('.qrow select', (s) => s.map((x) => x.value));
  ok(kinds.join() === 'XRAY,PDF', 'each file its kind (' + kinds.join() + ')');
  await doc.click('button:has-text("Ανέβασμα (2)")');
  await doc.waitForSelector('.tile:has-text("εξέταση αίματος.pdf")');
  ok((await doc.$$('.gallery .tile')).length === 2, 'both in the gallery');
  await doc.waitForFunction(() => { const i = document.querySelector('.tile img'); return i && i.complete && i.naturalWidth > 0; });
  ok(true, 'the preview of the X-ray');
  await noStray(doc, 'the gallery');
  await shot(doc, 'gallery');
  await doc.click('.tile:has-text("ακτινογραφία.png")');
  await doc.waitForSelector('dialog[open] .viewer img');
  await doc.waitForFunction(() => document.querySelector('dialog[open] .viewer img').naturalWidth === 8);
  ok(true, 'opened in the page');
  await doc.fill('dialog[open] textarea[placeholder^="Σχόλιο"]', 'Χωρίς ευρήματα <b>ok</b>');
  await doc.click('dialog[open] button:has-text("Προσθήκη σχολίου")');
  await doc.waitForSelector('dialog[open] .comment .body');
  ok((await doc.textContent('dialog[open] .comment .body')) === 'Χωρίς ευρήματα <b>ok</b>', 'the comment, as text');
  await shot(doc, 'file');
  await doc.keyboard.press('Escape');
  await doc.waitForSelector('dialog[open]', { state: 'detached' });
  await doc.waitForSelector('.tile:has-text("💬 1")');
  ok(true, 'the gallery: its comment counted');
  await doc.click('.tile:has-text("ακτινογραφία.png")');
  await doc.waitForSelector('dialog[open] .viewer img');
  await doc.click('dialog[open] h2');
  // (the newest first: the PDF, uploaded after it, is the one before)
  ok((await doc.textContent('dialog[open] .buttons .muted')) === '2 / 2', 'the X-ray: second of two');
  await doc.keyboard.press('ArrowLeft');
  await doc.waitForSelector('dialog[open] .viewer iframe');
  ok((await doc.textContent('dialog[open] h2')).includes('εξέταση αίματος.pdf'), 'the arrow: the PDF');
  await doc.keyboard.press('Escape');
  await noStray(doc, 'the files');

  // DOCTOR: the comparison: from the gallery; the kinds chosen, the exams chosen side by side, zoomed together
  await doc.click('button.compare');
  await doc.waitForSelector('.panes .pane');
  ok(doc.url().includes('#/compare/'), 'the comparison: its page');
  await doc.click('.panel .buttons button:has-text("Ακτινογραφία")');
  await doc.click('.picks label:has-text("ακτινογραφία.png") input');
  await doc.waitForFunction(() => document.querySelectorAll('.panes .pane').length === 2);
  ok(/ids=\d+,\d+/.test(doc.url()), 'two exams, in the link (' + doc.url().split('?')[1] + ')');
  await doc.waitForSelector('.pane .frame img');
  await doc.waitForSelector('.pane .frame iframe');
  await doc.$eval('input[aria-label="Ζουμ"]', (z) => { z.value = '300'; z.dispatchEvent(new Event('input')); });
  ok(await doc.$eval('.frame.zoomable', (f) => f.querySelector('.imgwrap').offsetWidth >= f.clientWidth * 2.9), 'the zoom');
  await noStray(doc, 'the comparison');
  await shot(doc, 'compare');
  await doc.click('.pane:has(img) .phead button');
  await doc.waitForFunction(() => document.querySelectorAll('.panes .pane').length === 1);
  ok(true, 'one taken out');

  // DOCTOR: the differences of two X-rays (the newer with a white box): found, marked on both, zoomed on
  await doc.goto(`${BASE}/web/index.html#/compare/${CLIENT2}`);
  await doc.waitForFunction(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('Διαφορές')); return b && !b.hidden && !b.disabled; });
  await doc.click('button:has-text("Διαφορές")');
  await doc.waitForSelector('.found:not([hidden])');
  const marks = await doc.$$eval('.pane .mark', (ms) => ms.map((m) => ['left', 'top', 'width', 'height'].map((k) => parseFloat(m.style[k]) / 100)));
  ok(marks.length === 2, 'one difference, on both (' + marks.length + ')');
  const [mx, my, mw, mh] = marks[0] || [0, 0, 0, 0];
  ok(mx <= 0.6 && mx + mw >= 0.75 && my <= 0.2 && my + mh >= 0.4 && mw < 0.4, 'the difference: where the box is (' + marks[0] + ')');
  ok(Number(await doc.$eval('input[aria-label="Ζουμ"]', (z) => z.value)) > 100, 'zoomed on it');
  ok(!!(await doc.$('.pane canvas.heat')), 'the map of the differences');
  await shot(doc, 'compare-diff');
  await doc.goto(`${BASE}/web/index.html#/client/${CLIENT}`);
  await doc.waitForSelector('.drop');

  // DOCTOR: the medication: the allergies (red), a drug added, stopped with its reason (to the history)
  await doc.waitForSelector('dialog[open]', { state: 'detached' });
  ok((await doc.textContent('.allergy')).includes('καμία γνωστή'), 'no allergies yet');
  await doc.click('.allergy button:has-text("Αλλαγή")');
  await doc.fill('.allergy input', 'Πενικιλίνη <i>x</i>');
  await doc.click('.allergy button:has-text("Αποθήκευση")');
  await doc.waitForSelector('.allergy.on');
  ok((await doc.textContent('.allergy.on')).includes('Πενικιλίνη <i>x</i>'), 'the allergies: red, as text');
  await doc.click('button:has-text("Νέα αγωγή")');
  const mf = 'section.meds form';
  await doc.fill(`${mf} input[placeholder="π.χ. Amoxil"]`, 'Amoxil');
  await doc.fill(`${mf} input[placeholder="500 mg"]`, '500 mg');
  await doc.fill(`${mf} input[placeholder^="1 κάψουλα"]`, '1x3');
  await doc.click(`${mf} button:has-text("Καταχώριση")`);
  await doc.waitForSelector('section.meds table td:has-text("Amoxil")');
  ok((await doc.textContent('section.meds table')).includes('500 mg'), 'the drug: taking it');
  ok((await doc.textContent('.allergy.on')).includes('Πενικιλίνη'), 'the allergies: still there after the reload');
  await noStray(doc, 'the medication');
  await shot(doc, 'meds');
  await doc.click('section.meds button:has-text("Διακοπή")');
  await doc.fill('dialog[open] input[placeholder^="π.χ. παρενέργεια"]', 'εξάνθημα');
  await doc.click('dialog[open] button[type=submit]');
  await doc.waitForSelector('section.meds details summary:has-text("Ιστορικό αγωγής (1)")');
  ok((await doc.textContent('section.meds details')).includes('εξάνθημα'), 'stopped: in the history, with its reason');

  // ADMIN: the setup and the users; who looked
  const adm = await newPage(false);
  await login(adm, 'tst_adm', PW.tst_adm);
  await adm.waitForSelector('#nav a');
  await adm.goto(`${BASE}/web/index.html#/setup`);
  await adm.waitForSelector('main table');
  ok((await adm.$$('main input[aria-label="Δευτέρα"]')).length >= 1, 'the setup: the hours of each day');
  ok(await adm.evaluate((n) => [...document.querySelectorAll('main input[aria-label="Δευτέρα"]')].some((i) => i.value === '09:00-14:00'), RES_NAME),
    'the setup: 09:00-14:00 on Monday');
  await adm.waitForSelector('section.reminders input[name="REMIND_HOUR"]');
  ok(!(await adm.$('main .panel.row input[aria-label="REMIND_ON"]')), 'the setup: the reminders apart from the general');
  ok((await adm.textContent('section.reminders')).includes('SMS Gateway for Android'), 'the setup: the reminders');
  await noStray(adm, 'the setup');
  await shot(adm, 'setup');
  await adm.goto(`${BASE}/web/index.html#/users`);
  await adm.waitForFunction(() => [...document.querySelectorAll('main td input')].some((i) => i.value === 'tst_doc'));
  ok(true, 'the users');
  await adm.goto(`${BASE}/web/index.html#/client/${CLIENT}`);
  await adm.waitForSelector('details.access summary');
  ok((await adm.textContent('details.access summary')).startsWith('Ποιος είδε'), 'ADMIN: who looked');

  // a phone: the diary without a page scrolled sideways
  const ph = await newPage(true);
  await login(ph, 'tst_desk', PW.tst_desk);
  await ph.waitForSelector('#nav a');
  await ph.goto(`${BASE}/web/index.html#/diary?day=${DAY}`);
  await ph.waitForSelector('.diary');
  const wide = await ph.evaluate(() => document.documentElement.scrollWidth);
  ok(wide <= 391, `a phone: no sideways scroll of the page (${wide})`);
  await shot(ph, 'phone');

  ok(errors.length === 0, 'no errors in the pages' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch(async (e) => {
  console.log('FAIL ' + e);
  if (errors.length) console.log('errors in the pages: ' + errors.join(' | '));
  if (page) console.log(await page.content().catch(() => ''));
  process.exit(1);
});
