import { lookup } from 'node:dns/promises';
import { isIPv4, isIPv6 } from 'node:net';
import puppeteer, { type Browser } from 'puppeteer-core';

const maxRenderedHtmlBytes = 2_000_000;
let browserPromise: Promise<Browser> | undefined;
let activeChecks = 0;

/** Renders a public product page on the API server, never in the user's Chrome. */
export async function renderProductHtml(
  url: string,
  hasProductPrice: (html: string, pageUrl: string) => boolean,
): Promise<{ html: string; pageUrl: string }> {
  activeChecks += 1;
  let context: Awaited<ReturnType<Browser['createBrowserContext']>> | undefined;
  try {
    const browser = await getBrowser();
    context = await browser.createBrowserContext();
    const page = await context.newPage();
    const checkedHosts = new Map<string, Promise<boolean>>();
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      void (async () => {
        const resourceType = request.resourceType();
        if (resourceType === 'image' || resourceType === 'media' || resourceType === 'font') {
          await request.abort();
          return;
        }
        const target = new URL(request.url());
        if (target.protocol !== 'https:' || !await isPublicHost(target.hostname, checkedHosts)) {
          await request.abort();
          return;
        }
        await request.continue();
      })().catch(() => { void request.abort().catch(() => undefined); });
    });
    await page.setExtraHTTPHeaders({ 'accept-language': 'en-GB,en;q=0.9' });
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    if (!response?.ok()) throw new Error(`Rendered product page returned ${response?.status() ?? 'no response'}`);
    const expected = new URL(url);
    const actual = new URL(page.url());
    if (actual.origin !== expected.origin || actual.pathname.replace(/\/+$/, '') !== expected.pathname.replace(/\/+$/, '') ||
        actual.search !== expected.search) {
      throw new Error('Rendered page redirected to a different product');
    }
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const html = await page.content();
      if (Buffer.byteLength(html) > maxRenderedHtmlBytes) throw new Error('Rendered product page exceeded the size limit');
      if (hasProductPrice(html, page.url())) return { html, pageUrl: page.url() };
      if (attempt < 7) await new Promise(resolve => setTimeout(resolve, 1_000));
    }
    throw new Error('Rendered page contained no verifiable product price');
  } finally {
    await context?.close().catch(() => undefined);
    activeChecks -= 1;
    if (activeChecks === 0 && browserPromise) {
      const closing = browserPromise;
      browserPromise = undefined;
      await closing.then(browser => browser.close()).catch(() => undefined);
    }
  }
}

async function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = launchBrowser().catch(error => {
      browserPromise = undefined;
      throw error;
    });
  }
  return browserPromise;
}

async function launchBrowser(): Promise<Browser> {
  const localExecutable = process.env.TRACER_CHROME_EXECUTABLE_PATH ||
    (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined);
  if (localExecutable) {
    return puppeteer.launch({ executablePath: localExecutable, headless: true, timeout: 10_000 });
  }
  const chromium = (await import('@sparticuz/chromium')).default;
  return puppeteer.launch({
    executablePath: await chromium.executablePath(),
    args: chromium.args,
    headless: 'shell',
    timeout: 10_000,
  });
}

async function isPublicHost(host: string, cache: Map<string, Promise<boolean>>): Promise<boolean> {
  if (cache.size >= 30 && !cache.has(host)) return false;
  let result = cache.get(host);
  if (!result) {
    result = lookup(host, { all: true }).then(addresses => addresses.length > 0 &&
      addresses.every(({ address }) => isPublicAddress(address))).catch(() => false);
    cache.set(host, result);
  }
  return result;
}

function isPublicAddress(address: string): boolean {
  if (isIPv4(address)) {
    const [first = -1, second = -1] = address.split('.').map(Number);
    return !(first === 0 || first === 10 || first === 127 || first === 169 && second === 254 ||
      first === 172 && second >= 16 && second <= 31 || first === 192 && second === 168 ||
      first === 100 && second >= 64 && second <= 127 || first >= 224);
  }
  if (isIPv6(address)) {
    const value = address.toLowerCase();
    return !(value === '::' || value === '::1' || value.startsWith('fc') || value.startsWith('fd') ||
      /^fe[89ab]/.test(value) || value.startsWith('::ffff:'));
  }
  return false;
}
