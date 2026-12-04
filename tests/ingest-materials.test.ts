import { readFile } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { ingestMaterials } from "@/lib/pipeline";
import { MaterialSetSchema } from "@/lib/schemas";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";
import { makePdf } from "./helpers/make-pdf";

const deckFile = path.join(import.meta.dirname, "..", "fixtures", "packs", "mc-quiz", "materials", "deck.pptx");
const loadDeck = async () => ({ name: "deck.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", bytes: new Uint8Array(await readFile(deckFile)) });

/** Chunk IDs as they appear in the topic-map request. */
const idsIn = (text: string) => [...new Set(text.match(/\b[0-9a-f]{8}-\d+\b/g) ?? [])];

describe("ingestMaterials", () => {
  it("turns a deck into one chunk per slide, transcribes pictures and maps topics", async () => {
    const llm = fakeLlm({
      image_text: { text: "IMAGE FACT: the Ring of Fire", has_content: true },
      topic_map: (request) => {
        const ids = idsIn(llm.textOf(request));
        return {
          units: [
            {
              name: "Plate tectonics",
              topics: [
                { name: "Drift", weight: 3, chunk_ids: ids.slice(0, 5) },
                { name: "Boundaries", weight: 1, chunk_ids: [...ids.slice(5), "ffffffff-99"] },
                { name: "Ghost", weight: 2, chunk_ids: ["nope"] },
              ],
            },
            { name: "Empty unit", topics: [{ name: "Nothing", weight: 1, chunk_ids: ["nope"] }] },
          ],
        };
      },
    });
    const result = await ingestMaterials([{ kind: "file", file: await loadDeck() }], fakeDeps(llm));
    expect(result.error).toBeNull();
    const set = MaterialSetSchema.parse(result.data);

    expect(set.chunks).toHaveLength(10);
    expect(set.chunks[1]!.source).toEqual({ kind: "file", file: "deck.pptx", page: null, slide: 2 });
    expect(set.chunks[1]!.text).toContain("Alfred Wegener proposed continental drift in 1912");
    expect(set.chunks[7]!.text).toContain("IMAGE FACT: the Ring of Fire");
    expect(set.topic_list_only).toBe(false);

    expect(set.topics.map((t) => [t.id, t.name, t.weight])).toEqual([
      ["t1", "Drift", 0.75],
      ["t2", "Boundaries", 0.25],
    ]);
    const known = new Set(set.chunks.map((c) => c.id));
    expect(set.topics.flatMap((t) => t.chunk_ids).every((id) => known.has(id))).toBe(true);
    expect(set.topics.every((t) => t.excluded === false)).toBe(true);
  });

  it("gives the same chunk IDs for the same deck", async () => {
    const llm = fakeLlm({
      image_text: { text: "x", has_content: true },
      topic_map: (request) => ({ units: [{ name: "All", topics: [{ name: "All", weight: 1, chunk_ids: idsIn(llm.textOf(request)) }] }] }),
    });
    const a = await ingestMaterials([{ kind: "file", file: await loadDeck() }], fakeDeps(llm));
    const b = await ingestMaterials([{ kind: "file", file: await loadDeck() }], fakeDeps(llm));
    expect(a.data!.chunks.map((c) => c.id)).toEqual(b.data!.chunks.map((c) => c.id));
  });

  it("makes topics from a topic list without calling a model", async () => {
    const llm = fakeLlm({});
    const result = await ingestMaterials([{ kind: "topic_list", text: "- Hot spots\n2. Transform boundaries\n\n" }], fakeDeps(llm));
    const set = MaterialSetSchema.parse(result.data);
    expect(set.topic_list_only).toBe(true);
    expect(set.chunks).toEqual([]);
    expect(set.topics.map((t) => t.name)).toEqual(["Hot spots", "Transform boundaries"]);
    expect(llm.requests).toHaveLength(0);
  });

  it("refuses an empty topic list", async () => {
    const result = await ingestMaterials([{ kind: "topic_list", text: "  \n\t\n " }], fakeDeps(fakeLlm({})));
    expect(result).toMatchObject({ status: 422 });
  });

  it("refuses a deck with no readable content and names the file", async () => {
    const png = new Uint8Array(await sharp({ create: { width: 40, height: 40, channels: 3, background: "#ffffff" } }).png().toBuffer());
    const zip = new JSZip();
    zip.file("ppt/slides/slide1.xml", '<p:sld xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree/></p:cSld></p:sld>');
    zip.file(
      "ppt/slides/_rels/slide1.xml.rels",
      '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/blank.png"/></Relationships>',
    );
    zip.file("ppt/media/blank.png", png);
    const file = { name: "photos-only.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", bytes: await zip.generateAsync({ type: "uint8array" }) };
    const llm = fakeLlm({ image_text: { text: "", has_content: false } });
    const result = await ingestMaterials([{ kind: "file", file }], fakeDeps(llm));
    expect(result).toMatchObject({ status: 422 });
    expect(result.error).toMatch(/photos-only\.pptx/);
    expect(llm.requests.map((r) => r.schema_name)).toEqual(["image_text"]);
  });

  it("reads a web page into chunks that cite the URL", async () => {
    const words = Array(60).fill("magma").join(" ");
    const fetchImpl = (async () => new Response(`<html><body><p>${words}</p></body></html>`, { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch;
    const llm = fakeLlm({ topic_map: (request) => ({ units: [{ name: "Magma", topics: [{ name: "Magma", weight: 1, chunk_ids: idsIn(llm.textOf(request)) }] }] }) });
    const result = await ingestMaterials([{ kind: "url", url: "http://127.0.0.1:9/page.html" }], fakeDeps(llm, { fetchImpl, allowPrivateHosts: true }));
    const set = MaterialSetSchema.parse(result.data);
    expect(set.chunks).toHaveLength(1);
    expect(set.chunks[0]!.source).toEqual({ kind: "url", url: "http://127.0.0.1:9/page.html" });
  });

  it("refuses a page that needs JavaScript to show its text", async () => {
    const shell = '<!doctype html><html><head><title>App</title><script src="/bundle.js"></script></head><body><div id="root"></div><noscript>You need to enable JavaScript to run this app.</noscript></body></html>';
    const fetchImpl = (async () => new Response(shell, { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch;
    const llm = fakeLlm({});
    const result = await ingestMaterials([{ kind: "url", url: "http://127.0.0.1:9/app" }], fakeDeps(llm, { fetchImpl, allowPrivateHosts: true }));
    expect(result).toMatchObject({ status: 422 });
    expect(result.error).toMatch(/JavaScript/);
    expect(llm.requests).toHaveLength(0);
  });

  it("returns an error naming a corrupt deck instead of throwing", async () => {
    const bytes = new Uint8Array(await readFile(path.join(import.meta.dirname, "..", "fixtures", "bad-sources", "corrupt.pptx")));
    const result = await ingestMaterials([{ kind: "file", file: { name: "corrupt.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", bytes } }], fakeDeps(fakeLlm({})));
    expect(result).toMatchObject({ status: 422 });
    expect(result.error).toMatch(/corrupt\.pptx/);
  });

  it("returns an error naming a corrupt PDF", async () => {
    const result = await ingestMaterials([{ kind: "file", file: { name: "notes.pdf", mime: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) } }], fakeDeps(fakeLlm({})));
    expect(result).toMatchObject({ status: 422 });
    expect(result.error).toMatch(/notes\.pdf/);
  });

  it("a PDF deck becomes one chunk per page with { file, page } sources", async () => {
    const words = (n: number) => Array(30).fill(`word${n}`).join(" ");
    const bytes = await makePdf(["a", "b", "c"]);
    const llm = fakeLlm({
      pdf_pages: { pages: [1, 2, 3].map((page) => ({ page, text: page === 2 ? "" : words(page) })) },
      topic_map: (request) => ({ units: [{ name: "Lecture", topics: [{ name: "All", weight: 1, chunk_ids: idsIn(llm.textOf(request)) }] }] }),
    });
    const result = await ingestMaterials([{ kind: "file", file: { name: "lecture.pdf", mime: "application/pdf", bytes } }], fakeDeps(llm));
    expect(result.error).toBeNull();
    const set = MaterialSetSchema.parse(result.data);
    expect(set.chunks.map((c) => c.source)).toEqual([
      { kind: "file", file: "lecture.pdf", page: 1, slide: null },
      { kind: "file", file: "lecture.pdf", page: 3, slide: null },
    ]);
    expect(set.chunks[0]!.text).toBe(words(1));
  });

  it("a PDF whose pages are all blank is refused as having almost no readable text", async () => {
    const bytes = await makePdf(["", ""]);
    const llm = fakeLlm({ pdf_pages: { pages: [{ page: 1, text: "" }, { page: 2, text: "  " }] } });
    const result = await ingestMaterials([{ kind: "file", file: { name: "scan.pdf", mime: "application/pdf", bytes } }], fakeDeps(llm));
    expect(result).toMatchObject({ status: 422 });
    expect(result.error).toMatch(/scan\.pdf has almost no readable text/);
    expect(llm.requests.map((r) => r.schema_name)).toEqual(["pdf_pages"]);
  });

  it("units come back in material order with topic.unit set", async () => {
    const llm = fakeLlm({
      image_text: { text: "x", has_content: true },
      topic_map: (request) => {
        const ids = idsIn(llm.textOf(request));
        return {
          units: [
            { name: "  Unit B  ", topics: [{ name: "Late", weight: 1, chunk_ids: ids.slice(5) }] },
            { name: "Unit A", topics: [{ name: "Early", weight: 3, chunk_ids: ids.slice(0, 5) }] },
          ],
        };
      },
    });
    const result = await ingestMaterials([{ kind: "file", file: await loadDeck() }], fakeDeps(llm));
    expect(result.error).toBeNull();
    const set = MaterialSetSchema.parse(result.data);
    expect(set.topics.map((t) => [t.name, t.unit])).toEqual([
      ["Early", "Unit A"],
      ["Late", "Unit B"],
    ]);
    expect(set.topics.map((t) => t.weight)).toEqual([0.75, 0.25]);
    expect(llm.requests.find((r) => r.schema_name === "topic_map")!.max_tokens).toBe(32000);
  });

  it("a chunk the topic map leaves out joins its nearest neighbour's topic", async () => {
    const words = (n: number) => Array(30).fill(`term${n}`).join(" ");
    const bytes = await makePdf(["1", "2", "3", "4", "5"]);
    const llm = fakeLlm({
      pdf_pages: { pages: [1, 2, 3, 4, 5].map((page) => ({ page, text: words(page) })) },
      topic_map: (request) => {
        const ids = idsIn(llm.textOf(request));
        return {
          units: [
            { name: "One", topics: [{ name: "Alpha", weight: 1, chunk_ids: [ids[1]!] }] },
            { name: "Two", topics: [{ name: "Beta", weight: 1, chunk_ids: [ids[2]!] }, { name: "Gamma", weight: 1, chunk_ids: [ids[4]!] }] },
          ],
        };
      },
    });
    const result = await ingestMaterials([{ kind: "file", file: { name: "five.pdf", mime: "application/pdf", bytes } }], fakeDeps(llm));
    expect(result.error).toBeNull();
    const set = MaterialSetSchema.parse(result.data);
    const ids = set.chunks.map((c) => c.id);
    const topicOf = (name: string) => set.topics.find((t) => t.name === name)!.chunk_ids;
    // Chunk 1 (index 0) has no earlier neighbour, so it joins the next assigned chunk's topic; chunk 4 (index 3) joins the earlier one.
    expect(topicOf("Alpha")).toEqual(expect.arrayContaining([ids[0]!, ids[1]!]));
    expect(topicOf("Beta")).toEqual(expect.arrayContaining([ids[2]!, ids[3]!]));
    expect(topicOf("Gamma")).toEqual([ids[4]!]);
    const all = set.topics.flatMap((t) => t.chunk_ids);
    expect([...all].sort()).toEqual([...ids].sort());
    expect(new Set(all).size).toBe(all.length);
  });
});
