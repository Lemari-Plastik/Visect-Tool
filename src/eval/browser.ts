import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import type {
  BoundingBox,
  ElementInspection,
  EnvironmentInfo,
  MockRouteSpec,
  ViewportConfig,
} from '../types.js';

const require = createRequire(import.meta.url);

export const DEFAULT_VIEWPORT: ViewportConfig = { width: 1280, height: 720 };

export const DEFAULT_CSS_PROPERTIES = [
  'display',
  'position',
  'visibility',
  'opacity',
  'color',
  'background-color',
  'font-size',
  'font-weight',
  'width',
  'height',
  'margin',
  'padding',
  'z-index',
  'overflow',
  'flex-direction',
  'justify-content',
  'align-items',
  'transform',
];

const STABILIZATION_CSS = `
*, *::before, *::after {
  animation-duration: 0s !important;
  animation-delay: 0s !important;
  animation-iteration-count: 1 !important;
  transition-duration: 0s !important;
  transition-delay: 0s !important;
  scroll-behavior: auto !important;
  caret-color: transparent !important;
}
`;

export function getPlaywrightPackageVersion(): string {
  try {
    const pkg = require('playwright/package.json') as { version?: string };
    return pkg.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

export function getEnvironmentInfo(chromiumVersion?: string): EnvironmentInfo {
  return {
    playwright: getPlaywrightPackageVersion(),
    ...(chromiumVersion ? { chromium: chromiumVersion } : {}),
    node: process.version,
    os: process.platform,
  };
}

function guessContentType(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case '.json':
      return 'application/json; charset=utf-8';
    case '.html':
    case '.htm':
      return 'text/html; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'application/javascript; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    default:
      return 'text/plain; charset=utf-8';
  }
}

async function applyNetworkControls(
  context: BrowserContext,
  page: Page,
  mockRoutes?: MockRouteSpec[],
  harPath?: string,
): Promise<void> {
  if (harPath) {
    const resolvedHar = resolve(harPath);
    if (!existsSync(resolvedHar)) {
      throw new Error(`HAR file not found: ${resolvedHar}`);
    }
    await context.routeFromHAR(resolvedHar, { notFound: 'fallback' });
  }

  if (mockRoutes && mockRoutes.length > 0) {
    for (const spec of mockRoutes) {
      await page.route(spec.pattern, async (route) => {
        let body: Buffer | string = spec.body ?? '';
        let contentType = spec.contentType;

        if (spec.filePath) {
          body = readFileSync(spec.filePath);
          contentType = contentType ?? guessContentType(spec.filePath);
        } else if (!contentType) {
          const trimmed = (spec.body ?? '').trim();
          contentType =
            trimmed.startsWith('{') || trimmed.startsWith('[')
              ? 'application/json; charset=utf-8'
              : 'text/plain; charset=utf-8';
        }

        await route.fulfill({
          status: spec.status ?? 200,
          contentType,
          body,
        });
      });
    }
  }
}

export interface PageCaptureOptions {
  url: string;
  selector: string;
  viewport?: ViewportConfig;
  mask?: string[];
  mockRoutes?: MockRouteSpec[];
  harPath?: string;
  waitMs?: number;
  waitForSelector?: string;
  extraCssProperties?: string[];
  navigationTimeoutMs?: number;
}

export interface ElementCaptureSnapshot {
  exists: boolean;
  visible: boolean;
  boundingBox: BoundingBox | null;
  computedStyles: Record<string, string>;
  textContent: string | null;
  screenshotBuffer: Buffer | null;
  environment: EnvironmentInfo;
}

async function launchStabilizedPage(
  browser: Browser,
  options: PageCaptureOptions,
): Promise<{ context: BrowserContext; page: Page }> {
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;

  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
  });

  const page = await context.newPage();
  await applyNetworkControls(context, page, options.mockRoutes, options.harPath);

  await page.goto(options.url, {
    waitUntil: 'domcontentloaded',
    timeout: options.navigationTimeoutMs ?? 30_000,
  });

  // DET-01: Disable animations, transitions, and caret immediately
  await page.addStyleTag({ content: STABILIZATION_CSS });

  // Wait for network idle (best-effort cap so persistent sockets/SSE do not hang)
  try {
    await page.waitForLoadState('networkidle', { timeout: 10_000 });
  } catch {
    // Best effort: proceed if app holds open polling/SSE connections
  }

  // Wait for webfonts to finish loading
  await page.evaluate(async () => {
    if (document.fonts && 'ready' in document.fonts) {
      await document.fonts.ready;
    }
  });

  if (options.waitForSelector) {
    await page.locator(options.waitForSelector).first().waitFor({ state: 'visible', timeout: 10_000 });
  }

  const settleMs = options.waitMs ?? 100;
  if (settleMs > 0) {
    await page.waitForTimeout(settleMs);
  }

  return { context, page };
}

function buildMaskLocators(page: Page, maskSelectors?: string[]): Locator[] {
  if (!maskSelectors || maskSelectors.length === 0) {
    return [];
  }
  return maskSelectors.map((sel) => page.locator(sel));
}

async function readElementSnapshot(
  page: Page,
  selector: string,
  maskSelectors: string[] | undefined,
  extraCssProperties: string[] | undefined,
  captureScreenshot: boolean,
): Promise<Omit<ElementCaptureSnapshot, 'environment'>> {
  const locator = page.locator(selector).first();
  const count = await locator.count();
  const exists = count > 0;

  if (!exists) {
    return {
      exists: false,
      visible: false,
      boundingBox: null,
      computedStyles: {},
      textContent: null,
      screenshotBuffer: null,
    };
  }

  const visible = await locator.isVisible();
  const rawBox = visible ? await locator.boundingBox() : null;
  const boundingBox: BoundingBox | null = rawBox
    ? { x: rawBox.x, y: rawBox.y, width: rawBox.width, height: rawBox.height }
    : null;

  const cssProps = Array.from(new Set([...DEFAULT_CSS_PROPERTIES, ...(extraCssProperties ?? [])]));
  const computedStyles = await locator.evaluate((el, props) => {
    const cs = window.getComputedStyle(el);
    const out: Record<string, string> = {};
    for (const p of props) {
      out[p] = cs.getPropertyValue(p).trim();
    }
    return out;
  }, cssProps);

  const textContent = (await locator.textContent())?.trim() ?? null;

  let screenshotBuffer: Buffer | null = null;
  if (captureScreenshot && visible && boundingBox && boundingBox.width > 0 && boundingBox.height > 0) {
    const masks = buildMaskLocators(page, maskSelectors);
    screenshotBuffer = await locator.screenshot({
      animations: 'disabled',
      caret: 'hide',
      mask: masks.length > 0 ? masks : undefined,
      maskColor: '#FF00FF',
      type: 'png',
    });
  }

  return {
    exists,
    visible,
    boundingBox,
    computedStyles,
    textContent,
    screenshotBuffer,
  };
}

export async function withChromiumBrowser<T>(fn: (browser: Browser) => Promise<T>): Promise<T> {
  const extraArgs = process.env.VISECT_CHROMIUM_ARGS
    ? process.env.VISECT_CHROMIUM_ARGS.split(/\s+/).filter(Boolean)
    : [];
  const browser = await chromium.launch({
    headless: true,
    ...(extraArgs.length > 0 ? { args: extraArgs } : {}),
  });
  try {
    return await fn(browser);
  } finally {
    await browser.close();
  }
}

/**
 * Capture N sequential screenshots of an element on a stabilized page (used for DET-02
 * stability check with N=2 and DET-03 baseline noise floor with N>=3).
 */
export async function captureMultipleElementScreenshots(
  options: PageCaptureOptions,
  count: number,
  pauseBetweenMs = 150,
): Promise<{
  snapshot: ElementCaptureSnapshot;
  captures: Buffer[];
}> {
  return withChromiumBrowser(async (browser) => {
    const environment = getEnvironmentInfo(browser.version());
    const { context, page } = await launchStabilizedPage(browser, options);

    try {
      const first = await readElementSnapshot(
        page,
        options.selector,
        options.mask,
        options.extraCssProperties,
        true,
      );

      const captures: Buffer[] = [];
      if (first.screenshotBuffer) {
        captures.push(first.screenshotBuffer);
        const locator = page.locator(options.selector).first();
        const masks = buildMaskLocators(page, options.mask);

        for (let i = 1; i < count; i += 1) {
          if (pauseBetweenMs > 0) {
            await page.waitForTimeout(pauseBetweenMs);
          }
          const buf = await locator.screenshot({
            animations: 'disabled',
            caret: 'hide',
            mask: masks.length > 0 ? masks : undefined,
            maskColor: '#FF00FF',
            type: 'png',
          });
          captures.push(buf);
        }
      }

      return {
        snapshot: { ...first, environment },
        captures,
      };
    } finally {
      await context.close();
    }
  });
}

export async function captureElementSnapshot(
  options: PageCaptureOptions,
  includeScreenshot = true,
): Promise<ElementCaptureSnapshot> {
  return withChromiumBrowser(async (browser) => {
    const environment = getEnvironmentInfo(browser.version());
    const { context, page } = await launchStabilizedPage(browser, options);
    try {
      const data = await readElementSnapshot(
        page,
        options.selector,
        options.mask,
        options.extraCssProperties,
        includeScreenshot,
      );
      return { ...data, environment };
    } finally {
      await context.close();
    }
  });
}

export interface InspectElementOptions extends PageCaptureOptions {
  outputDir?: string;
  includeImage?: boolean;
}

export async function inspectElement(options: InspectElementOptions): Promise<ElementInspection> {
  const snapshot = await captureElementSnapshot(options, true);

  let screenshotPath: string | null = null;
  let screenshotBase64: string | undefined;

  if (snapshot.screenshotBuffer) {
    const targetDir = options.outputDir ?? join(process.cwd(), '.visect', 'inspections');
    mkdirSync(targetDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    screenshotPath = join(targetDir, `inspect-${stamp}.png`);
    mkdirSync(dirname(screenshotPath), { recursive: true });
    writeFileSync(screenshotPath, snapshot.screenshotBuffer);
    if (options.includeImage) {
      screenshotBase64 = snapshot.screenshotBuffer.toString('base64');
    }
  }

  return {
    url: options.url,
    selector: options.selector,
    exists: snapshot.exists,
    visible: snapshot.visible,
    boundingBox: snapshot.boundingBox,
    computedStyles: snapshot.computedStyles,
    textContent: snapshot.textContent,
    screenshotPath,
    ...(screenshotBase64 ? { screenshotBase64 } : {}),
    environment: snapshot.environment,
  };
}
