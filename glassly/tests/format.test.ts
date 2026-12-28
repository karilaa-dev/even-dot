import {expect, test} from "bun:test"
import {cards} from "../src/background/cards"
import {formatMessage} from "../src/background/format"

test("Markdown keeps human labels, emphasis, headings, lists, quotes and paragraphs", () => {
  const message = formatMessage(7, "## Tonight\n1. **Bring** a *jacket*.\n2. See [**Star map**](https://example.test/map?q=private).\n\n> Look east.")
  expect(message.text).toBe("Tonight\n1. Bring a jacket.\n2. See Star map.\n\n› Look east.")
  expect(message.runs?.filter(r => r.style).map(r => r.style)).toEqual(["heading", "strong", "em", "link", "em"])
  expect(message.runs?.find(r => r.style === "link")?.href).toBe("https://example.test/map?q=private")
  expect(message.text).not.toContain("private")
})

test("HTML anchors, reference links, raw URLs, fenced code, and embedded image descriptions are readable", () => {
  const message = formatMessage(0, 'Read <a href="https://example.test/hidden"><b>Stars</b> &amp; sky</a>.' +
    "\n\n[Atlas][doc] or https://www.example.test/deep#path\n\n![Moon](https://image.test/private)\n\n[doc]: https://atlas.test/full")
  expect(message.text).toBe("Read Stars & sky.\n\nAtlas or example.test\n\nMoon")
  expect(message.runs?.filter(r => r.style === "link").map(r => r.text)).toEqual(["Stars & sky", "Atlas", "example.test"])
  expect(JSON.stringify(message)).not.toContain("image.test")
  const code = formatMessage(0, "~~~ts\nconst moon = true\n~~~")
  expect(code.runs?.[0].style).toBe("code")
})

test("unsafe schemes and credential-bearing links never get a phone action", () => {
  for (const url of ["javascript:alert(1)", "file:///secret", "https://a:password@example.test/private", "data:text/html,123", "/relative"]) {
    const message = formatMessage(0, "[Name](" + url + ")")
    expect(message.text).toBe("Name")
    expect(message.runs?.[0].href).toBeUndefined()
  }
})

test("both firmware profiles underline bare link labels", () => {
  const message = formatMessage(0, "See [the sky map](https://example.test/sky?target=private).")
  for (const rich of [true, false]) {
    const layout = cards({modelName: "Even Realities G2", display: {
      width: 576, height: 288, canPosition: true, shapes: ["rect"], maxTextElements: rich ? 120 : 6,
      animation: rich, depth: rich, maxImageElements: 4,
    }}, {kind: "replies", messages: [message]})
    const frame = layout.draw(0)
    expect(JSON.stringify(frame)).not.toContain("example.test")
    expect(layout.pages[0].text).toBe("See the sky map.")
    expect(layout.pages[0].sections[0].rows[0].accents[0].text).toBe("the sky map")
    expect(frame.find(el => el.id === "m0p0r0a0")).toMatchObject({type: rich ? "rect" : "image", box: {h: 2}})
  }
})
