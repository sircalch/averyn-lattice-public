// Static accessibility check of the React sources. It parses every .tsx file under src/ (TypeScript compiler API) and reports
// elements that cannot have an accessible name or a keyboard path:
//   - <img> without alt;
//   - <button>, <a href> and role=button elements with no text, no aria-label/aria-labelledby and no title;
//   - <input>, <select>, <textarea> (not hidden) with no aria-label/aria-labelledby, no id that some <label htmlFor> names,
//     and no <label> ancestor;
//   - non-interactive elements (div, span, li, td...) with onClick but without role, tabIndex and a key handler.
// It is a conservative static screen: JSX expressions are assumed to render text, and a name that comes from a prop spread is
// not seen. It does not replace a real screen-reader or contrast test, and it measures no colour contrast.
// Usage: node scripts/validation/audit_a11y_static.mjs [--json]    Exit code 1 when a finding exists.
import ts from "typescript";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const NON_INTERACTIVE = new Set(["div", "span", "li", "td", "tr", "p", "section", "article", "header", "footer", "main", "aside", "h1", "h2", "h3", "h4", "ul", "ol", "table", "svg", "g", "rect", "circle", "path"]);

function files(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(full));
    else if (entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx")) out.push(full);
  }
  return out;
}

const attrName = (a) => (ts.isJsxAttribute(a) ? a.name.getText() : null);
const hasAttr = (attrs, ...names) => attrs.some((a) => names.includes(attrName(a)));
const hasSpread = (attrs) => attrs.some((a) => ts.isJsxSpreadAttribute(a));
const attrText = (attrs, name) => {
  const a = attrs.find((x) => attrName(x) === name);
  if (!a || !a.initializer) return null;
  return ts.isStringLiteral(a.initializer) ? a.initializer.text : "(expr)";
};

function hasTextChild(node) {
  if (!ts.isJsxElement(node)) return false;
  return node.children.some((c) => {
    if (ts.isJsxText(c)) return c.getText().trim().length > 0;
    if (ts.isJsxExpression(c)) return true; // assumed to render text
    if (ts.isJsxElement(c)) return hasTextChild(c) || /^[A-Z]/.test(c.openingElement.tagName.getText());
    return false;
  });
}

const findings = [];
const add = (file, node, rule, tag) => {
  const { line } = ts.getLineAndCharacterOfPosition(node.getSourceFile(), node.getStart());
  findings.push({ file: relative(root, file).replaceAll("\\", "/"), line: line + 1, rule, element: tag });
};

for (const file of files(join(root, "src"))) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const labelFor = new Set();
  const collect = (node) => {
    const open = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
    if (open && open.tagName.getText() === "label") {
      const v = attrText(open.attributes.properties, "htmlFor");
      if (v) labelFor.add(v);
    }
    ts.forEachChild(node, collect);
  };
  collect(source);

  const visit = (node, insideLabel) => {
    const open = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
    let nowInside = insideLabel;
    if (open) {
      const tag = open.tagName.getText();
      const attrs = open.attributes.properties;
      const named = hasAttr(attrs, "aria-label", "aria-labelledby", "title") || hasSpread(attrs);
      if (tag === "label") nowInside = true;
      if (tag === "img" && !hasAttr(attrs, "alt") && !hasSpread(attrs)) add(file, node, "img-without-alt", tag);
      if ((tag === "button" || (tag === "a" && hasAttr(attrs, "href")) || attrText(attrs, "role") === "button") && !named && !hasTextChild(node)) {
        add(file, node, "control-without-name", tag);
      }
      if (["input", "select", "textarea"].includes(tag)) {
        const type = attrText(attrs, "type");
        const id = attrText(attrs, "id");
        const idLabelled = id && (id === "(expr)" || labelFor.has(id));
        if (type !== "hidden" && !named && !nowInside && !idLabelled) add(file, node, "field-without-label", tag);
      }
      if (NON_INTERACTIVE.has(tag) && hasAttr(attrs, "onClick") && !(hasAttr(attrs, "role") && hasAttr(attrs, "tabIndex") && hasAttr(attrs, "onKeyDown", "onKeyUp"))) {
        add(file, node, "click-without-keyboard-path", tag);
      }
    }
    ts.forEachChild(node, (child) => visit(child, nowInside));
  };
  visit(source, false);
}

if (process.argv.includes("--json")) console.log(JSON.stringify({ findings }, null, 2));
else {
  for (const f of findings) console.log(`${f.file}:${f.line}  ${f.rule}  <${f.element}>`);
  console.log(`${findings.length} finding(s) in ${files(join(root, "src")).length} files.`);
}
process.exitCode = findings.length ? 1 : 0;
