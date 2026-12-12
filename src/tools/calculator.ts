const MAX_LENGTH = 200;
const MAX_DEPTH = 50;

/**
 * Safe arithmetic evaluator: + - * / ^ ( ), decimals, unary minus.
 * A hand-written parser is used on purpose: never pass model output to eval().
 */
export function evaluate(expression: string): number {
  if (expression.length > MAX_LENGTH) throw new Error("Expression too long");
  const tokens = tokenize(expression);
  let pos = 0;
  let depth = 0;

  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function parseExpr(): number {
    let value = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = next();
      const right = parseTerm();
      value = op === "+" ? value + right : value - right;
    }
    return value;
  }

  function parseTerm(): number {
    let value = parseUnary();
    while (peek() === "*" || peek() === "/") {
      const op = next();
      const right = parseUnary();
      if (op === "/" && right === 0) throw new Error("Division by zero");
      value = op === "*" ? value * right : value / right;
    }
    return value;
  }

  function parseUnary(): number {
    if (peek() === "-") {
      next();
      return -parseUnary();
    }
    return parsePower();
  }

  function parsePower(): number {
    const base = parsePrimary();
    if (peek() === "^") {
      next();
      return Math.pow(base, parseUnary());
    }
    return base;
  }

  function parsePrimary(): number {
    const token = next();
    if (token === undefined) throw new Error("Unexpected end of expression");
    if (token === "(") {
      if (++depth > MAX_DEPTH) throw new Error("Expression nested too deeply");
      const value = parseExpr();
      if (next() !== ")") throw new Error("Missing closing parenthesis");
      depth--;
      return value;
    }
    const num = Number(token);
    if (Number.isNaN(num)) throw new Error(`Unexpected token "${token}"`);
    return num;
  }

  const result = parseExpr();
  if (pos < tokens.length) throw new Error(`Unexpected token "${tokens[pos]}"`);
  if (!Number.isFinite(result)) throw new Error("Result is not a finite number");
  return result;
}

function tokenize(input: string): string[] {
  const tokens: string[] = [];
  const re = /\s*(\d+(?:\.\d+)?|[-+*/^()])/y;
  let last = 0;
  while (last < input.trimEnd().length) {
    re.lastIndex = last;
    const match = re.exec(input);
    if (!match || match[1] === undefined) throw new Error(`Invalid character near position ${last}`);
    tokens.push(match[1]);
    last = re.lastIndex;
  }
  if (tokens.length === 0) throw new Error("Empty expression");
  return tokens;
}
