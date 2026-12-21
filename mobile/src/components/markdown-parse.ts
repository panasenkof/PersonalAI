/** A small Markdown subset for model answers: models write **bold**, lists and
 * headings, and showing the raw asterisks makes answers hard to read. */
export type Span = { text: string; bold?: boolean; italic?: boolean; code?: boolean; url?: string;
  citation?: { index:number;startChar:number;endChar:number } };
export type Block =
  | { kind: "heading"; level: number; spans: Span[] }
  | { kind: "bullet"; depth: number; spans: Span[] }
  | { kind: "numbered"; depth: number; number: string; spans: Span[] }
  | { kind: "quote"; spans: Span[] }
  | { kind: "code"; text: string }
  | { kind: "rule" }
  | { kind: "paragraph"; spans: Span[] }
  | { kind: "blank" };

const INLINE = /(\*\*|__)(.+?)\1|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)|(?<![\w*])\*(?!\s)([^*\n]+?)\*(?![\w*])|\[\[S([0-9]{1,4}):([0-9]{1,9})-([0-9]{1,9})\]\]/g;

export function parseInline(text: string, base: Omit<Span, "text"> = {}, citationsEnabled = false): Span[] {
  const spans: Span[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > last) spans.push({ ...base, text: text.slice(last, m.index) });
    if (m[2] !== undefined) spans.push(...parseInline(m[2], { ...base, bold: true }, citationsEnabled));
    else if (m[3] !== undefined) spans.push({ ...base, text: m[3], code: true });
    else if (m[4] !== undefined) spans.push({ ...base, text: m[4], url: m[5] });
    else if (m[6] !== undefined) spans.push(...parseInline(m[6], { ...base, italic: true }, citationsEnabled));
    else if (m[7] !== undefined) spans.push({ ...base, text:m[0],
      ...(citationsEnabled ? {citation:{index:Number(m[7]),
        startChar:Number(m[8]),endChar:Number(m[9])}} : {}),
    });
    last = m.index! + m[0].length;
  }
  if (last < text.length) spans.push({ ...base, text: text.slice(last) });
  return spans.filter(s => s.text);
}

export function parseMarkdown(source: string, citationsEnabled = false): Block[] {
  const blocks: Block[] = [];
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s*```/.exec(line);
    if (fence) {
      const body: string[] = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i]);
      blocks.push({ kind: "code", text: body.join("\n") });
      continue;
    }
    if (!line.trim()) { if (blocks.length && blocks[blocks.length - 1].kind !== "blank") blocks.push({ kind: "blank" }); continue; }
    let m: RegExpExecArray | null;
    if ((m = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) blocks.push({ kind: "heading", level: m[1].length, spans: parseInline(m[2], {}, citationsEnabled) });
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) blocks.push({ kind: "rule" });
    else if ((m = /^(\s*)[-*+•]\s+(.*)$/.exec(line))) blocks.push({ kind: "bullet", depth: Math.min(3, Math.floor(m[1].length / 2)), spans: parseInline(m[2], {}, citationsEnabled) });
    else if ((m = /^(\s*)(\d{1,3})[.)]\s+(.*)$/.exec(line))) blocks.push({ kind: "numbered", depth: Math.min(3, Math.floor(m[1].length / 2)), number: m[2], spans: parseInline(m[3], {}, citationsEnabled) });
    else if ((m = /^\s*>\s?(.*)$/.exec(line))) blocks.push({ kind: "quote", spans: parseInline(m[1], {}, citationsEnabled) });
    else blocks.push({ kind: "paragraph", spans: parseInline(line, {}, citationsEnabled) });
  }
  while (blocks.length && blocks[blocks.length - 1].kind === "blank") blocks.pop();
  return blocks;
}

/** Plain answers keep the original single-text rendering. */
export const hasMarkdown = (text: string, citationsEnabled = false) => (citationsEnabled &&
  /\[\[S[0-9]{1,4}:[0-9]{1,9}-[0-9]{1,9}\]\]/.test(text)) || /(\*\*|__|`|\[[^\]\n]+\]\(https?:|^\s*(#{1,6}\s|[-*+•]\s|\d{1,3}[.)]\s|>|```)|(?<![\w*])\*(?!\s)[^*\n]+?\*(?![\w*]))/m.test(text);

/** Shared table boundaries for display, checking and follow-up. Leave
 * ragged, oversized and fenced tables as text. */
export function tableParts(source:string) {
  return splitTables(source).map(part=>typeof part==="string" ? part : part.rows);
}
export function splitTables(source:string) {
  const parts:(string|{rows:string[][];lines:string[]})[]=[];
  const lines=source.replace(/\r\n?/g,"\n").split("\n");
  const cells=(s:string)=>s.trim().replace(/^\|/,"").replace(/(?<!\\)\|$/,"")
    .split(/(?<!\\)\|/).map(v=>v.trim().replace(/\\\|/g,"|"));
  let from=0,fenced=false;
  for(let i=0;i+2<lines.length;i++){
    if(/^\s*\x60{3}/.test(lines[i])){fenced=!fenced;continue;}
    if(fenced || !lines[i].includes("|") || !/^[ |:\t-]+$/.test(lines[i+1]))continue;
    const header=cells(lines[i]),rule=cells(lines[i+1]);
    if(header.length<2 || header.length>12 || header.length!==rule.length ||
       !rule.every(v=>/^:?-{3,}:?$/.test(v)))continue;
    let end=i+2;
    while(end<lines.length && lines[end].includes("|") && !/^\s*\x60{3}/.test(lines[end]))end++;
    if(end===i+2 || (end-i-1)*header.length>360)continue;
    const rows=[header,...lines.slice(i+2,end).map(cells)];
    if(rows.some(row=>row.length!==header.length))continue;
    if(i>from)parts.push(lines.slice(from,i).join("\n"));
    parts.push({rows,lines:lines.slice(i,end)});
    from=end;
    i=end-1;
  }
  if(parts.length && from<lines.length)parts.push(lines.slice(from).join("\n"));
  return parts;
}
