import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { loadEmbeddedImages, toDataUri } from "./embed";
import { SIGNATURE_IMAGES, renderSignatureHtml, type SignatureFields } from "./render";

const publicFile = (file: string) => readFileSync(join(process.cwd(), "public/signature", file));

// Serves the real files from public/signature/, like the deployed app does.
const servePublic = vi.fn(async (url: string | URL | Request) => {
  const file = String(url).split("/signature/")[1];
  try {
    return new Response(publicFile(file));
  } catch {
    return new Response("Not found", { status: 404 });
  }
}) as unknown as typeof fetch;

describe("toDataUri", () => {
  it("base64-encodes the bytes", () => {
    expect(toDataUri(new Uint8Array([104, 105]), "image/png")).toBe("data:image/png;base64,aGk=");
  });

  it("round-trips a real logo, including files larger than one chunk", () => {
    const bytes = publicFile("datagami-logo.png");
    const uri = toDataUri(new Uint8Array(bytes), "image/png");
    expect(Buffer.from(uri.split(",")[1], "base64").equals(bytes)).toBe(true);
  });
});

describe("loadEmbeddedImages", () => {
  it("returns every signature image as a PNG data URI", async () => {
    const images = await loadEmbeddedImages("https://trackie.example/", servePublic);
    expect(Object.keys(images).sort()).toEqual([...SIGNATURE_IMAGES].sort());
    for (const file of SIGNATURE_IMAGES) {
      expect(images[file]).toBe(`data:image/png;base64,${publicFile(file).toString("base64")}`);
    }
    expect(servePublic).toHaveBeenCalledWith("https://trackie.example/signature/datagami-logo.png");
  });

  it("rejects a missing image rather than embedding an error page", async () => {
    const fetchImpl = (async () => new Response("<html>Sign in</html>", { status: 404 })) as unknown as typeof fetch;
    await expect(loadEmbeddedImages("https://t.example", fetchImpl)).rejects.toThrow(/Could not load/);
  });

  it("rejects a response that is not a PNG", async () => {
    const fetchImpl = (async () => new Response("<html>Sign in</html>")) as unknown as typeof fetch;
    await expect(loadEmbeddedImages("https://t.example", fetchImpl)).rejects.toThrow(/not a PNG/);
  });

  it("rejects an oversized file", async () => {
    const big = new Uint8Array(200_000);
    big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const fetchImpl = (async () => new Response(big)) as unknown as typeof fetch;
    await expect(loadEmbeddedImages("https://t.example", fetchImpl)).rejects.toThrow(/too large/);
  });
});

describe("embedded signature HTML", () => {
  const all: SignatureFields = {
    layout: "card",
    font: "sans",
    signOff: "",
    name: "Kunal Sharma",
    title: "CTO",
    company: "Datagami",
    extraLine: "",
    email: "k@datagami.in",
    phone: "",
    address: "",
    accentColor: "#F0B93A",
    badge: "ibm-ice",
    showEmail: true,
    showWebsite: true,
    showAddress: false,
    showEdudron: true,
  };

  it("links no hosted image once the images are embedded", async () => {
    const images = await loadEmbeddedImages("https://trackie.example", servePublic);
    for (const layout of ["card", "plain"]) {
      const html = renderSignatureHtml({ ...all, layout }, (file) => images[file]);
      const srcs = [...html.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]);
      expect(srcs.length).toBeGreaterThan(0);
      for (const src of srcs) expect(src).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
      expect(html).not.toContain("trackie.example");
    }
  });
});
