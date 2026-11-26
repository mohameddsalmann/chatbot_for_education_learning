import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveWebSources } from "../src/server/ai/teaching";
import { searchWebAndImages } from "../src/server/ai/web-search";

describe("web search and open-license image filtering", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("collects Wikipedia summaries and openly licensed Wikimedia images while rejecting restricted licenses", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith("https://en.wikipedia.org/w/api.php")) {
        return Response.json({
          query: {
            pages: {
              "1": {
                index: 1,
                title: "Photosynthesis",
                fullurl: "https://en.wikipedia.org/wiki/Photosynthesis",
                extract: "Photosynthesis converts light energy into chemical energy in plants.",
                thumbnail: { source: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Leaf.jpg/640px-Leaf.jpg" },
              },
            },
          },
        });
      }
      if (url.startsWith("https://commons.wikimedia.org/w/api.php")) {
        return Response.json({
          query: {
            pages: {
              "10": {
                index: 1,
                title: "File:Photosynthesis_diagram.svg",
                imageinfo: [{
                  mime: "image/svg+xml",
                  thumburl: "https://upload.wikimedia.org/wikipedia/commons/thumb/1/11/Photosynthesis_diagram.svg/640px-Photosynthesis_diagram.svg.png",
                  descriptionurl: "https://commons.wikimedia.org/wiki/File:Photosynthesis_diagram.svg",
                  extmetadata: {
                    LicenseShortName: { value: "CC BY-SA 4.0" },
                    ImageDescription: { value: "<p>Overview of light-dependent and Calvin cycle stages.</p>" },
                  },
                }],
              },
              "11": {
                index: 2,
                title: "File:Restricted_chart.png",
                imageinfo: [{
                  mime: "image/png",
                  thumburl: "https://upload.wikimedia.org/wikipedia/commons/restricted.png",
                  descriptionurl: "https://commons.wikimedia.org/wiki/File:Restricted_chart.png",
                  extmetadata: {
                    LicenseShortName: { value: "CC BY-NC-ND 4.0" },
                    ImageDescription: { value: "Non-commercial only" },
                  },
                }],
              },
            },
          },
        });
      }
      return Response.json({});
    }));

    const results = await searchWebAndImages("Photosynthesis", "en");
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      label: "W1",
      title: "Photosynthesis",
      domain: "en.wikipedia.org",
      url: "https://en.wikipedia.org/wiki/Photosynthesis",
      imageUrl: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Leaf.jpg/640px-Leaf.jpg",
    });
    expect(results[1]).toMatchObject({
      label: "W2",
      title: "Photosynthesis diagram",
      domain: "commons.wikimedia.org",
      license: "CC BY-SA 4.0",
      snippet: "Overview of light-dependent and Calvin cycle stages.",
    });
    expect(results.some((entry) => entry.title.includes("Restricted"))).toBe(false);
  });

  it("resolves cited [W#] web sources without mixing them into PDF citations", () => {
    const web = [
      { id: "web-1", label: "W1", title: "Photosynthesis", url: "https://en.wikipedia.org/wiki/Photosynthesis", snippet: "Plants convert light.", domain: "en.wikipedia.org" },
      { id: "web-2", label: "W2", title: "Chloroplast", url: "https://en.wikipedia.org/wiki/Chloroplast", snippet: "Organelle in plant cells.", domain: "en.wikipedia.org" },
    ];
    expect(resolveWebSources("Plants use chlorophyll [W2].", web)).toEqual([web[1]]);
    expect(resolveWebSources("Summary without explicit tag.", web)).toEqual(web);
  });
});
