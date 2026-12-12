// Discovery vocabulary is data, not policy. A match never authorizes execution.
const KIND_ORDER = ["tool", "skill", "command", "workflow", "pack", "policy", "topic", "profile", "guide", "automation", "hook"];
const META = Symbol("guide discovery");

function normalized(value) {
  return String(value ?? "").toLocaleLowerCase("en-US").replace(/[\u2018\u2019\u201c\u201d"']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function words(value) { return normalized(value).split(" ").filter(Boolean); }
function object(value) { return value && typeof value === "object" && !Array.isArray(value); }
function keys(value, allowed) { return Object.keys(value).every(key => allowed.includes(key)); }
function strings(value) { return Array.isArray(value) && value.length > 0 && value.every(item => typeof item === "string" && normalized(item)); }

/** Fail on stale targets, misspelled fields and ambiguous vocabulary additions. */
export function validateDiscovery(data, rows) {
  if (!object(data) || !keys(data, ["version", "stopWords", "aliases", "kindTerms", "entries"]) || data.version !== 1
      || !strings(data.stopWords) || !object(data.aliases) || !object(data.kindTerms) || !Array.isArray(data.entries)) {
    throw new Error("Invalid guide discovery manifest");
  }
  if (data.stopWords.some(word => normalized(word) !== word || words(word).length !== 1)
      || new Set(data.stopWords).size !== data.stopWords.length) throw new Error("Invalid discovery stop words");
  const aliases = new Set();
  const canonical = new Set(Object.keys(data.aliases));
  for (const [term, forms] of Object.entries(data.aliases)) {
    if (normalized(term) !== term || words(term).length !== 1 || data.stopWords.includes(term) || !strings(forms)) throw new Error(`Invalid discovery alias: ${term}`);
    for (const form of forms) {
      const alias = normalized(form);
      if (alias !== form || aliases.has(alias) || canonical.has(alias) || data.stopWords.includes(alias)) {
        throw new Error(`Ambiguous discovery alias: ${form}`);
      }
      aliases.add(alias);
    }
  }
  const targets = new Set(rows.map(row => `${row.kind}:${row.id}`));
  for (const [kind, terms] of Object.entries(data.kindTerms)) {
    if (!KIND_ORDER.includes(kind) || !strings(terms)) throw new Error(`Invalid discovery kind vocabulary: ${kind}`);
  }
  const seen = new Set();
  for (const entry of data.entries) {
    if (!object(entry)) throw new Error("Invalid discovery entry");
    const target = `${entry.kind}:${entry.id}`;
    if (!object(entry) || !keys(entry, ["kind", "id", "terms", "prefer", "avoid"])
        || !targets.has(target) || seen.has(target) || !strings(entry.terms)
        || (entry.prefer !== undefined && !strings(entry.prefer)) || (entry.avoid !== undefined && !strings(entry.avoid))) {
      throw new Error(`Invalid discovery target: ${target}`);
    }
    seen.add(target);
  }
  for (const row of rows.filter(row => ["tool", "topic"].includes(row.kind))) {
    if (!seen.has(`${row.kind}:${row.id}`)) throw new Error(`Missing discovery vocabulary: ${row.kind}:${row.id}`);
  }
}

export function attachDiscovery(rows, data) {
  validateDiscovery(data, rows);
  // Index by the first word so adding vocabulary does not multiply the cost
  // of parsing every unrelated word in every indexed document.
  const aliases = new Map();
  for (const [term, forms] of Object.entries(data.aliases)) {
    for (const form of forms) {
      const parts = words(form);
      if (!aliases.has(parts[0])) aliases.set(parts[0], []);
      aliases.get(parts[0]).push([parts, term]);
    }
  }
  for (const bucket of aliases.values()) bucket.sort(([a], [b]) => b.length - a.length);
  function tokenize(value) {
    const input = words(value), result = [];
    for (let i = 0; i < input.length;) {
      const match = aliases.get(input[i])?.find(([form]) => form.every((word, index) => input[i + index] === word));
      if (match) { result.push(match[1]); i += match[0].length; }
      else result.push(input[i++]);
    }
    return result;
  }
  const entries = new Map(data.entries.map(entry => [`${entry.kind}:${entry.id}`, entry]));
  const stopWords = new Set(data.stopWords);
  for (const row of rows) {
    const entry = entries.get(`${row.targetKind || row.kind}:${row.id}`) || {};
    if (entry.id && !row.edit?.includes("manifest/discovery.json")) row.edit = [...(row.edit || []), "manifest/discovery.json"];
    Object.defineProperty(row, META, { value: { tokenize, stopWords, entry,
      primary: new Set(tokenize(`${row.id} ${row.invocation || ""} ${row.description} ${row.binary || ""}`)),
      vocabulary: new Set(tokenize([...(entry.terms || []), ...(data.kindTerms[row.kind] || [])].join(" "))),
      body: new Set(tokenize(`${row.searchText || ""} ${(row.packs || []).join(" ")} ${row.source} ${row.kind}`)),
    }, configurable: true });
  }
  return rows;
}

/** Rank whole tokens, then declared intent, before incidental source mentions. */
export function searchIndex(rows, query) {
  const needle = normalized(query);
  if (!needle) return String(query ?? "").trim() ? [] : [...rows];
  const ranked = [];
  const queries = new Map();
  for (const row of rows) {
    const metadata = row[META];
    const { tokenize = words, stopWords = new Set(), entry = {} } = metadata || {};
    if (!queries.has(tokenize)) {
      queries.set(tokenize, [...new Set(tokenize(query).filter(token => !stopWords.has(token)))]);
    }
    const tokens = queries.get(tokenize);
    const id = normalized(row.id), invocation = normalized(row.invocation);
    const exact = id === needle || (invocation && invocation === needle);
    if (!tokens.length && !exact) continue;
    const primary = metadata?.primary || new Set(tokenize(`${row.id} ${row.invocation || ""} ${row.description} ${row.binary || ""}`));
    const vocabulary = metadata?.vocabulary || new Set();
    const body = metadata?.body || new Set(tokenize(`${row.searchText || ""} ${(row.packs || []).join(" ")} ${row.source} ${row.kind}`));
    const covered = tokens.filter(token => primary.has(token) || vocabulary.has(token)).length;
    const anchors = (entry.prefer || []).filter(phrase => tokenize(phrase).every(token => tokens.includes(token))).length;
    const complete = tokens.every(token => primary.has(token) || vocabulary.has(token) || body.has(token));
    // Natural questions contain contextual words absent from a short catalogue.
    // Relax matching only around a declared anchor with majority primary/intent
    // coverage; an incidental mention in a source cannot enable this fallback.
    if (!exact && !complete && !(anchors && covered / tokens.length >= 0.5)) continue;
    const primaryHits = tokens.filter(token => primary.has(token)).length;
    const intentHits = tokens.filter(token => vocabulary.has(token)).length;
    let score = exact ? 100000 : 0;
    score += 2000 * covered / Math.max(tokens.length, 1);
    score += primaryHits * 80 + intentHits * 100;
    score += anchors * 400;
    for (const phrase of entry.avoid || []) {
      if (tokenize(phrase).every(token => tokens.includes(token))) score -= 1200;
    }
    if (/^[\s`]*[$/]/.test(String(query)) && row.kind === "command" && invocation === needle) score += 1500;
    ranked.push({ row, score });
  }
  return ranked.sort((a, b) => b.score - a.score || KIND_ORDER.indexOf(a.row.kind) - KIND_ORDER.indexOf(b.row.kind)
    || a.row.id.localeCompare(b.row.id)).map(({ row }) => row);
}
