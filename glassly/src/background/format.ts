import {decodeHTML} from "entities/decode"
import {lexer, type MarkedToken, type Token} from "marked"
import type {DotMessage, Run} from "../shared/channels"

function webAddress(value: string): URL | undefined {
  try {
    const url = new URL(value)
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url
  } catch {
    // Relative and malformed targets have no action on a phone.
  }
}

function shortName(value: string): string {
  const url = webAddress(/^www\./i.test(value) ? "https://" + value : value)
  return url ? url.hostname.replace(/^www\./i, "") : "Link"
}

function hideAddresses(text: string) {
  return text.replace(/(?:https?:\/\/|www\.)[^\s<>"'\]]+/gi, shortName)
}

function label(tokens: Token[]): string {
  return tokens.map(t => "tokens" in t && t.tokens ? label(t.tokens) : "text" in t ? t.text : "").join("")
}

// Lex Markdown into a small set of text runs shared by both displays. Never
// insert HTML, load images or follow a URL while rendering a Dot message.
export function formatMessage(index: number, source: string): DotMessage {
  const runs: Run[] = []
  let breaks = 0

  function write(text: string, style?: Run["style"], href?: string) {
    if (!text) return
    if (breaks && runs.length) runs.push({text: "\n".repeat(breaks)})
    breaks = 0
    const last = runs.at(-1)
    if (last && last.style === style && !href && style !== "link") last.text += text
    else runs.push({text, style, href})
  }

  function link(label: string, target: string) {
    const href = decodeHTML(target).trim()
    const url = webAddress(href)
    const name = decodeHTML(label).replace(/<[^>]*>/g, "").trim()
    write(name && !/^(?:https?:\/\/|www\.)/i.test(name) ? hideAddresses(name) : shortName(href), "link", url?.href)
  }

  function visit(tokens: Token[], style?: Run["style"]) {
    for (const item of tokens) {
      const token = item as MarkedToken
      switch (token.type) {
        case "space": breaks = 2; break
        case "br": breaks = 1; break
        case "hr": breaks = 2; break
        case "paragraph":
        case "heading":
          visit(token.tokens, token.type === "heading" ? "heading" : style)
          breaks = Math.max(1, breaks)
          break
        case "strong":
        case "em":
        case "del": visit(token.tokens, token.type); break
        case "text":
          if (token.tokens) visit(token.tokens, style)
          else write(hideAddresses(decodeHTML(token.text)), style)
          break
        case "escape": write(token.text, style); break
        case "link": {
          // A formatted label can itself contain Markdown such as bold text.
          link(label(token.tokens), token.href)
          break
        }
        case "image": write(hideAddresses(decodeHTML(token.text)) || "Image", "em"); break
        case "code":
        case "codespan":
          write(hideAddresses(token.text), "code")
          if (token.type === "code") breaks = 1
          break
        case "blockquote":
          write("› ")
          visit(token.tokens, "em")
          break
        case "list":
          token.items.forEach((item, i) => {
            write(token.ordered ? (Number(token.start) + i) + ". " : "• ")
            visit(item.tokens, style)
            breaks = 1
          })
          break
        case "checkbox": write(token.checked ? "[x] " : "[ ] "); break
        case "table":
          for (const [row, cells] of [token.header, ...token.rows].entries()) {
            cells.forEach((cell, n) => {
              if (n) write("  ·  ")
              visit(cell.tokens, row ? style : "strong")
            })
            breaks = 1
          }
          break
        case "html":
          if (/^<br\b/i.test(token.text)) breaks = 1
          else if (token.block) write(hideAddresses(decodeHTML(token.text.replace(/<[^>]*>/g, ""))), style)
          break
      }
    }
  }

  try {
    // Turn simple HTML anchors into ordinary Markdown tokens. Keep the
    // destination in the background, keyed by message and run for taps.
    const anchor = /<a\b([^<>]*)>((?:[^<]|<\/?(?:strong|b|em|i|code|span)\b[^>]*>)*)<\/a\s*>/gi
    const markdown = source.trim().replace(anchor, (_, attrs: string, name: string) => {
      const target = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
      if (!target) return name
      const href = target[1] ?? target[2] ?? target[3]
      return "[" + name.replace(/<[^>]*>/g, "").replace(/[[\]\\]/g, "\\$&") + "](<" + href + ">)"
    })
    visit(lexer(markdown))
  } catch {
    // Unusual or overly nested markup must not turn a delivered message
    // into a failed chat request.
    return {index, text: hideAddresses(source.replace(/<[^>]*>/g, ""))}
  }
  const text = runs.map(r => r.text).join("").trim()
  if (!text) return {index, text: "Open ChatGPT to view this message."}
  return runs.some(r => r.style) ? {index, text, runs} : {index, text}
}
