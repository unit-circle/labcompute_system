import {editor, languages, Range, Uri, MarkerSeverity, KeyCode, KeyMod} from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/editor/browser/coreCommands.js';
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js';
import 'monaco-editor/editor/contrib/comment/browser/comment.js';
import 'monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js';
import 'monaco-editor/editor/contrib/find/browser/findController.js';
import 'monaco-editor/editor/contrib/folding/browser/folding.js';
import 'monaco-editor/editor/contrib/gotoSymbol/browser/goToCommands.js';
import 'monaco-editor/editor/contrib/gotoSymbol/browser/link/goToDefinitionAtPosition.js';
import 'monaco-editor/editor/contrib/hover/browser/hoverContribution.js';
import 'monaco-editor/editor/contrib/indentation/browser/indentation.js';
import 'monaco-editor/editor/contrib/inlineCompletions/browser/inlineCompletions.contribution.js';
import 'monaco-editor/editor/contrib/parameterHints/browser/parameterHints.js';
import 'monaco-editor/editor/contrib/suggest/browser/suggestController.js';
import 'monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js';
import 'monaco-editor/languages/definitions/python/register.js';
import 'monaco-editor/languages/definitions/javascript/register.js';
import 'monaco-editor/languages/definitions/typescript/register.js';
import 'monaco-editor/languages/definitions/markdown/register.js';
import 'monaco-editor/languages/definitions/shell/register.js';
import 'monaco-editor/languages/definitions/yaml/register.js';
import 'monaco-editor/languages/definitions/cpp/register.js';

self.MonacoEnvironment = {getWorker: () => new Worker(new URL('editor.worker.js', import.meta.url), {type:'module'})};

editor.defineTheme('lab-carbon', {
  base:'vs-dark', inherit:true, colors:{
    'editor.background':'#131513', 'editor.foreground':'#E7EBE4',
    'editor.lineHighlightBackground':'#20241F','editorCursor.foreground':'#C4EF91',
    'editor.selectionBackground':'#395539','editorLineNumber.foreground':'#919A8D',
    'editorLineNumber.activeForeground':'#E5EEDE'
  }, rules:[
    {token:'comment',foreground:'99A491',fontStyle:'italic'}, {token:'keyword',foreground:'E4B1D6'},
    {token:'string',foreground:'CBDF9A'}, {token:'number',foreground:'F5C987'},
    {token:'type.identifier',foreground:'8CD8C8'}, {token:'predefined',foreground:'A9D3F0'}
  ]
});
editor.defineTheme('lab-paper', {
  base:'vs', inherit:true, colors:{
    'editor.background':'#FBFCF8','editor.foreground':'#222822',
    'editor.lineHighlightBackground':'#F0F3EB','editor.selectionBackground':'#D3E6CA',
    'editorCursor.foreground':'#2C5E37'
  }, rules:[
    {token:'comment',foreground:'566D53',fontStyle:'italic'}, {token:'keyword',foreground:'82336C'},
    {token:'string',foreground:'466921'},{token:'number',foreground:'925018'}
  ]
});
export {editor, languages, Range, Uri, MarkerSeverity, KeyCode, KeyMod};
