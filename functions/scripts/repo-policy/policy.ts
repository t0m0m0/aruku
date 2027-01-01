import { SyntaxKind, type Node, type SourceFile } from 'typescript/ast';
import { createScanner } from 'typescript/ast/scanner';
import { API } from 'typescript/sync';

export interface ForbiddenComment {
  readonly line: number;
  readonly text: string;
}

export type PolicyViolation =
  | { readonly kind: 'markdown'; readonly path: string }
  | {
      readonly kind: 'comment';
      readonly path: string;
      readonly line: number;
      readonly text: string;
    };

const PACKAGE_ROOTS = ['packages/engine/', 'apps/web/', 'functions/'] as const;
const CODE_EXTENSION = /\.(ts|tsx|mjs|cjs)$/;
const CONFIG_FILE = /\.config\.(ts|mts|cts|mjs|cjs)$/;
const JS_FILE = /\.(mjs|cjs)$/;
const GENERATED_FILES = new Set(['packages/engine/src/services/station-coord-table.ts']);

const ALLOWED_DIRECTIVES: readonly RegExp[] = [
  /^\/\/\s*(oxlint|eslint)-(disable|enable)(-next-line|-line)?(\s|$)/,
  /^\/\*\s*(oxlint|eslint)-(disable|enable)(-next-line|-line)?(\s[\s\S]*)?\*\/$/,
  /^\/\/\s*@ts-expect-error(\s|$)/,
  /^\/\/\/\s*<reference\s[^>]*\/>\s*$/,
  /^\/\*\s*@vite-ignore\s*\*\/$/,
  /^\/\/\s*@vitest-environment\s+\S+\s*$/,
];

const JSDOC_TYPE_TAGS: readonly RegExp[] = [
  /^@(type|returns?|satisfies)\s+\{.+\}$/,
  /^@(param|property|typedef)\s+\{.+\}\s+(\[[\w$.]+(=[^\]]*)?\]|[\w$.]+)$/,
  /^@template\s+[\w$]+(\s*,\s*[\w$]+)*$/,
];

const ALLOWED_MARKDOWN_FILES = new Set([
  'README.md',
  'CLAUDE.md',
  'AGENTS.md',
  'docs/security_hardening.md',
  'docs/archive/flutter-restore.md',
]);
const ALLOWED_MARKDOWN_DIRS = ['.claude/', '.codex/', '.agents/', 'docs/ops/'] as const;

export function isCommentPolicyTarget(path: string): boolean {
  if (!PACKAGE_ROOTS.some((root) => path.startsWith(root))) return false;
  if (GENERATED_FILES.has(path)) return false;
  return CODE_EXTENSION.test(path) && !CONFIG_FILE.test(path);
}

export function isAllowedMarkdown(path: string): boolean {
  return (
    ALLOWED_MARKDOWN_FILES.has(path) || ALLOWED_MARKDOWN_DIRS.some((dir) => path.startsWith(dir))
  );
}

function isJsDocTypeOnly(text: string): boolean {
  if (!text.startsWith('/**') || !text.endsWith('*/')) return false;
  const lines = text
    .slice(3, -2)
    .split('\n')
    .map((line) =>
      line
        .trim()
        .replace(/^\*\s?/, '')
        .trim(),
    )
    .filter((line) => line.length > 0);
  return lines.length > 0 && lines.every((line) => JSDOC_TYPE_TAGS.some((tag) => tag.test(line)));
}

export function isAllowedComment(path: string, text: string): boolean {
  if (ALLOWED_DIRECTIVES.some((pattern) => pattern.test(text))) return true;
  return JS_FILE.test(path) && isJsDocTypeOnly(text);
}

const COMMENT_KINDS = new Set<SyntaxKind>([
  SyntaxKind.SingleLineCommentTrivia,
  SyntaxKind.MultiLineCommentTrivia,
]);

function isJsDocNode(node: Node): boolean {
  return node.kind >= SyntaxKind.FirstJSDocNode && node.kind <= SyntaxKind.LastJSDocNode;
}

function collectTokens(node: Node, sourceFile: SourceFile, tokens: Node[]): void {
  const children = node.getChildren(sourceFile).filter((child) => !isJsDocNode(child));
  if (children.length === 0) {
    tokens.push(node);
    return;
  }
  for (const child of children) collectTokens(child, sourceFile, tokens);
}

function commentsInTrivia(
  sourceFile: SourceFile,
  start: number,
  end: number,
): { pos: number; text: string }[] {
  const scanner = createScanner(
    false,
    sourceFile.languageVariant,
    sourceFile.text,
    start,
    end - start,
  );
  const found: { pos: number; text: string }[] = [];
  for (let kind = scanner.scan(); kind !== SyntaxKind.EndOfFile; kind = scanner.scan()) {
    if (COMMENT_KINDS.has(kind)) {
      found.push({ pos: scanner.getTokenStart(), text: scanner.getTokenText() });
    }
  }
  return found;
}

let api: API | undefined;

export function findForbiddenComments(path: string, source: string): ForbiddenComment[] {
  api ??= new API();
  const parsed = api.createSourceFile(path, source);
  try {
    return forbiddenCommentsIn(path, parsed.sourceFile);
  } finally {
    parsed.dispose();
  }
}

function forbiddenCommentsIn(path: string, sourceFile: SourceFile): ForbiddenComment[] {
  const tokens: Node[] = [];
  collectTokens(sourceFile, sourceFile, tokens);

  const forbidden: ForbiddenComment[] = [];
  for (const token of tokens) {
    if (token.kind === SyntaxKind.JsxText) continue;
    for (const comment of commentsInTrivia(sourceFile, token.pos, token.getStart(sourceFile))) {
      if (isAllowedComment(path, comment.text)) continue;
      const { line } = sourceFile.getLineAndCharacterOfPosition(comment.pos);
      forbidden.push({ line: line + 1, text: comment.text });
    }
  }
  return forbidden;
}

export function findPolicyViolations(
  paths: readonly string[],
  read: (path: string) => string,
): PolicyViolation[] {
  const violations: PolicyViolation[] = [];
  for (const path of paths) {
    if (path.endsWith('.md')) {
      if (!isAllowedMarkdown(path)) violations.push({ kind: 'markdown', path });
      continue;
    }
    if (!isCommentPolicyTarget(path)) continue;
    for (const comment of findForbiddenComments(path, read(path))) {
      violations.push({ kind: 'comment', path, ...comment });
    }
  }
  return violations;
}
