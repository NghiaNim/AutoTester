/**
 * Drives the learn screen in headless Chrome the way a learner would: upload a deck, wait for the topics, open a
 * slide, tick two topics, make a quiz, answer it, check the answers and open a source slide.
 *
 *   npm run learn:check -- <deck.pdf> [base URL, default http://127.0.0.1:3000] [screenshot folder]
 *
 * It makes real model calls through the running app (a 5-question quiz costs about $0.10; organizing a deck the cache
 * has not seen costs about $0.004 a page). Exits non-zero on any failed step or page error.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import puppeteer from "puppeteer-core";
import type { ElementHandle, Page } from "puppeteer-core";
import { chromePath } from "@/lib/render/chrome";

const [deck, base = "http://127.0.0.1:3000", shots = path.join(process.cwd(), ".cache", "learn-check")] = process.argv.slice(2);
if (!deck) {
  console.error("usage: npm run learn:check -- <deck.pdf> [base URL] [screenshot folder]");
  process.exit(2);
}

const log = (line: string) => console.log(line);
const textOf = (page: Page) => page.evaluate(() => document.body.innerText);

async function waitForText(page: Page, needle: string | RegExp, timeoutMs: number, failOn?: RegExp): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const text = await textOf(page);
    if (typeof needle === "string" ? text.includes(needle) : needle.test(text)) return;
    if (failOn && failOn.test(text)) throw new Error(`the page shows an error: ${text.match(failOn)![0]}`);
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out after ${timeoutMs / 1000}s waiting for ${needle}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function buttonWithText(page: Page, pattern: RegExp, scope = "body"): Promise<ElementHandle<HTMLButtonElement>> {
  const buttons = await page.$$(`${scope} button`);
  for (const b of buttons) {
    const t = await b.evaluate((el) => el.textContent ?? "");
    if (pattern.test(t)) return b as ElementHandle<HTMLButtonElement>;
  }
  throw new Error(`no button matching ${pattern}`);
}

async function main(): Promise<void> {
  const executablePath = chromePath();
  if (!executablePath) throw new Error("Chrome was not found; set CHROME_PATH");
  await mkdir(shots, { recursive: true });
  const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--no-first-run", "--no-default-browser-check"] });
  const problems: string[] = [];
  let n = 0;
  try {
    const page = await browser.newPage();
    page.on("pageerror", (e) => problems.push(`page error: ${e instanceof Error ? e.message : String(e)}`));
    page.on("console", (m) => {
      if (m.type() === "error" && !/favicon/.test(m.text())) problems.push(`console error: ${m.text()}`);
    });
    const shot = async (name: string) => {
      n += 1;
      const file = path.join(shots, `${String(n).padStart(2, "0")}-${name}.png`);
      await writeFile(file, await page.screenshot({ fullPage: false }));
      log(`  screenshot ${file}`);
    };
    await page.setViewport({ width: 1280, height: 900 });

    log("1. open /learn and upload the deck");
    await page.goto(`${base}/learn`, { waitUntil: "networkidle0" });
    const input = (await page.$('input[type="file"]')) as ElementHandle<HTMLInputElement> | null;
    if (!input) throw new Error("no file input on the page");
    await input.uploadFile(path.resolve(deck));
    await waitForText(page, path.basename(deck), 30_000, /Organizing failed[^\n]*/);
    log("2. wait for the topics");
    await page.waitForFunction(() => !document.body.innerText.includes("Reading and organizing"), { timeout: 600_000 });
    await waitForText(page, /\d+ slides/, 10_000, /Organizing failed[^\n]*/);
    const topics = await page.$$eval('input[aria-label^="Choose all of "]', (els) => els.map((e) => e.getAttribute("aria-label")!.replace("Choose all of ", "")));
    log(`   units and topics: ${topics.join(" | ")}`);
    await shot("topics");

    log("3. open a slide");
    const slide = await buttonWithText(page, /^p\. \d+|^slide \d+|^part \d+/, 'section[aria-label="Topics"]');
    const slideText = await slide.evaluate((el) => el.textContent);
    await slide.click();
    await waitForText(page, /Text the app read|Slide text/i, 15_000);
    const hasPdf = (await page.$("main iframe")) !== null;
    log(`   opened "${slideText}"; original page shown: ${hasPdf}`);
    await shot("slide");

    log("4. tick two topics and make a 5-question quiz");
    const groups = await page.$$('section[aria-label="Topics"] li li input[aria-label^="Choose all of "]');
    if (groups.length < 2) throw new Error(`expected at least two topics, found ${groups.length}`);
    await groups[groups.length - 1]!.click();
    await groups[groups.length - 2]!.click();
    const make = await buttonWithText(page, /^Quiz me on \d+ slides?$/);
    log(`   ${await make.evaluate((el) => el.textContent)}`);
    await make.click();
    await waitForText(page, "Writing your quiz", 30_000, /could not be written[^\n]*/);
    await shot("writing");
    await waitForText(page, "Check my answers", 600_000, /This quiz could not be written[\s\S]{0,300}/);
    await shot("quiz");

    log("5. answer every question");
    const questions = await page.$$("main ol > li");
    for (const [i, q] of questions.entries()) {
      const radios = await q.$$('input[type="radio"]');
      // Clicked in the page, not by position: a radio scrolled to the bottom edge sits under the sticky submit bar.
      if (radios.length > 0) await radios[i % radios.length]!.evaluate((el) => el.click());
      const box = await q.$("textarea");
      if (box) await box.type("It is explained on the slides: the main idea and why it matters for the system described.");
    }
    await waitForText(page, `${questions.length} of ${questions.length} answered`, 5_000);
    await (await buttonWithText(page, /^Check my answers$/)).click();
    await page.waitForSelector('section[aria-label="Score"]', { timeout: 300_000 });
    const score = await page.$eval('section[aria-label="Score"]', (el) => (el as HTMLElement).innerText.replace(/\s+/g, " "));
    log(`   ${score}`);
    const explained = (await textOf(page)).match(/Explanation/g)?.length ?? 0;
    if (explained !== questions.length) throw new Error(`expected an explanation per question, found ${explained} for ${questions.length}`);
    await shot("results");

    log("6. open a source slide from the results");
    await (await buttonWithText(page, /p\. \d+|slide \d+|part \d+/, "main ol")).click();
    await waitForText(page, /Text the app read|Slide text/i, 15_000);
    await shot("source-slide");

    log("7. phone width");
    await page.setViewport({ width: 390, height: 844, isMobile: true });
    await page.goto(`${base}/learn`, { waitUntil: "networkidle0" });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 1) problems.push(`the page scrolls sideways by ${overflow}px at phone width`);
    await shot("phone");
  } finally {
    await browser.close();
  }
  if (problems.length > 0) throw new Error(problems.join("\n"));
  log("learn check passed");
}

main().catch((e) => {
  console.error(`learn check FAILED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
