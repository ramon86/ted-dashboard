import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./Markdown";

describe("Markdown", () => {
  it("renders headings, emphasis, lists and tables", () => {
    const html = renderToStaticMarkup(<Markdown text={"## Sprint\n\n**Done**\n\n- First\n- Second\n\n| Item | Status |\n| --- | --- |\n| Work | Done |"} />);
    expect(html).toContain("<h2>Sprint</h2>");
    expect(html).toContain("<strong>Done</strong>");
    expect(html).toContain("<li>First</li>");
    expect(html).toContain("<table>");
  });

  it("does not execute raw HTML or fetch embedded images and rejects unsafe links", () => {
    const html = renderToStaticMarkup(<Markdown text={'<script>alert(1)</script>\n\n![private](https://example.com/image.png)\n\n[bad](javascript:alert(1))'} />);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("example.com");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("private");
  });
});
