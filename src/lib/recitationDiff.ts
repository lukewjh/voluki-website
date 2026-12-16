type Change = "missing" | "extra" | "changed";
type Word = { value: string; start: number; end: number; part: number; change?: Change };
export type Fragment = { text: string; change?: Change };

const forms = new Map(Object.entries({
  "i'm": "i am", "it's": "it is", "that's": "that is", "there's": "there is", "he's": "he is", "she's": "she is",
  "won't": "will not", "can't": "can not", cannot: "can not", "let's": "let us",
  favourite: "favorite", colour: "color", centre: "center", travelling: "traveling", realised: "realized",
  practise: "practice", neighbourhood: "neighborhood", programme: "program", behaviour: "behavior"
}));
const small = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const tens = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");

function normalize(raw: string) {
  const word = raw.toLowerCase().replaceAll("’", "'");
  if (/^\d{1,2}$/.test(word)) {
    const n = Number(word);
    return small[n] ?? tens[Math.floor(n / 10)] + (n % 10 ? " " + small[n % 10] : "");
  }
  return forms.get(word) ?? word.replace(/n't$/, " not").replace(/'ve$/, " have").replace(/'re$/, " are").replace(/'ll$/, " will");
}

function words(text: string, part = 0) {
  const list: Word[] = [];
  for (const match of text.matchAll(/[a-z0-9]+(?:['’][a-z]+)*/gi)) {
    for (const value of normalize(match[0]).split(" ")) {
      list.push({ value, start: match.index!, end: match.index! + match[0].length, part });
    }
  }
  return list;
}

export function recitationParts(text: string) {
  const paragraphs = text.trim().split(/\n\s*\n/).filter(Boolean);
  if (paragraphs.length > 1) return paragraphs;
  // Short Part 1 answers are often a single paragraph.
  return text.trim().split(/(?<=[.!?])\s+(?=[A-Z"“])/).filter(Boolean);
}

function fragments(text: string, tokens: Word[]): Fragment[] {
  const output: Fragment[] = [];
  let offset = 0;
  for (const token of tokens) {
    if (!token.change || token.start < offset) continue;
    if (token.start > offset) output.push({ text: text.slice(offset, token.start) });
    output.push({ text: text.slice(token.start, token.end), change: token.change });
    offset = token.end;
  }
  if (offset < text.length) output.push({ text: text.slice(offset) });
  return output;
}

export function compareRecitation(parts: string[], text: string) {
  const segments = parts.map(words);
  const a = segments.flat();
  const b = words(text);
  const m = a.length, n = b.length;
  if (!m || !n) throw new Error("没有可对比的英文，请重新录音或输入英文。");
  if (m > 2048 || n > 2048) throw new Error("内容过长，请分段练习。");

  // Word-level edit distance. Backtrack once to mark both sides of the same alignment.
  const cost = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = 0; i <= m; i++) cost[i][0] = i;
  for (let j = 0; j <= n; j++) cost[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      cost[i][j] = a[i - 1].value === b[j - 1].value ? cost[i - 1][j - 1]
        : 1 + Math.min(cost[i - 1][j - 1], cost[i - 1][j], cost[i][j - 1]);
    }
  }
  const counts = { missing: 0, changed: 0, extra: 0 };
  const errors = parts.map(() => 0);
  let i = m, j = n;
  while (i || j) {
    if (i && j && a[i - 1].value === b[j - 1].value) {
      i--; j--;
      continue;
    }
    errors[a[Math.max(0, i - 1)].part]++;
    if (i && j && cost[i][j] === 1 + cost[i - 1][j - 1]) {
      a[--i].change = b[--j].change = "changed";
      counts.changed++;
    } else if (i && cost[i][j] === 1 + cost[i - 1][j]) {
      a[--i].change = "missing";
      counts.missing++;
    } else {
      b[--j].change = "extra";
      counts.extra++;
    }
  }
  const rates = segments.map((segment, k) => Math.max(0, 1 - errors[k] / Math.max(1, segment.length)));
  return {
    counts, rates, weakest: rates.indexOf(Math.min(...rates)),
    // Reserve 100% for an exact match, even on answers over 200 words.
    score: cost[m][n] === 0 ? 100 : Math.min(99, Math.round(Math.max(0, 1 - cost[m][n] / m) * 100)),
    reference: parts.map((part, k) => fragments(part, segments[k])),
    spoken: fragments(text, b)
  };
}
