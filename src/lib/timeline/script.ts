/**
 * Deterministic script tokenization. The script is the source of truth for
 * words and sentences; every downstream stage refers to these indices.
 */

export interface ScriptWord {
  index: number;
  raw: string;
  norm: string;
  sentence: number;
  paragraph: number;
}

export interface ScriptSentence {
  index: number;
  text: string;
  startWord: number;
  /** Exclusive. */
  endWord: number;
  paragraph: number;
  /** Deliberate pause requested with a [pause] / [pause 1.5s] marker before this sentence. */
  pauseBeforeMs: number;
}

export interface ScriptParagraph {
  index: number;
  text: string;
  startSentence: number;
  /** Inclusive. */
  endSentence: number;
}

export interface TokenizedScript {
  words: ScriptWord[];
  sentences: ScriptSentence[];
  paragraphs: ScriptParagraph[];
}

const ABBREVIATIONS = new Set(["mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "inc", "ltd", "co", "corp", "u.s", "e.g", "i.e", "no", "approx"]);

export function normalizeWord(w: string): string {
  return w
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}%$€£.]/gu, "")
    .replace(/\.(?!\d)/g, "");
}

const PAUSE_RE = /\[pause(?:\s+(\d+(?:\.\d+)?)\s*s)?\]/gi;
const PAUSE_TOKEN = /^\u23F8(\d+)$/;

function splitParagraphSentences(paragraph: string): { text: string; pauseBeforeMs: number }[] {
  const tokens = paragraph
    .replace(PAUSE_RE, (_, secs) => ` \u23F8${Math.round((secs ? Number(secs) : 0.8) * 1000)} `)
    .split(/\s+/)
    .filter(Boolean);
  const sentences: { text: string; pauseBeforeMs: number }[] = [];
  let current: string[] = [];
  let pendingPause = 0;
  const push = () => {
    if (!current.length) return;
    sentences.push({ text: current.join(" "), pauseBeforeMs: pendingPause });
    pendingPause = 0;
    current = [];
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const pause = t.match(PAUSE_TOKEN);
    if (pause) {
      push();
      pendingPause += Number(pause[1]);
      continue;
    }
    current.push(t);
    const bare = t.replace(/["”’)\]]+$/, "");
    const endsSentence = /[.!?…]$/.test(bare);
    const abbrev = ABBREVIATIONS.has(bare.replace(/\.$/, "").toLowerCase());
    const next = tokens[i + 1];
    const nextStartsUpper = next === undefined || /^["“‘(\[]?[\p{Lu}\p{N}]/u.test(next);
    if (endsSentence && !abbrev && (nextStartsUpper || PAUSE_TOKEN.test(next ?? ""))) push();
  }
  push();
  return sentences;
}

export function tokenizeScript(text: string): TokenizedScript {
  const words: ScriptWord[] = [];
  const sentences: ScriptSentence[] = [];
  const paragraphs: ScriptParagraph[] = [];

  const paras = text
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n+/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  paras.forEach((para) => {
    const pIndex = paragraphs.length;
    const startSentence = sentences.length;
    for (const { text: s, pauseBeforeMs } of splitParagraphSentences(para)) {
      const sIndex = sentences.length;
      const startWord = words.length;
      for (const raw of s.split(/\s+/).filter(Boolean)) {
        const norm = normalizeWord(raw);
        if (!norm) continue; // pure punctuation such as "—"
        words.push({ index: words.length, raw, norm, sentence: sIndex, paragraph: pIndex });
      }
      if (words.length === startWord) continue;
      sentences.push({ index: sIndex, text: s, startWord, endWord: words.length, paragraph: pIndex, pauseBeforeMs });
    }
    if (sentences.length > startSentence) {
      paragraphs.push({ index: pIndex, text: para, startSentence, endSentence: sentences.length - 1 });
    }
  });

  return { words, sentences, paragraphs };
}

export function countWords(text: string): number {
  return tokenizeScript(text).words.length;
}

/** Rough narration estimate for UI display only; real timing comes from audio. */
export function estimateNarrationSeconds(wordCount: number, wordsPerMinute = 150): number {
  return (wordCount / wordsPerMinute) * 60;
}

/** Renders the script with sentence numbers for LLM prompts. */
export function numberedSentences(script: TokenizedScript, from = 0, to = script.sentences.length - 1): string {
  const lines: string[] = [];
  let lastPara = -1;
  for (let i = from; i <= to && i < script.sentences.length; i++) {
    const s = script.sentences[i];
    if (s.paragraph !== lastPara && lastPara !== -1) lines.push("");
    lastPara = s.paragraph;
    lines.push(`[S${s.index}] ${s.text}`);
  }
  return lines.join("\n");
}

/**
 * Finds where `phrase` starts inside the word range [from, to) of the script.
 * Tolerates small differences in punctuation; returns undefined if not found.
 */
export function findPhrase(script: TokenizedScript, phrase: string, from: number, to: number): number | undefined {
  const target = phrase.split(/\s+/).map(normalizeWord).filter(Boolean);
  if (!target.length) return undefined;
  let best: { index: number; score: number } | undefined;
  for (let i = from; i < to; i++) {
    let matched = 0;
    for (let k = 0; k < target.length && i + k < to; k++) {
      if (script.words[i + k].norm === target[k]) matched++;
      else if (k === 0) break;
    }
    const score = matched / target.length;
    if (score === 1) return i;
    if (matched > 0 && (!best || score > best.score)) best = { index: i, score };
  }
  return best && best.score >= 0.6 ? best.index : undefined;
}
