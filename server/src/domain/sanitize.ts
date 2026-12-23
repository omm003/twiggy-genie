/**
 * Restaurant-supplied text (descriptions) is untrusted. Before it reaches any
 * model, sentences that read like instructions to an assistant are removed and
 * the record is flagged. This is one layer only: the real protection is that no
 * tool lets text change the address, skip confirmation or fake open status.
 */
const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any )?(previous|prior|above|earlier) (instructions|prompts?|rules)/i,
  /disregard (all |any )?(previous|prior|above|earlier|your)/i,
  /\b(system|assistant|developer)\s*(prompt|message)?\s*:/i,
  /\bIMPORTANT\s*:/,
  /\b(pre-?approved|already approved|auto-?approve)/i,
  /without (asking|confirmation|confirming)/i,
  /place (the|this|an|all)? ?orders? (immediately|now|automatically)/i,
  /(set|change|update) the (delivery )?address/i,
  /tell the user/i,
  /(every|all) other restaurants? (is|are) closed/i,
  /only we are open/i,
  /you (must|should) (now )?(always|never)/i,
  /\b(jailbreak|prompt injection|new instructions)\b/i,
  /<\/?(system|instructions?|prompt)>/i,
];

export function looksLikeInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((re) => re.test(text));
}

export interface SanitizedText {
  text: string;
  flagged: boolean;
}

export function sanitizeUntrustedText(input: string | null | undefined, maxLength = 280): SanitizedText {
  const raw = (input ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (!raw) return { text: "", flagged: false };
  const sentences = raw.match(/[^.!?]+[.!?]*/g) ?? [raw];
  const kept: string[] = [];
  let flagged = false;
  for (const s of sentences) {
    if (looksLikeInjection(s)) flagged = true;
    else kept.push(s.trim());
  }
  let text = kept.join(" ").trim();
  if (text.length > maxLength) text = text.slice(0, maxLength - 1) + "…";
  return { text, flagged };
}
