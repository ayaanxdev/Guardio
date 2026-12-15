import type { ReactNode } from "react";

const METRIC_OR_CITATION_RE =
  /(\[Record #\d+\]|\bRecord #\d+\b|\b\d{2,3}\/\d{2,3}(?!\/\d)(?:\s*mmHg)?\b)/g;

function highlightMetricsAndCitations(
  text: string,
  keyPrefix: string
): ReactNode {
  const tokens = text.split(METRIC_OR_CITATION_RE);
  if (tokens.length === 1) return text;

  return tokens.map((token, idx) => {
    if (!token) return null;
    if (token.startsWith("[Record #") || token.startsWith("Record #")) {
      return (
        <span
          key={`${keyPrefix}-rec-${idx}`}
          className="mx-0.5 inline-flex items-center rounded-md border border-[#C5DDD1] bg-[#EBF3EF] px-1.5 py-0.5 font-mono text-[0.82em] font-semibold tabular-nums text-[#1B4D3E]"
        >
          {token}
        </span>
      );
    }
    if (/^\d{2,3}\/\d{2,3}/.test(token)) {
      return (
        <span
          key={`${keyPrefix}-bp-${idx}`}
          className="font-mono font-semibold tabular-nums tracking-tight"
        >
          {token}
        </span>
      );
    }
    return token;
  });
}

/** Render inline **bold** markdown cleanly as <strong> elements without stray markdown symbols. */
export function renderFormattedText(text: string): ReactNode {
  const lines = text.split(/\r?\n/);
  return lines.map((rawLine, lineIdx) => {
    const cleanLine = rawLine
      .replace(/^\s*#{1,6}\s*/, "")
      .replace(/^\s*[-*]\s+/, "• ")
      .replace(/\*{3}([^*]+)\*{3}/g, "**$1**");
    const parts = cleanLine.split(/(\*\*[^*]+\*\*)/g);
    return (
      <span key={`fmt-line-${lineIdx}`}>
        {lineIdx > 0 && <br />}
        {parts.map((part, partIdx) => {
          if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
            const inner = part.slice(2, -2).replace(/[*#]/g, "");
            return (
              <strong
                key={`fmt-part-${lineIdx}-${partIdx}`}
                className="font-bold"
              >
                {highlightMetricsAndCitations(
                  inner,
                  `fmt-${lineIdx}-${partIdx}`
                )}
              </strong>
            );
          }
          const cleaned = part
            .replace(/\*([^*\n]+)\*/g, "$1")
            .replace(/\*\*/g, "")
            .replace(/(^|\s)#+\s*/g, "$1");
          return (
            <span key={`fmt-plain-${lineIdx}-${partIdx}`}>
              {highlightMetricsAndCitations(
                cleaned,
                `fmt-p-${lineIdx}-${partIdx}`
              )}
            </span>
          );
        })}
      </span>
    );
  });
}
