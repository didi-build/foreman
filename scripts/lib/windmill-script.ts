// A flow entry's bundle as one ordinary Windmill script (D-637). Windmill's own feature for
// uploading a bundle beside a script ("codebase") is paid on a self-hosted Windmill, so the script
// Windmill stores holds the bundle itself:
//
//   //nodejs                              run on Node, as the bundle is built for (O-121)
//   the entry's own type declarations     Windmill reads the form's fields and lists from them
//   the bundle, inside a function         it is CommonJS, so it gets `module` and `require`
//   `main` and each list's function       the entry's parameters as written, each passed on
//
// Windmill's TypeScript parser reads `main`'s parameters from the script's text, and a parameter
// typed `DynSelect_<name>` or `DynMultiselect_<name>` as a list the exported function `<name>`
// fills (D-511). Both are taken from the entry's syntax tree, so a form is the same as the entry's.
import ts from "typescript";

const BUNDLE = "__bundle";
const LIST_TYPE = /^(?:DynSelect|DynMultiselect)_(\w+)$/;

/** Whether a default is a plain value, so it means the same outside the entry. */
function isPlainValue(node: ts.Expression): boolean {
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(isPlainValue);
  return (
    ts.isStringLiteral(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  );
}

const isExported = (node: ts.FunctionDeclaration) =>
  node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;

/** The script Windmill stores for `entry` (its path, for errors), from its source and its bundle. */
export function windmillScript(entry: string, source: string, bundle: string): string {
  const file = ts.createSourceFile(entry, source, ts.ScriptTarget.Latest, true);
  const functions = new Map<string, ts.FunctionDeclaration>();
  const types: string[] = [];
  for (const statement of file.statements) {
    if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) {
      types.push(statement.getText(file));
    } else if (
      ts.isFunctionDeclaration(statement) &&
      statement.name !== undefined &&
      isExported(statement)
    ) {
      functions.set(statement.name.text, statement);
    }
  }

  const passOn = (name: string): string => {
    const declared = functions.get(name);
    if (declared === undefined) throw new Error(`${entry} exports no function ${name}`);
    const names = declared.parameters.map((parameter) => {
      if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken !== undefined) {
        throw new Error(`${entry}'s ${name} has a parameter that is not a plain name`);
      }
      if (parameter.initializer !== undefined && !isPlainValue(parameter.initializer)) {
        throw new Error(
          `${entry}'s ${name} has a default for ${parameter.name.text} that is not a plain value`,
        );
      }
      return parameter.name.text;
    });
    const parameters = declared.parameters.map((p) => p.getText(file)).join(", ");
    return `export async function ${name}(${parameters}) {\n  return ${BUNDLE}.exports.${name}(${names.join(", ")});\n}`;
  };

  const main = passOn("main");
  const lists = (functions.get("main")?.parameters ?? []).flatMap((parameter) => {
    const list = LIST_TYPE.exec(parameter.type?.getText(file) ?? "")?.[1];
    return list === undefined ? [] : [list];
  });
  return [
    "//nodejs",
    'import { createRequire as __createRequire } from "node:module";',
    ...types,
    `const ${BUNDLE}: { exports: any } = { exports: {} };`,
    "(function (module, exports, require) {",
    bundle.trimEnd(),
    `})(${BUNDLE}, ${BUNDLE}.exports, __createRequire(import.meta.url));`,
    ...[...new Set(lists)].map(passOn),
    main,
    "",
  ].join("\n");
}
