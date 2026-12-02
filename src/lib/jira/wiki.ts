/**
 * Minimal Jira wiki markup -> Markdown converter.
 * Good enough for displaying ticket descriptions and feeding them to the agent.
 */
export function jiraWikiToMarkdown(input: string | null | undefined): string {
  if (!input) return "";
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let inCode = false;
  let inQuote = false;
  let tableHeaderDone = false;

  for (let raw of lines) {
    // Code / noformat blocks
    const codeOpen = raw.match(/^\s*\{(code|noformat)(?::([^}]*))?\}(.*)$/);
    if (!inCode && codeOpen) {
      const lang = (codeOpen[2] ?? "").split("|")[0].replace(/^language=/, "").trim();
      out.push("```" + (lang && !lang.includes("=") ? lang : ""));
      inCode = true;
      const rest = codeOpen[3];
      if (rest) {
        const close = rest.match(/^(.*)\{(code|noformat)\}\s*$/);
        if (close) {
          if (close[1]) out.push(close[1]);
          out.push("```");
          inCode = false;
        } else out.push(rest);
      }
      continue;
    }
    if (inCode) {
      const close = raw.match(/^(.*)\{(code|noformat)\}\s*$/);
      if (close) {
        if (close[1]) out.push(close[1]);
        out.push("```");
        inCode = false;
      } else out.push(raw);
      continue;
    }

    if (/^\s*\{quote\}\s*$/.test(raw)) {
      inQuote = !inQuote;
      continue;
    }
    raw = raw.replace(/\{quote\}/g, "");

    let line = raw;

    // Headings
    const h = line.match(/^\s*h([1-6])\.\s+(.*)$/);
    if (h) {
      line = `${"#".repeat(Number(h[1]))} ${h[2]}`;
    }

    // Tables
    const isHeaderRow = /^\s*\|\|/.test(line);
    const isRow = /^\s*\|/.test(line);
    if (isHeaderRow) {
      const cells = line.trim().replace(/^\|\|/, "").replace(/\|\|$/, "").split("||");
      out.push(`| ${cells.map((c) => inline(c.trim())).join(" | ")} |`);
      out.push(`| ${cells.map(() => "---").join(" | ")} |`);
      tableHeaderDone = true;
      continue;
    } else if (isRow) {
      const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|");
      if (!tableHeaderDone) {
        out.push(`| ${cells.map(() => " ").join(" | ")} |`);
        out.push(`| ${cells.map(() => "---").join(" | ")} |`);
        tableHeaderDone = true;
      }
      out.push(`| ${cells.map((c) => inline(c.trim())).join(" | ")} |`);
      continue;
    } else {
      tableHeaderDone = false;
    }

    // Lists: "* ", "** ", "# ", "## ", "*# " ...
    const list = h ? null : line.match(/^\s*([*#-]+)\s+(.*)$/);
    if (list && !/^-{4,}$/.test(line.trim())) {
      const marks = list[1];
      const depth = marks.length - 1;
      const ordered = marks.endsWith("#");
      line = `${"  ".repeat(depth)}${ordered ? "1." : "-"} ${inline(list[2])}`;
    } else if (/^-{4,}\s*$/.test(line.trim())) {
      line = "---";
    } else if (!h) {
      line = inline(line);
    } else {
      line = line.replace(/^(#+ )(.*)$/, (_m, p, t) => p + inline(t));
    }

    out.push(inQuote ? `> ${line}` : line);
  }
  if (inCode) out.push("```");
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function inline(text: string): string {
  return (
    text
      // monospace
      .replace(/\{\{([^}]+)\}\}/g, "`$1`")
      // color / panel macros
      .replace(/\{color(?::[^}]*)?\}/g, "")
      .replace(/\{panel(?::[^}]*)?\}/g, "")
      // char-style force macros ({*}, {_}, {+}, {-}, {^}, {~}) – strip for clean display
      .replace(/\{[*_+^~-]\}/g, "")
      // links [text|url] and [url]
      .replace(/\[([^\]|]+)\|([^\]]+)\]/g, "[$1]($2)")
      .replace(/\[(https?:\/\/[^\]]+)\]/g, "<$1>")
      // user mentions [~accountid:xxx]
      .replace(/\[~(?:accountid:)?([^\]]+)\]/g, "@$1")
      // images !file.png! / !file.png|thumbnail!
      .replace(/!([^!\s|]+\.(?:png|jpe?g|gif|svg|webp))(\|[^!]*)?!/gi, "_(image: $1)_")
      // bold *text*
      .replace(/(^|[\s(>])\*(\S(?:[^*]*\S)?)\*(?=$|[\s.,:;!?)<])/g, "$1**$2**")
      // italic _text_
      .replace(/(^|[\s(>])_(\S(?:[^_]*\S)?)_(?=$|[\s.,:;!?)<])/g, "$1*$2*")
      // strikethrough -text-
      .replace(/(^|\s)-(\S(?:[^-]*\S)?)-(?=$|\s)/g, "$1~~$2~~")
  );
}

/** Very small Atlassian Document Format -> plain text fallback (for custom fields that return ADF). */
export function adfToText(node: unknown): string {
  if (!node || typeof node !== "object") return typeof node === "string" ? node : "";
  const n = node as { type?: string; text?: string; content?: unknown[] };
  if (n.type === "text") return n.text ?? "";
  const inner = (n.content ?? []).map(adfToText).join(n.type === "bulletList" || n.type === "orderedList" ? "\n" : "");
  switch (n.type) {
    case "paragraph":
    case "heading":
      return inner + "\n";
    case "listItem":
      return "- " + inner.trim();
    case "hardBreak":
      return "\n";
    default:
      return inner;
  }
}
