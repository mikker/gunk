import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paxRecord, parsePax, readTar, TarWriter } from "./tar";

async function build(fn: (t: TarWriter) => Promise<void>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const t = new TarWriter((c) => void chunks.push(c.slice()), 1_700_000_000);
  await fn(t);
  await t.finish();
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

async function entries(bytes: Uint8Array): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for await (const e of readTar(new Blob([bytes]))) out[e.path] = await e.data.text();
  return out;
}

test("round-trips files, including empty ones and block-sized ones", async () => {
  const big = "x".repeat(512);
  const bytes = await build(async (t) => {
    await t.addFile("meta.json", '{"a":1}');
    await t.addFile("body.md", "");
    await t.addFile("files/a/b.txt", big);
    await t.addStream("files/s.bin", 3, new Blob([new Uint8Array([1, 2, 3])]).stream());
  });
  expect(bytes.byteLength % 512).toBe(0);
  const e = await entries(bytes);
  expect(Object.keys(e)).toEqual(["meta.json", "body.md", "files/a/b.txt", "files/s.bin"]);
  expect(e["meta.json"]).toBe('{"a":1}');
  expect(e["body.md"]).toBe("");
  expect(e["files/a/b.txt"]).toBe(big);
  expect(e["files/s.bin"]).toBe("\x01\x02\x03");
});

test("long paths: ustar prefix split, and PAX for one long segment; unicode", async () => {
  const split = `files/${"d".repeat(90)}/${"f".repeat(90)}.txt`;
  const pax = `files/${"y".repeat(300)}.txt`;
  const uni = "files/æøå/日本.md";
  const bytes = await build(async (t) => {
    await t.addFile(split, "split");
    await t.addFile(pax, "pax");
    await t.addFile(uni, "uni");
  });
  const e = await entries(bytes);
  expect(e[split]).toBe("split");
  expect(e[pax]).toBe("pax");
  expect(e[uni]).toBe("uni");
});

test("is readable by the system tar", async () => {
  const dir = await mkdtemp(join(tmpdir(), "toilet-tar-"));
  try {
    const long = `files/${"z".repeat(200)}.txt`;
    const bytes = await build(async (t) => {
      await t.addFile("body.md", "# hi\n");
      await t.addFile(long, "long");
    });
    await Bun.write(join(dir, "x.tar"), bytes);
    const list = await Bun.$`tar -tf ${join(dir, "x.tar")}`.text();
    expect(list.trim().split("\n")).toEqual(["body.md", long]);
    // And the other way round: a tar made by the system tool.
    await Bun.$`mkdir -p ${dir}/src/files && printf 'hello' > ${dir}/src/files/a.txt && printf '# b' > ${dir}/src/body.md`;
    await Bun.$`tar -cf ${dir}/y.tar -C ${dir}/src body.md files`;
    const e: Record<string, string> = {};
    for await (const x of readTar(Bun.file(join(dir, "y.tar")))) e[x.path] = await x.data.text();
    expect(e).toEqual({ "body.md": "# b", "files/a.txt": "hello" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("addStream checks the length", async () => {
  const t = new TarWriter(() => {});
  await expect(t.addStream("a", 5, new Blob(["abc"]).stream())).rejects.toThrow("got 3 bytes");
});

test("corrupt and truncated archives", async () => {
  const bytes = await build((t) => t.addFile("a.txt", "hello world"));
  const bad = bytes.slice();
  bad[0] = 0x41; // changes the name without fixing the checksum
  await expect(entries(bad)).rejects.toThrow("corrupt");
  await expect(entries(bytes.slice(0, 520))).rejects.toThrow("truncated");
});

test("pax records count their own length", () => {
  for (const v of ["a", "x".repeat(5), "y".repeat(93), "z".repeat(994), "é"]) {
    const rec = new TextDecoder().decode(paxRecord("path", v));
    expect(Number(rec.split(" ")[0])).toBe(new TextEncoder().encode(rec).byteLength);
    expect(parsePax(rec).path).toBe(v);
  }
});

test("export writes a null data root as null, and import reads it back", async () => {
  const { dataJson, readArchive } = await import("./commands/transfer");
  const { TarWriter } = await import("./tar");
  expect(dataJson(null)).toBe("null\n");
  expect(dataJson(undefined)).toBe("{}\n");
  expect(dataJson({ a: 1 })).toBe('{\n  "a": 1\n}\n');
  const chunks: Uint8Array[] = [];
  const w = new TarWriter(async (c) => void chunks.push(c.slice()));
  await w.addFile("data.json", dataJson(null));
  await w.finish();
  expect((await readArchive(new Blob(chunks))).data).toBeNull();
});
