# codemirror.mjs

CodeMirror 6, the editor behind the text boxes, as one minified ES module. It holds only what
`public/js/editor/` uses. Every package in it has the MIT licence; the notices are at the top of
the file.

| Package | Version | Licence |
| --- | --- | --- |
| @codemirror/autocomplete | 6.20.4 | MIT |
| @codemirror/commands | 6.11.1 | MIT |
| @codemirror/lang-css | 6.3.1 | MIT |
| @codemirror/lang-html | 6.4.12 | MIT |
| @codemirror/lang-javascript | 6.2.5 | MIT |
| @codemirror/lang-markdown | 6.5.2 | MIT |
| @codemirror/language | 6.13.1 | MIT |
| @codemirror/lint | 6.9.8 | MIT |
| @codemirror/search | 6.7.2 | MIT |
| @codemirror/state | 6.7.6 | MIT |
| @codemirror/view | 6.43.15 | MIT |
| @lezer/common | 1.5.6 | MIT |
| @lezer/css | 1.3.9 | MIT |
| @lezer/highlight | 1.2.5 | MIT |
| @lezer/html | 1.3.13 | MIT |
| @lezer/javascript | 1.5.6 | MIT |
| @lezer/lr | 1.4.12 | MIT |
| @lezer/markdown | 1.8.1 | MIT |
| @marijn/find-cluster-break | 1.0.4 | MIT |
| crelt | 1.0.7 | MIT |
| style-mod | 4.1.5 | MIT |
| w3c-keyname | 2.2.8 | MIT |

## How it was made

With rolldown 1.2.19, in an empty folder outside this repository:

1. Put the packages above in `node_modules/` (`npm install` with these exact versions, or links to copies you have).
2. Save the code below as `entry.mjs`, and the first comment of `codemirror.mjs` as `banner.txt`.
3. Run:

```sh
rolldown entry.mjs --file codemirror.mjs --format esm --platform browser --minify --postBanner "$(cat banner.txt)"
```

SHA-256 of the result: `442f3e8fad122d349fa12390da80885c00ee404e607e588caa0011bb48169e5e`

```js
// What the editor of Canvas Notes uses of CodeMirror 6, and nothing else.
export {
  Annotation, ChangeSet, CharCategory, Compartment, EditorSelection, EditorState, Facet, MapMode, Prec,
  RangeSet, RangeSetBuilder, StateEffect, StateField, Text, Transaction, countColumn, findClusterBreak,
} from '@codemirror/state';
export {
  BlockWrapper, Decoration, Direction, EditorView, ViewPlugin, WidgetType, crosshairCursor, getTooltip, keymap,
  logException, placeholder, rectangularSelection, repositionTooltips, runScopeHandlers, showTooltip, tooltips,
} from '@codemirror/view';
export {
  addCursorAbove, addCursorBelow, copyLineDown, copyLineUp, cursorCharLeft, cursorDocEnd, cursorLineBoundaryBackward,
  cursorLineBoundaryForward, defaultKeymap, deleteCharBackward, deleteLine, history, historyField, historyKeymap,
  indentLess, indentMore, insertNewline, invertedEffects, isolateHistory, moveLineDown, moveLineUp, redo, redoDepth,
  selectLineBoundaryBackward, simplifySelection, standardKeymap, undo, undoDepth,
} from '@codemirror/commands';
export {
  HighlightStyle, Language, LanguageDescription, LanguageSupport, ParseContext, StreamLanguage, StringStream,
  bracketMatching, defineLanguageFacet, ensureSyntaxTree, forceParsing, getIndentUnit, indentString, indentUnit,
  languageDataProp, matchBrackets, syntaxHighlighting, syntaxParserRunning, syntaxTree, syntaxTreeAvailable,
} from '@codemirror/language';
export {
  SearchQuery, highlightSelectionMatches, selectNextOccurrence, selectSelectionMatches,
} from '@codemirror/search';
export {
  CompletionContext, acceptCompletion, autocompletion, clearSnippet, closeBrackets, closeCompletion,
  completionStatus, currentCompletions, deleteBracketPair, hasNextSnippetField, hasPrevSnippetField, insertBracket,
  insertCompletionText, moveCompletionSelection, nextSnippetField, pickedCompletion, prevSnippetField,
  selectedCompletion, selectedCompletionIndex, setSelectedCompletion, snippet, snippetKeymap, startCompletion,
} from '@codemirror/autocomplete';
export { markdown, markdownLanguage } from '@codemirror/lang-markdown';
export { javascriptLanguage, jsxLanguage, tsxLanguage, typescriptLanguage } from '@codemirror/lang-javascript';
export { autoCloseTags, htmlCompletionSource, htmlLanguage } from '@codemirror/lang-html';
export { cssCompletionSource, cssLanguage } from '@codemirror/lang-css';
export { NodeProp, NodeSet, NodeType, Parser, Tree, parseMixed } from '@lezer/common';
export { Tag, highlightCode, highlightTree, styleTags, tagHighlighter, tags } from '@lezer/highlight';
```
