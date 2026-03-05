import type { StreamParser } from "@codemirror/language";
import { StreamLanguage } from "@codemirror/language";

type State = {
  inBlockComment: boolean;
  inString: boolean;
  stringQuote: '"' | "`";
};

const KEYWORDS = new Set([
  "set",
  "show",
  "let",
  "import",
  "include",
  "if",
  "else",
  "for",
  "while",
  "break",
  "continue",
  "return"
]);

const parser: StreamParser<State> = {
  startState() {
    return { inBlockComment: false, inString: false, stringQuote: '"' };
  },

  token(stream, state) {
    if (state.inBlockComment) {
      if (stream.skipTo("*/")) {
        stream.pos += 2;
        state.inBlockComment = false;
      } else {
        stream.skipToEnd();
      }
      return "comment";
    }

    if (state.inString) {
      while (!stream.eol()) {
        const ch = stream.next();
        if (ch === "\\") {
          stream.next();
          continue;
        }
        if (ch === state.stringQuote) {
          state.inString = false;
          break;
        }
      }
      return "string";
    }

    if (stream.sol()) {
      if (stream.match(/=+(?=\s|$)/)) return "heading";
    }

    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }

    if (stream.match("/*")) {
      state.inBlockComment = true;
      return "comment";
    }

    const peek = stream.peek();
    if (peek === '"' || peek === "`") {
      state.inString = true;
      state.stringQuote = peek;
      stream.next();
      return "string";
    }

    if (stream.match(/#([a-zA-Z_][\w-]*)/)) {
      const word = String(stream.current()).slice(1);
      if (KEYWORDS.has(word)) return "keyword";
      return "meta";
    }

    if (stream.match(/\b\d+(\.\d+)?(pt|mm|cm|in|em|%)?\b/)) return "number";

    if (stream.match(/[\[\]{}()]/)) return "bracket";
    if (stream.match(/[=+\-*/<>]/)) return "operator";

    stream.next();
    return null;
  }
};

export const typstLanguage = StreamLanguage.define(parser);

