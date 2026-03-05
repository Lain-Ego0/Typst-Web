import { useEffect, useMemo, useRef } from "react";
import { EditorView, keymap } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { Compartment } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { lineNumbers, highlightActiveLineGutter } from "@codemirror/view";
import { highlightActiveLine, drawSelection } from "@codemirror/view";
import { indentOnInput, syntaxHighlighting, defaultHighlightStyle } from "@codemirror/language";
import { bracketMatching } from "@codemirror/language";
import { rectangularSelection, crosshairCursor } from "@codemirror/view";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { typstLanguage } from "./typstLanguage";

type Props = {
  value: string;
  onChange: (next: string) => void;
  theme: "light" | "dark";
};

export function TypstEditor({ value, onChange, theme }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const themeCompartment = useRef(new Compartment());

  const themeExtension = useMemo(() => {
    const isDark = theme === "dark";
    return EditorView.theme(
      {
        "&": {
          height: "100%",
          backgroundColor: "var(--panel)",
          color: "var(--text)",
          borderRadius: "12px"
        },
        ".cm-content": {
          caretColor: "var(--accent)"
        },
        ".cm-cursor, .cm-dropCursor": {
          borderLeftColor: "var(--accent)"
        },
        ".cm-selectionBackground, ::selection": {
          backgroundColor: "color-mix(in oklab, var(--accent), transparent 78%)"
        },
        ".cm-gutters": {
          backgroundColor: "transparent",
          color: "var(--muted)",
          borderRight: "1px solid var(--border)"
        },
        ".cm-activeLineGutter": {
          backgroundColor: "color-mix(in oklab, var(--panel), var(--bg) 30%)"
        },
        ".cm-activeLine": {
          backgroundColor: "color-mix(in oklab, var(--panel), var(--bg) 30%)"
        }
      },
      { dark: isDark }
    );
  }, [theme]);

  const baseExtensions = useMemo(() => {
    return [
      lineNumbers(),
      highlightActiveLineGutter(),
      history(),
      drawSelection(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      typstLanguage,
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      bracketMatching(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
      themeCompartment.current.of([]),
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) return;
        onChangeRef.current(update.state.doc.toString());
      })
    ];
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const state = EditorState.create({ doc: value, extensions: baseExtensions });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, [baseExtensions]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartment.current.reconfigure(themeExtension)
    });
  }, [themeExtension]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value }
    });
  }, [value]);

  return <div ref={hostRef} style={{ height: "100%" }} />;
}
